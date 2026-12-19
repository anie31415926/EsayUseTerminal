import { createElement, PanelsTopLeft, Plus, RefreshCw, Search, Send, Square, Play, X, LocateFixed, Pencil, Trash2, Copy, FolderOpen, Package, LayoutGrid, List, Save, Check, Terminal, ChevronRight, Settings2 } from 'lucide'
import { BUILTIN_PACKS } from '../presets/builtin'
import { LIBRARY_KEY, MAX_LIBRARY_LENGTH, parseLibrary, directoryKey, validSavedDirectory, validLaunchDefaults, expandLaunchDefaults, type PackLibrary, type LaunchTemplate, type LaunchDefaults, type SavedDirectory } from '../presets/library'
import { CODEX_SCROLLBACK_ARGS } from '../shared/codex'
import { BUILTIN_GEMINI_MODELS, DEFAULT_GEMINI_MODEL, GEMINI_INPUT_READY_PATTERN, isGeminiLaunchCommand, normalizeGeminiArgs, normalizeGeminiModel } from '../shared/gemini'
import type { InjectionPack } from '../presets/types'
import type { InstanceCommand, InstanceConfig, InstanceSnapshot } from '../shared/instances'
import { instanceColor, instanceLabel, MAX_TEXT_LENGTH, validPack, validText } from '../shared/instances'
import { preferences } from '../core/preferences'
import { runBatch, type BatchOutcome } from './BatchRunner'
import { ReviewMonitorPanel } from './ReviewMonitorPanel'
import { Maximize, Minus, PanelsRightBottom, ChevronLeft, Palette, ChevronDown, Zap, SquareStack, Scan, Activity } from 'lucide'
import { SignalField } from './SignalField'
import { workspaceSkins, isWorkspaceSkin, type WorkspaceSkin } from '../shared/instances'
import './workspace.css'
import './manager.css'

type Icon = typeof Plus
interface Target { id: string; name: string; sessionId: string }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}
function icon(symbol: Icon) { return createElement([symbol[0], { ...symbol[1], width: 16, height: 16, 'aria-hidden': 'true' }, symbol[2]]) }
function button(symbol: Icon, label: string, action: () => void, text = '') {
  const node = el('button', text ? 'mgr-button' : 'mgr-icon')
  node.type = 'button'
  node.title = label
  node.setAttribute('aria-label', label)
  node.append(icon(symbol))
  if (text) node.append(document.createTextNode(text))
  node.onclick = action
  return node
}
function input(label: string, value = '', placeholder = '') {
  const node = el('input')
  node.type = 'text'; node.value = value; node.placeholder = placeholder
  node.setAttribute('aria-label', label)
  return node
}
function option(value: string, label: string) { const node = el('option', '', label); node.value = value; return node }
function field(label: string, control: HTMLElement) { const node = el('label', 'mgr-field'); node.append(el('span', '', label), control); return node }

export class InstanceManager {
  private root = el('main', 'instance-manager')
  private list = el('div', 'mgr-instances')
  private groups = el('nav', 'mgr-groups')
  private templates = el('div', 'mgr-templates')
  private notice = el('div', 'mgr-notice')
  private counter = el('span', 'mgr-counter')
  private selection = el('span', 'mgr-selection')
  private selectAll = el('input')
  private search = input('搜索实例、工作目录或标签', '', '搜索实例 / 目录 / 标签')
  private scope = el('select')
  private text = el('textarea')
  private submit = el('input')
  private packSelect = el('select')
  private packPreview = el('pre', 'mgr-pack-preview')
  private packDescription = el('p', 'mgr-muted')
  private sendButton!: HTMLButtonElement
  private stopButton!: HTMLButtonElement
  private retryButton!: HTMLButtonElement
  private history = el('div', 'mgr-history')
  private snapshots: InstanceSnapshot[] = []
  private selected = new Set<string>()
  private sessions = new Map<string, string>()
  private outcomes = new Map<string, BatchOutcome>()
  private lastRun?: { targets: Target[]; command: (sessionId: string) => InstanceCommand }
  private abort?: AbortController
  private running = new Set<string>()
  private saved: PackLibrary = parseLibrary(null)
  private activeGroup = '*'
  private mode: 'text' | 'pack' = 'text'
  private view: 'grid' | 'list' = 'grid'
  private polling?: Promise<void>
  private disposed = false
  private interval: ReturnType<typeof setInterval>
  private dialog?: HTMLDialogElement
  private sidebarSignature = ''
  private reviewMonitor = new ReviewMonitorPanel()
  private page = -1
  private slots: string[] = []
  private workspaceBar = el('div', 'mgr-workspace')
  private workspaceStatus = el('span')
  private management = false
  private solo = ''
  private skin: WorkspaceSkin = 'aurora'
  private motion = true
  private field = new SignalField()
  private workTab = button(LayoutGrid, '查看工作台', () => void this.viewWorkspace(false), '工作台')
  private manageTab = button(PanelsTopLeft, '管理实例', () => void this.viewWorkspace(true), '实例管理')
  private previousPage = button(ChevronLeft, '上一屏', () => void this.turnPage(-1))
  private nextPage = button(ChevronRight, '下一屏', () => void this.turnPage(1))
  private unzoom = button(Scan, '恢复平铺', () => { this.solo = ''; void this.arrange(this.page) }, '恢复平铺')
  private skinSelect = el('select')
  private motionButton = button(Activity, '动态特效', () => {
    this.motion = !this.motion
    this.applyStyle()
  })
  private offAction = window.spark.instances.onWorkspaceAction((action, id) => {
    const index = this.slots.indexOf(id)
    if (this.page < 0 || index < 0) return
    if (action === 'manage') void this.viewWorkspace(true)
    else {
      this.solo = this.solo === id ? '' : id
      void this.arrange(Math.floor(index / 6))
    }
  })
  private restoreTimer?: ReturnType<typeof setTimeout>
  private restoreWorkspace = () => {
    clearTimeout(this.restoreTimer)
    if (this.page >= 0) this.restoreTimer = setTimeout(() => {
      if (this.page >= 0 && !this.launching) void this.arrange(this.page)
    }, 120)
  }

  constructor() {
    try {
      this.saved = parseLibrary(preferences.getItem(LIBRARY_KEY))
      const settings = JSON.parse(preferences.getItem('spark.workspaceSkin') || '{}')
      this.skin = isWorkspaceSkin(settings.skin) ? settings.skin : 'aurora'
      this.motion = settings.motion !== false
    } catch { /* A damaged optional library must not prevent startup. */ }
    this.mount()
    void this.refresh()
    this.interval = setInterval(() => { void this.refresh() }, 1500)
  }

  private mount() {
    document.body.classList.add('manager-window')
    document.title = 'Spark 实例管理器'
    const app = document.getElementById('app')!
    const caption = document.querySelector<HTMLElement>('.window-caption')!
    const header = el('header', 'mgr-titlebar')
    header.append(caption)
    caption.querySelector('.logo')!.textContent = 'Spark / 实例管理器'
    const brand = el('strong', 'ws-brand')
    brand.append(icon(Zap), el('span', '', 'Spark'))
    const tabs = el('div', 'ws-tabs')
    tabs.append(this.workTab, this.manageTab)
    const pager = el('div', 'ws-pages')
    pager.append(this.previousPage, this.workspaceStatus, this.nextPage,
      button(RefreshCw, '重新排列本屏', () => { this.solo = ''; void this.arrange(this.page, true) }))
    const single = button(Plus, '新建终端', async () => {
      const names = new Set(this.snapshots.map(s => s.name))
      let n = 1
      while (names.has('终端 ' + n)) n++
      single.disabled = true
      try { await this.launchRows([{ name: '终端 ' + n, cwd: '', group: '' }]) }
      finally { single.disabled = false }
    }, '新建终端')
    single.classList.add('ws-add')
    const add = button(PanelsTopLeft, '在工作台批量打开实例', () => this.launchDialog(), '批量打开')
    add.classList.add('ws-batch')
    const picker = el('label', 'ws-skin')
    picker.title = '切换工作台皮肤'
    this.skinSelect.setAttribute('aria-label', picker.title)
    for (const [key, name] of Object.entries(workspaceSkins)) this.skinSelect.append(option(key, name))
    this.skinSelect.value = this.skin
    this.skinSelect.onchange = () => {
      if (!isWorkspaceSkin(this.skinSelect.value)) return
      this.skin = this.skinSelect.value
      this.applyStyle()
    }
    picker.append(icon(Palette), this.skinSelect, icon(ChevronDown))
    this.workspaceBar.append(brand, tabs, pager, this.unzoom, el('div', 'ws-spacer'),
      picker, this.motionButton, single, add,
      button(SquareStack, '分离所有终端为独立窗口', () => void this.exitWorkspace()),
      button(Minus, '最小化工作台和终端', () => void window.spark.window.minimize()),
      button(X, '关闭工作台和全部终端', () => void window.spark.window.close())
    )
    app.replaceChildren(header, this.workspaceBar, this.field.canvas, this.root)
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && this.page >= 0 && !this.dialog?.open) {
        if (this.management) void this.viewWorkspace(false)
        else if (this.solo) this.unzoom.click()
      }
    })
    document.getElementById('win-min')!.onclick = () => { void window.spark.window.minimize() }
    document.getElementById('win-max')!.onclick = () => { void window.spark.window.toggleMaximize() }
    document.getElementById('win-close')!.onclick = () => { void window.spark.window.close() }

    const top = el('header', 'mgr-top')
    const identity = el('div', 'mgr-identity')
    identity.append(icon(PanelsTopLeft), el('h1', '', '实例管理'), this.counter)
    const launch = button(Plus, '批量打开实例', () => this.launchDialog(), '批量打开')
    launch.classList.add('primary')
    top.append(identity, this.reviewMonitor.button, button(Settings2, '管理常用目录和默认配置', () => this.launchSettingsDialog(), '启动设置'), button(Package, '管理内容包', () => this.packDialog(), '内容包'), button(RefreshCw, '刷新在线实例', () => { void this.refresh() }), launch)

    const sidebar = el('aside', 'mgr-sidebar')
    sidebar.append(el('h2', '', '工作分组'), this.groups)
    const templateHeader = el('div', 'mgr-section-heading')
    templateHeader.append(el('h2', '', '启动组合'), button(Plus, '新建启动组合', () => this.launchDialog()))
    sidebar.append(templateHeader, this.templates)

    const center = el('section', 'mgr-center')
    const toolbar = el('div', 'mgr-list-toolbar')
    const searchWrap = el('div', 'mgr-search')
    searchWrap.append(icon(Search), this.search)
    this.search.oninput = () => this.renderInstances()
    const grid = button(LayoutGrid, '网格视图', () => setView('grid'))
    const list = button(List, '列表视图', () => setView('list'))
    const setView = (value: 'grid' | 'list') => {
      this.view = value
      grid.setAttribute('aria-pressed', String(value === 'grid')); list.setAttribute('aria-pressed', String(value === 'list'))
      this.list.classList.toggle('is-list', value === 'list')
    }
    setView(this.view)
    toolbar.append(searchWrap, grid, list,
      button(PanelsRightBottom, '按启动顺序排列全部在线实例', () => void this.arrange(-1)),
      button(Maximize, '全屏工作台', () => void this.arrange(0), '全屏工作台'))
    const selectbar = el('div', 'mgr-selectbar')
    this.selectAll.type = 'checkbox'; this.selectAll.setAttribute('aria-label', '选择当前筛选下的全部实例')
    this.selectAll.onchange = () => {
      for (const instance of this.visible()) {
        if (this.selectAll.checked) this.select(instance)
        else this.selected.delete(instance.id)
      }
      this.renderInstances()
    }
    const selectionLabel = el('label', 'mgr-check')
    selectionLabel.append(this.selectAll, this.selection)
    const clear = button(X, '清空选择', () => { this.selected.clear(); this.renderInstances() })
    selectbar.append(selectionLabel, clear)
    this.list.setAttribute('aria-label', '在线终端实例')
    center.append(toolbar, selectbar, this.list)

    const composer = this.composer()
    this.notice.setAttribute('role', 'status'); this.notice.setAttribute('aria-live', 'polite')
    this.root.append(top, sidebar, center, composer, this.notice)
    this.renderSidebar()
  }

  private composer() {
    const panel = el('aside', 'mgr-composer')
    panel.append(el('h2', '', '批量发送'))
    this.scope.setAttribute('aria-label', '发送范围')
    this.scope.append(option('selected', '所选实例'), option('all', '全部在线实例'))
    this.scope.onchange = () => this.updateControls()
    panel.append(field('发送范围', this.scope))
    const tabs = el('div', 'mgr-tabs')
    tabs.setAttribute('role', 'tablist')
    const textTab = button(Terminal, '发送文本', () => switchMode('text'), '文本')
    const packTab = button(Package, '发送内容包', () => switchMode('pack'), '内容包')
    const textPane = el('section', 'mgr-text-pane')
    const packPane = el('section', 'mgr-pack-pane')
    textPane.id = 'manager-text-pane'; packPane.id = 'manager-pack-pane'
    for (const [tab, name, pane] of [[textTab, 'text', textPane], [packTab, 'pack', packPane]] as const) {
      tab.setAttribute('role', 'tab'); tab.id = `manager-${name}-tab`; tab.setAttribute('aria-controls', pane.id)
      pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', tab.id)
    }
    const switchMode = (mode: 'text' | 'pack') => {
      this.mode = mode
      textPane.hidden = mode !== 'text'; packPane.hidden = mode !== 'pack'
      textTab.setAttribute('aria-selected', String(mode === 'text')); packTab.setAttribute('aria-selected', String(mode === 'pack'))
      this.updateControls()
    }
    tabs.append(textTab, packTab)
    tabs.onkeydown = (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault(); switchMode(this.mode === 'text' ? 'pack' : 'text'); (this.mode === 'text' ? textTab : packTab).focus()
    }
    this.text.setAttribute('aria-label', '要发送到终端的内容'); this.text.placeholder = '输入命令或完整提示词'; this.text.spellcheck = false; this.text.maxLength = MAX_TEXT_LENGTH
    const count = el('span', 'mgr-muted mgr-character-count', '0 字符')
    this.text.oninput = () => { count.textContent = `${this.text.value.length.toLocaleString()} 字符`; this.updateControls() }
    this.text.onkeydown = (event) => { if (event.ctrlKey && event.key === 'Enter') { event.preventDefault(); void this.send() } }
    const customName = input('自定义内容包名称', '', '内容包名称')
    customName.maxLength = 80
    const save = button(Save, '将文本保存为内容包', () => {
      if (!customName.value.trim() || !this.text.value.trim() || !validText(this.text.value)) { this.notify('请填写内容包名称和有效文本', true); return }
      const pack: InjectionPack = { id: `custom-${crypto.randomUUID()}`, name: customName.value.trim(), injectText: this.text.value, autoSubmit: this.submit.checked }
      const next = { ...this.saved, packs: [...this.saved.packs, pack] }
      if (next.packs.length > 30) { this.notify('最多保存 30 个自定义内容包', true); return }
      if (!this.persist(next)) return
      this.refreshPacks(); this.packSelect.value = pack.id; this.showPack(); customName.value = ''; this.notify('内容包已保存')
    })
    const savebar = el('div', 'mgr-inline'); savebar.append(customName, save)
    textPane.append(this.text, count, savebar)
    this.packSelect.setAttribute('aria-label', '批量发送的内容包'); this.packSelect.onchange = () => { this.submit.checked = this.currentPack()?.autoSubmit !== false; this.showPack(); this.updateControls() }
    this.refreshPacks()
    const packbar = el('div', 'mgr-inline')
    packbar.append(this.packSelect, button(Pencil, '编辑所选内容包', () => this.packDialog(this.currentPack())))
    packPane.append(packbar, this.packDescription, this.packPreview)
    this.submit.type = 'checkbox'; this.submit.checked = true; this.submit.onchange = () => this.updateControls()
    const submitLabel = el('label', 'mgr-check mgr-submit-option'); submitLabel.append(this.submit, document.createTextNode('填入后自动提交'))
    this.sendButton = button(Send, '发送到目标终端', () => { void this.send() }, '发送')
    this.sendButton.classList.add('primary', 'mgr-send')
    this.stopButton = button(Square, '停止后续发送', () => { void this.cancel() }, '停止发送')
    this.retryButton = button(RefreshCw, '仅重试上次失败的目标', () => { void this.retry() }, '重试失败项')
    this.stopButton.hidden = true; this.retryButton.hidden = true
    const actions = el('div', 'mgr-send-actions'); actions.append(this.sendButton, this.stopButton)
    const resultHeading = el('div', 'mgr-section-heading'); resultHeading.append(el('h2', '', '操作记录'), this.retryButton)
    this.history.append(el('p', 'mgr-muted', '暂无发送记录'))
    panel.append(tabs, textPane, packPane, submitLabel, actions, resultHeading, this.history)
    switchMode('text'); this.showPack()
    return panel
  }

  private persist(next: PackLibrary): boolean {
    try {
      const value = JSON.stringify(next)
      if (value.length > MAX_LIBRARY_LENGTH) throw new Error('管理器配置总量超过 200 万字符，请缩短内容或删除旧项')
      preferences.setItem(LIBRARY_KEY, value); this.saved = next; this.renderSidebar(); return true
    } catch (error) { this.notify(error instanceof Error ? error.message : String(error), true); return false }
  }

  private refreshPacks() {
    const previous = this.packSelect.value
    this.packSelect.replaceChildren()
    for (const [label, packs] of [['内置内容包', BUILTIN_PACKS], ['我的内容包', this.saved.packs]] as const) {
      if (!packs.length) continue
      const group = el('optgroup'); group.label = label
      for (const pack of packs) group.append(option(pack.id, pack.name))
      this.packSelect.append(group)
    }
    if (this.packs().some((p) => p.id === previous)) this.packSelect.value = previous
  }
  private packs() { return [...BUILTIN_PACKS, ...this.saved.packs] }
  private currentPack() { return this.packs().find((pack) => pack.id === this.packSelect.value) }
  private showPack() {
    const pack = this.currentPack()
    this.packDescription.textContent = pack?.description || pack?.name || '暂无内容包'
    const content = [pack?.launchCommand, pack?.injectText].filter(Boolean).join('\n\n')
    this.packPreview.textContent = content.length > 1600 ? content.slice(0, 1600) + '\n…' : content
  }

  private visible() {
    const query = this.search.value.trim().toLocaleLowerCase()
    return this.snapshots.filter((instance) => (this.activeGroup === '*' || instance.group === this.activeGroup)
      && (!query || [instance.name, instance.cwd, instance.group, ...instance.sessions.map((s) => s.title)].join(' ').toLocaleLowerCase().includes(query)))
  }
  private select(instance: InstanceSnapshot) {
    this.selected.add(instance.id)
    if (!this.sessions.has(instance.id) && instance.activeSessionId) this.sessions.set(instance.id, instance.activeSessionId)
  }
  private targets(): Target[] {
    return this.snapshots.filter((s) => this.scope.value === 'all' || this.selected.has(s.id))
      .map((s) => ({ id: s.id, name: s.name, sessionId: this.sessions.get(s.id) ?? s.activeSessionId }))
  }

  private applyStyle() {
    preferences.setItem('spark.workspaceSkin', JSON.stringify({ skin: this.skin, motion: this.motion }))
    void this.arrange(this.page)
  }

  private async turnPage(delta: number) {
    this.solo = ''
    await this.arrange(this.page + delta)
  }

  private async viewWorkspace(management: boolean) {
    this.management = management
    await this.arrange(this.page)
  }

  private async exitWorkspace() {
    this.page = -1
    this.slots = []
    this.management = false
    this.solo = ''
    this.field.show('classic', false)
    document.body.classList.remove('workspace-open', 'ws-management', 'ws-motion', ...Object.keys(workspaceSkins).map(key => 'ws-' + key))
    await window.spark.instances.workspace(null)
  }

  private syncSlots() {
    // Empty strings preserve gaps across pages without changing the instance list order.
    const pending = new Set(this.snapshots.map(s => s.id))
    this.slots = this.slots.map(id => pending.delete(id) ? id : '')
    for (const id of pending) {
      const gap = this.slots.indexOf('')
      if (gap < 0) this.slots.push(id)
      else this.slots[gap] = id
    }
    while (this.slots.at(-1) === '') this.slots.pop()
  }

  private async arrange(page: number, force = false) {
    clearTimeout(this.restoreTimer)
    const workspace = page >= 0
    if (workspace) this.syncSlots()
    const pages = Math.max(1, Math.ceil(this.slots.length / 6))
    this.page = Math.min(page, pages - 1)
    const targets = this.snapshots
    const status = (this.page + 1) + ' / ' + pages + '  ·  ' + this.snapshots.length + ' 在线'
    try {
      if (workspace) {
        this.workspaceStatus.textContent = status
        const current = this.slots.slice(this.page * 6, this.page * 6 + 6)
        if (!current.includes(this.solo)) this.solo = ''
        this.previousPage.disabled = this.page === 0
        this.nextPage.disabled = this.page === pages - 1
        this.unzoom.hidden = !this.solo || this.management
        this.workTab.setAttribute('aria-pressed', String(!this.management))
        this.manageTab.setAttribute('aria-pressed', String(this.management))
        this.motionButton.setAttribute('aria-pressed', String(this.motion))
        this.motionButton.title = this.motion ? '关闭动态特效' : '开启动效'
        this.motionButton.disabled = this.skin === 'classic'
        document.body.classList.add('workspace-open')
        document.body.classList.toggle('ws-management', this.management)
        for (const key of Object.keys(workspaceSkins)) document.body.classList.toggle('ws-' + key, key === this.skin)
        document.body.classList.toggle('ws-motion', this.motion)
        const occupied = current.filter(Boolean).length
        this.field.show(this.management ? 'classic' : this.skin, this.motion && !this.solo && occupied < 6, occupied)
        const failed = await window.spark.instances.workspace(this.slots, this.page, force,
          this.management || !!this.dialog, this.skin, this.motion, this.solo)
        if (failed && this.page >= 0) this.workspaceStatus.textContent = failed + ' 个终端未同步，请检查实例版本'
        return
      }
      const results = await Promise.allSettled(targets.map(({ id }, index) =>
        window.spark.instances.dispatch(id, { type: 'tile', index })))
      const failed = results.filter(r => r.status === 'rejected' || !r.value.ok).length
      const message = failed ? failed + ' 个未排列，请检查屏幕容量或实例版本' : ''
      this.notify(message || '已排列 ' + targets.length + ' 个实例', !!failed)
    } catch (error) {
      if (workspace) await this.exitWorkspace()
      this.notify(String(error), true)
    }
  }

  private refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.polling) return this.polling
    this.polling = this.loadInstances().finally(() => { this.polling = undefined })
    return this.polling
  }

  private async loadInstances() {
    try {
      const previous = this.snapshots
      this.snapshots = await window.spark.instances.list()
      if (this.disposed) return
      const alive = new Set(this.snapshots.map((s) => s.id))
      const uncovered = this.dialog && this.snapshots.some(s => !s.dock || s.dock.visible)
      if (!this.launching && this.page >= 0 && (uncovered || previous.length !== alive.size || previous.some(s => !alive.has(s.id)))) {
        this.syncSlots()
        this.restoreWorkspace()
      }
      for (const id of this.selected) if (!alive.has(id)) this.selected.delete(id)
      for (const id of this.sessions.keys()) if (!alive.has(id)) this.sessions.delete(id)
      for (const instance of this.snapshots) if (this.selected.has(instance.id) && !this.sessions.has(instance.id) && instance.activeSessionId) this.sessions.set(instance.id, instance.activeSessionId)
      this.counter.textContent = `${this.snapshots.length} 个在线`
      this.renderSidebar()
      // Do not dismiss an open terminal selector while polling.
      if (!this.list.contains(document.activeElement) || document.activeElement?.tagName !== 'SELECT') this.renderInstances()
    } catch (error) { this.notify(`刷新失败：${String(error)}`, true) }
  }

  private renderSidebar() {
    const counts = new Map<string, number>()
    for (const instance of this.snapshots) counts.set(instance.group, (counts.get(instance.group) || 0) + 1)
    if (this.activeGroup !== '*' && !counts.has(this.activeGroup)) this.activeGroup = '*'
    const signature = JSON.stringify([this.activeGroup, [...counts], this.saved.templates])
    if (signature === this.sidebarSignature) return
    this.sidebarSignature = signature
    this.groups.replaceChildren()
    const entries: [string, string, number][] = [['*', '全部实例', this.snapshots.length], ...[...counts].sort(([a], [b]) => a.localeCompare(b)).map(([group, count]): [string, string, number] => [group, group || '未分组', count])]
    for (const [id, label, count] of entries) {
      const item = el('button', 'mgr-group')
      item.type = 'button'; item.classList.toggle('active', this.activeGroup === id)
      item.append(el('span', '', label), el('span', 'mgr-muted', String(count)))
      item.onclick = () => { this.activeGroup = id; this.renderSidebar(); this.renderInstances() }
      this.groups.append(item)
    }
    this.templates.replaceChildren()
    if (!this.saved.templates.length) this.templates.append(el('p', 'mgr-muted', '暂无启动组合'))
    for (const template of this.saved.templates) {
      const row = el('div', 'mgr-template')
      const open = el('button', 'mgr-template-name', template.name); open.type = 'button'; open.title = template.rows.map((r) => `${r.name}: ${r.cwd || '默认目录'}`).join('\n'); open.onclick = () => this.launchDialog(template)
      row.append(open, button(Play, `启动组合：${template.name}`, () => { void this.launchRows(template.rows) }))
      this.templates.append(row)
    }
  }

  private renderInstances() {
    const visible = this.visible()
    const focused = this.list.contains(document.activeElement) ? document.activeElement as HTMLElement : null
    const focusedInstance = focused?.closest<HTMLElement>('[data-instance-id]')?.dataset.instanceId
    const focusLabel = focused?.getAttribute('aria-label')
    const cards = new Map([...this.list.querySelectorAll<HTMLElement>('.mgr-instance')].map((node) => [node.dataset.instanceId!, node]))
    for (const child of [...this.list.children]) if (!child.classList.contains('mgr-instance')) child.remove()
    const alive = new Set(visible.map((s) => s.id))
    for (const [id, node] of cards) if (!alive.has(id)) node.remove()
    if (!visible.length) {
      const empty = el('div', 'mgr-empty')
      empty.append(icon(this.snapshots.length ? Search : PanelsTopLeft), el('h2', '', this.snapshots.length ? '没有匹配的实例' : '暂无在线实例'))
      if (!this.snapshots.length) empty.append(button(Plus, '打开第一批实例', () => this.launchDialog(), '批量打开'))
      this.list.append(empty)
    }
    for (const instance of visible) {
      const targetId = this.sessions.get(instance.id) ?? instance.activeSessionId
      const target = instance.sessions.find((s) => s.id === targetId)
      const signature = JSON.stringify([instance.name, instance.group, instance.cwd, instance.identityColor, instance.sessions.map(({ id, title, exited }) => ({ id, title, exited })), targetId, this.selected.has(instance.id), instance.busy, instance.progress, instance.initialization, this.outcomes.get(instance.id)])
      let card = cards.get(instance.id)
      if (!card || card.dataset.signature !== signature) {
        const fresh = this.card(instance); fresh.dataset.signature = signature
        if (card) card.replaceWith(fresh)
        else this.list.append(fresh)
        card = fresh
      }
      const pre = card.querySelector<HTMLElement>('.mgr-terminal-preview')!
      const content = target?.preview ?? (targetId === instance.activeSessionId ? instance.preview : '')
      const value = content || (target ? '等待终端输出…' : '目标标签已关闭')
      if (pre.textContent !== value) { pre.textContent = value; pre.scrollTop = pre.scrollHeight }
    }
    const checked = visible.filter((s) => this.selected.has(s.id)).length
    this.selectAll.checked = !!visible.length && checked === visible.length
    this.selectAll.indeterminate = checked > 0 && checked < visible.length
    this.selection.textContent = this.selected.size ? `已选 ${this.selected.size} 个 / 当前显示 ${visible.length} 个` : `选择实例 · ${visible.length} 个`
    if (focused && !focused.isConnected && focusedInstance && focusLabel) this.list.querySelector<HTMLElement>(`[data-instance-id="${CSS.escape(focusedInstance)}"] [aria-label="${CSS.escape(focusLabel)}"]`)?.focus({ preventScroll: true })
    this.updateControls()
  }

  private card(instance: InstanceSnapshot) {
    const card = el('article', 'mgr-instance')
    card.dataset.instanceId = instance.id
    card.style.setProperty('--instance-color', instanceColor(instance.id, instance.identityColor))
    card.classList.toggle('selected', this.selected.has(instance.id))
    const header = el('div', 'mgr-instance-header')
    const check = el('input'); check.type = 'checkbox'; check.checked = this.selected.has(instance.id); check.setAttribute('aria-label', `选择实例 ${instance.name}`)
    check.onchange = () => { if (check.checked) this.select(instance); else this.selected.delete(instance.id); this.renderInstances() }
    const heading = el('div', 'mgr-instance-heading'); const name = el('h3', '', instance.name); name.title = instance.name
    heading.append(name, el('span', 'mgr-muted', `${instanceLabel(instance.pid)} · ${instance.group || '未分组'}`))
    header.append(check, heading, button(Pencil, `编辑实例 ${instance.name}`, () => this.renameDialog(instance)), button(X, `关闭实例 ${instance.name}`, () => this.closeDialog(instance)))
    const targetId = this.sessions.get(instance.id) ?? instance.activeSessionId
    const active = instance.sessions.find((s) => s.id === targetId)
    const cwd = active?.cwd || instance.cwd
    const path = el('div', 'mgr-instance-path', cwd || '默认目录'); path.title = cwd
    const session = el('select', 'mgr-session-select'); session.setAttribute('aria-label', `${instance.name} 的目标终端`)
    for (const item of instance.sessions) session.append(option(item.id, `${item.title}${item.exited ? '（已退出）' : ''}`))
    if (targetId && !instance.sessions.some((s) => s.id === targetId)) session.append(option(targetId, '原目标标签已关闭'))
    session.value = targetId
    if (!instance.sessions.length) session.append(option('', '无终端标签'))
    session.onchange = () => { this.sessions.set(instance.id, session.value); this.renderInstances() }
    const pre = el('pre', 'mgr-terminal-preview')
    pre.title = '所选目标标签的终端输出'; pre.setAttribute('aria-label', `${instance.name} 目标标签输出摘要`)
    const target = el('div', 'mgr-instance-target')
    const count = el('span', 'mgr-muted', `${instance.sessions.length} 个标签`)
    const locate = button(LocateFixed, `定位终端 ${instance.name} · ${instanceLabel(instance.pid)}`, async () => {
      if (this.page >= 0) {
        this.management = false
        this.solo = ''
        const index = this.slots.indexOf(instance.id)
        if (index < 0) return
        await this.arrange(Math.floor(index / 6))
      }
      void this.action(instance.id, { type: 'focus', sessionId: this.sessions.get(instance.id) ?? instance.activeSessionId, identify: true })
    }, '定位终端')
    locate.classList.add('mgr-locate')
    target.append(count, locate)
    const footer = el('div', 'mgr-instance-footer')
    const outcome = this.outcomes.get(instance.id)
    const init = instance.initialization
    const initializationIssue = init && (init.state === 'failed' || init.state === 'cancelled')
    const state = outcome?.state || (instance.busy ? 'running' : initializationIssue ? init.state : active?.exited || !active ? 'exited' : init?.state || 'online')
    const result = el('span', `mgr-state ${state}`, outcome?.message || (instance.busy ? instance.progress || '正在处理' : initializationIssue ? `${init.message} · ${init.packName}` : active?.exited ? '目标已退出' : !active ? '无可用目标' : init ? `${init.message} · ${init.packName}` : '在线'))
    result.title = result.textContent || ''; footer.append(result)
    card.append(header, path, session, target, pre, footer)
    return card
  }

  private updateControls() {
    if (!this.sendButton) return
    const count = this.targets().length
    this.sendButton.replaceChildren(icon(Send), document.createTextNode(`发送至 ${count} 个实例`))
    this.sendButton.disabled = !!this.abort || !count || (this.mode === 'text' ? !this.text.value.trim() : !this.currentPack())
    this.scope.disabled = !!this.abort
    this.stopButton.hidden = !this.abort
    this.retryButton.hidden = !!this.abort || ![...this.outcomes.values()].some((r) => r.state === 'failed')
  }

  private async send() {
    if (this.abort) return
    const targets = this.targets()
    if (!targets.length) { this.notify('请先选择实例', true); return }
    let command: (sessionId: string) => InstanceCommand
    if (this.mode === 'text') {
      const text = this.text.value; const submit = this.submit.checked
      if (!text.trim() || !validText(text)) { this.notify('内容为空、过长或包含终端控制字符，未发送', true); return }
      command = (sessionId) => ({ type: 'send', sessionId, text, submit })
    } else {
      const selected = this.currentPack()
      if (!selected) return
      const pack = { ...selected, autoSubmit: this.submit.checked }
      command = (sessionId) => ({ type: 'pack', sessionId, pack })
    }
    await this.batch(targets, command)
  }

  private async batch(targets: Target[], command: (sessionId: string) => InstanceCommand) {
    if (this.abort) return
    this.lastRun = { targets, command }; this.outcomes.clear()
    const abort = new AbortController(); this.abort = abort; this.updateControls()
    const started = Date.now()
    await runBatch(targets.map((target) => ({ id: target.id, value: target })), async (target, id) => {
      this.running.add(id)
      try { return await window.spark.instances.dispatch(id, command(target.sessionId)) }
      finally { this.running.delete(id) }
    }, abort.signal, (id, result) => {
      this.outcomes.set(id, result)
      if (!this.disposed) { this.renderInstances(); this.renderHistory(targets) }
    })
    this.abort = undefined
    if (this.disposed) return
    const success = [...this.outcomes.values()].filter((r) => r.state === 'success').length
    this.notify(`${abort.signal.aborted ? '已停止' : '发送结束'}：${success}/${targets.length} 成功 · ${((Date.now() - started) / 1000).toFixed(1)} 秒`, success !== targets.length)
    this.updateControls(); void this.refresh()
  }

  private renderHistory(targets: Target[]) {
    this.history.replaceChildren()
    for (const target of targets) {
      const result = this.outcomes.get(target.id)
      if (!result) continue
      const row = el('div', `mgr-history-item ${result.state}`)
      row.append(icon(result.state === 'success' ? Check : result.state === 'failed' ? X : ChevronRight), el('strong', '', target.name), el('span', '', result.message))
      row.title = `${target.name}: ${result.message}`; this.history.append(row)
    }
  }
  private async cancel() {
    this.abort?.abort()
    await Promise.all([...this.running].map(async (id) => { try { await window.spark.instances.dispatch(id, { type: 'cancel' }) } catch { /* The per-target outcome reports disconnects. */ } }))
    this.notify('已停止后续发送；已经送入终端的内容无法撤回')
  }
  private async retry() {
    if (!this.lastRun || this.abort) return
    const targets = this.lastRun.targets.filter((target) => this.outcomes.get(target.id)?.state === 'failed')
      .map((target) => ({ ...target, sessionId: this.sessions.get(target.id) ?? target.sessionId }))
    if (targets.length) await this.batch(targets, this.lastRun.command)
  }
  private async action(id: string, command: InstanceCommand) {
    try { const result = await window.spark.instances.dispatch(id, command); this.notify(result.message, !result.ok); void this.refresh() }
    catch (error) { this.notify(String(error), true) }
  }
  private notify(message: string, error = false) { this.notice.textContent = message; this.notice.classList.toggle('error', error) }

  private modal(title: string, canClose: () => boolean = () => true) {
    this.dialog?.close(); this.dialog?.remove()
    const dialog = el('dialog', 'mgr-dialog')
    const heading = el('div', 'mgr-dialog-heading')
    const id = `dialog-${crypto.randomUUID()}`
    const h = el('h2', '', title); h.id = id; dialog.setAttribute('aria-labelledby', id)
    heading.append(h, button(X, '关闭对话框', () => { if (canClose()) dialog.close() }))
    dialog.append(heading); document.getElementById('app')!.append(dialog)
    dialog.addEventListener('close', () => {
      dialog.remove()
      if (this.dialog === dialog) {
        this.dialog = undefined
        if (this.page >= 0 && !this.launching && !this.disposed) this.restoreWorkspace()
      }
    }, { once: true })
    dialog.addEventListener('cancel', (event) => { if (!canClose()) event.preventDefault() })
    this.dialog = dialog
    return dialog
  }

  private async showDialog(dialog: HTMLDialogElement, focus?: HTMLInputElement) {
    // Chromium's modal layer cannot cover owned HWNDs. Wait for native hides first.
    if (this.page >= 0) {
      await this.refresh()
      if (this.dialog !== dialog || this.disposed) return
      await this.arrange(this.page)
    }
    if (this.dialog !== dialog || this.disposed || !dialog.isConnected) return
    dialog.showModal()
    focus?.focus()
    focus?.select()
  }

  private packDialog(initial?: InjectionPack) {
    let dirty = false
    const error = el('p', 'mgr-form-error'); error.id = `pack-error-${crypto.randomUUID()}`; error.setAttribute('role', 'alert')
    const discard = button(X, '放弃内容包修改', () => load(selected), '放弃修改'); discard.hidden = true
    const canLeave = () => {
      if (!dirty) return true
      error.textContent = '内容包尚未保存，请先保存或放弃修改'; discard.hidden = false
      error.scrollIntoView({ block: 'nearest' })
      return false
    }
    const dialog = this.modal('内容包', canLeave); dialog.classList.add('mgr-pack-dialog')
    const layout = el('div', 'mgr-pack-library')
    const sidebar = el('nav', 'mgr-pack-library-list'); sidebar.setAttribute('aria-label', '内容包列表')
    const form = el('form', 'mgr-form mgr-pack-form'); form.setAttribute('aria-describedby', error.id)
    let selected: InjectionPack | undefined
    let readonly = false
    const name = input('内容包名称'); name.maxLength = 80; name.required = true
    const description = input('内容包说明'); description.maxLength = 300
    const mode = el('select'); mode.setAttribute('aria-label', '内容包启动方式')
    mode.append(option('codex', '启动 Codex'), option('gemini', '启动 Gemini'), option('text', '仅注入文本'), option('custom', '自定义启动命令'))
    const text = el('textarea'); text.setAttribute('aria-label', '初始化内容'); text.spellcheck = false; text.maxLength = MAX_TEXT_LENGTH
    const count = el('span', 'mgr-muted mgr-character-count')
    const submit = el('input'); submit.type = 'checkbox'; submit.setAttribute('aria-label', '内容包自动提交')
    const submitLabel = el('label', 'mgr-check'); submitLabel.append(submit, document.createTextNode('填入后自动提交'))
    const advanced = el('details', 'mgr-pack-advanced'); advanced.append(el('summary', '', '高级选项'))
    const advancedFields = el('div', 'mgr-form')
    const cwd = input('内容包默认目录', '', '沿用实例工作目录'); cwd.maxLength = 4096
    const browse = button(FolderOpen, '选择内容包默认目录', () => { void window.spark.pickFolder().then((value) => { if (value) { cwd.value = value; changed() } }).catch((e) => { error.textContent = String(e) }) })
    const cwdWrap = el('div', 'mgr-inline'); cwdWrap.append(cwd, browse)
    const command = input('内容包启动命令'); command.maxLength = 4096
    const pattern = input('应用输入就绪正则'); pattern.maxLength = 4096
    const commandField = field('启动命令', command)
    const patternField = field('输入就绪正则', pattern)
    advancedFields.append(field('默认工作目录（可选）', cwdWrap), commandField, patternField); advanced.append(advancedFields)
    const save = button(Save, '保存内容包', () => form.requestSubmit(), '保存内容包'); save.classList.add('primary')
    const copy = button(Copy, '复制内容包', () => {
      if (!canLeave() || !selected) return
      const source = selected
      load({ ...source, id: '', name: `${source.name.slice(0, 75)} 副本` }); dirty = true; discard.hidden = false; name.focus(); name.select()
    })
    const remove = button(Trash2, '删除内容包', () => {
      if (!selected || readonly || !canLeave()) return
      const used = this.saved.templates.filter((template) => template.rows.some((row) => row.packId === selected!.id))
      if (used.length) { error.textContent = `启动组合“${used.map((t) => t.name).join('、')}”正在使用此内容包，请先更换初始化包`; return }
      if (this.saved.defaults.packId === selected.id) { error.textContent = '实例默认配置正在使用此内容包，请先在启动设置中更换初始化包'; return }
      if (this.persist({ ...this.saved, packs: this.saved.packs.filter((pack) => pack.id !== selected!.id) })) {
        this.refreshPacks(); this.showPack(); this.updateControls(); load(); this.notify('内容包已删除')
      }
    })
    const actions = el('div', 'mgr-pack-editor-actions'); actions.append(discard, copy, remove, save)
    const title = el('h3', 'mgr-pack-editor-title')
    const textField = field('初始化内容', text); textField.append(count)
    form.append(title, field('名称', name), field('说明（可选）', description), field('启动方式', mode), textField, submitLabel, advanced, error, actions)
    const defaultCommand = `codex ${CODEX_SCROLLBACK_ARGS.join(' ')}`
    const defaultGeminiCommand = 'gemini'
    const updateMode = () => {
      commandField.hidden = mode.value === 'text'; patternField.hidden = mode.value !== 'custom'
      if (mode.value === 'codex' && (!command.value || command.value === defaultGeminiCommand)) command.value = defaultCommand
      if (mode.value === 'gemini' && (!command.value || command.value === defaultCommand)) command.value = defaultGeminiCommand
    }
    const changed = () => { if (!readonly) { dirty = true; error.textContent = ''; discard.hidden = false }; count.textContent = `${text.value.length.toLocaleString()} / ${MAX_TEXT_LENGTH.toLocaleString()} 字符` }
    form.addEventListener('input', changed)
    mode.onchange = () => { updateMode(); changed() }
    const renderList = () => {
      sidebar.replaceChildren(button(Plus, '新建内容包', () => { if (canLeave()) { load(); name.focus() } }, '新建内容包'))
      for (const [label, packs] of [['我的内容包', this.saved.packs], ['内置内容包', BUILTIN_PACKS]] as const) {
        sidebar.append(el('h3', '', label))
        if (!packs.length) sidebar.append(el('p', 'mgr-muted', '暂无内容包'))
        for (const pack of packs) {
          const item = el('button', 'mgr-pack-library-item', pack.name); item.type = 'button'; item.title = pack.name
          item.setAttribute('aria-label', `选择内容包 ${pack.name}`); item.setAttribute('aria-pressed', String(selected?.id === pack.id))
          item.onclick = () => { if (canLeave()) load(pack) }; sidebar.append(item)
        }
      }
    }
    const load = (pack?: InjectionPack) => {
      selected = pack; readonly = !!pack && BUILTIN_PACKS.some((builtin) => builtin.id === pack.id)
      name.value = pack?.name || ''; description.value = pack?.description || ''; text.value = pack?.injectText || ''
      mode.value = pack ? pack.launchCommand ? pack.inputTransport === 'codex-editor' ? 'codex' : isGeminiLaunchCommand(pack.launchCommand) ? 'gemini' : 'custom' : 'text' : 'codex'
      command.value = pack?.launchCommand || ''; pattern.value = pack?.inputReadyPattern || ''; cwd.value = pack?.cwd || ''; submit.checked = pack?.autoSubmit !== false
      for (const control of [name, description, text, mode, command, pattern, cwd, browse, submit, save]) control.disabled = readonly
      copy.disabled = !pack; remove.disabled = readonly || !pack?.id
      title.textContent = readonly ? '内置内容包' : pack?.id ? '编辑内容包' : '新建内容包'
      updateMode(); count.textContent = `${text.value.length.toLocaleString()} / ${MAX_TEXT_LENGTH.toLocaleString()} 字符`
      dirty = false; error.textContent = ''; discard.hidden = true; renderList()
    }
    form.onsubmit = (event) => {
      event.preventDefault()
      if (readonly) return
      const pack: InjectionPack = {
        ...selected, id: selected?.id || `custom-${crypto.randomUUID()}`, name: name.value.trim(), description: description.value.trim(),
        injectText: text.value, autoSubmit: submit.checked, cwd: cwd.value.trim(),
        launchCommand: mode.value === 'text' ? undefined : command.value.trim(),
        inputReadyPattern: mode.value === 'text' ? undefined : mode.value === 'codex' ? '^\\s*›\\s*$' : mode.value === 'gemini' ? GEMINI_INPUT_READY_PATTERN : pattern.value.trim(),
        inputTransport: mode.value === 'codex' ? 'codex-editor' : 'paste'
      }
      if (!pack.name) { error.textContent = '请填写内容包名称'; name.focus(); return }
      if (!pack.injectText?.trim() && !pack.launchCommand) { error.textContent = '请填写初始化内容或启动命令'; text.focus(); return }
      if (mode.value !== 'text' && !pack.launchCommand) { advanced.open = true; error.textContent = '请填写启动命令'; command.focus(); return }
      if (pack.launchCommand && pack.injectText && !pack.inputReadyPattern) { advanced.open = true; error.textContent = '请填写应用输入就绪正则'; pattern.focus(); return }
      if (!validPack(pack)) { error.textContent = '内容包含终端控制字符，或启动命令、正则格式无效'; return }
      if (this.saved.packs.some((other) => other.id !== pack.id && other.name === pack.name)) { error.textContent = '已有同名内容包，请更换名称'; name.focus(); return }
      const packs = [...this.saved.packs.filter((other) => other.id !== pack.id), pack]
      if (packs.length > 30) { error.textContent = '最多保存 30 个自定义内容包'; return }
      if (!this.persist({ ...this.saved, packs })) { error.textContent = this.notice.textContent; return }
      this.refreshPacks(); this.packSelect.value = pack.id; this.submit.checked = pack.autoSubmit !== false; this.showPack(); this.updateControls()
      load(pack); this.notify(`内容包“${pack.name}”已保存`)
    }
    form.onkeydown = (event) => {
      if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 's' || event.key === 'Enter')) { event.preventDefault(); if (!readonly) form.requestSubmit() }
    }
    layout.append(sidebar, form); dialog.append(layout)
    load(initial || this.saved.packs[0] || BUILTIN_PACKS[0]); void this.showDialog(dialog)
  }

  private renameDialog(instance: InstanceSnapshot) {
    const dialog = this.modal('编辑实例')
    const name = input('实例名称', instance.name); name.maxLength = 80
    const group = input('工作分组', instance.group); group.maxLength = 60
    const form = el('form', 'mgr-form'); form.append(field('实例名称', name), field('工作分组', group))
    const save = button(Check, '保存实例信息', () => { if (!name.value.trim()) { name.focus(); return }; void this.action(instance.id, { type: 'rename', name: name.value.trim(), group: group.value.trim() }); dialog.close() }, '保存')
    form.onsubmit = (e) => { e.preventDefault(); save.click() }; save.classList.add('primary')
    form.append(save); dialog.append(form); void this.showDialog(dialog, name)
  }
  private closeDialog(instance: InstanceSnapshot) {
    const dialog = this.modal('关闭实例')
    dialog.append(el('p', 'mgr-confirm-text', `关闭“${instance.name}”将结束其中 ${instance.sessions.length} 个终端及其子进程，未完成的任务可能中断。`))
    const actions = el('div', 'mgr-dialog-actions')
    const close = button(X, '确认关闭实例', () => { void this.action(instance.id, { type: 'close' }); dialog.close() }, '关闭实例'); close.classList.add('danger')
    actions.append(button(X, '取消关闭', () => dialog.close(), '取消'), close); dialog.append(actions); void this.showDialog(dialog)
  }

  private startupPackSelect(label: string, value = '') {
    const select = el('select'); select.setAttribute('aria-label', label); select.append(option('', '普通终端'))
    for (const [label, packs] of [['我的内容包', this.saved.packs], ['内置内容包', BUILTIN_PACKS]] as const) {
      if (!packs.length) continue
      const group = el('optgroup'); group.label = label
      for (const pack of packs) group.append(option(pack.id, pack.name))
      select.append(group)
    }
    if (value && !this.packs().some((pack) => pack.id === value)) select.append(option(value, '内容包已删除，请重新选择'))
    select.value = value
    return select
  }

  private directoryPicker(label: string, value: string, changed: () => void, directories = () => this.saved.directories) {
    const node = el('div', 'mgr-directory-picker')
    const path = input(label, value, '默认目录'); path.maxLength = 4096
    const favorites = el('select'); favorites.setAttribute('aria-label', `${label}：常用目录`)
    const refresh = () => {
      favorites.replaceChildren(option('', '手动输入 / 选择文件夹'))
      for (const item of directories()) favorites.append(option(item.path, `${item.name} · ${item.path}`))
      favorites.value = directories().find((item) => directoryKey(item.path) === directoryKey(path.value))?.path || ''
      favorites.title = favorites.selectedOptions[0]?.textContent || '常用目录'
    }
    const setValue = (value: string) => { path.value = value; refresh() }
    path.oninput = () => { refresh(); changed() }
    favorites.onchange = () => { if (favorites.value) path.value = favorites.value; refresh(); changed() }
    const inline = el('div', 'mgr-inline')
    inline.append(path, button(FolderOpen, `选择${label}`, () => {
      void window.spark.pickFolder().then((value) => { if (value && node.isConnected) { setValue(value); changed() } }).catch((error) => this.notify(String(error), true))
    }))
    node.append(favorites, inline); refresh()
    return { node, read: () => path.value.trim(), setValue, refresh }
  }

  private defaultsEditor(initial: LaunchDefaults, changed: (key: keyof LaunchDefaults) => void, directories?: () => SavedDirectory[]) {
    const node = el('div', 'mgr-default-fields')
    const count = el('input'); count.type = 'number'; count.min = '1'; count.max = '12'; count.step = '1'; count.required = true; count.value = String(initial.count); count.setAttribute('aria-label', '快速生成实例数量')
    const prefix = input('批量实例名称前缀', initial.namePrefix); prefix.maxLength = 65
    const group = input('默认实例分组', initial.group, '未分组'); group.maxLength = 60
    const pack = this.startupPackSelect('默认初始化内容包', initial.packId)
    const cwd = this.directoryPicker('默认工作目录', initial.cwd, () => changed('cwd'), directories)
    const identity = el('div', 'mgr-default-identity'); identity.append(field('实例数量', count), field('名称前缀', prefix))
    node.append(identity, field('工作目录', cwd.node), field('工作分组', group), field('初始化内容包', pack))
    count.oninput = () => { if (count.validity.valid) changed('count') }
    prefix.oninput = () => changed('namePrefix'); group.oninput = () => changed('group'); pack.onchange = () => changed('packId')
    const read = (): LaunchDefaults => ({ count: Number(count.value), namePrefix: prefix.value.trim() || '终端', cwd: cwd.read(), group: group.value.trim(), packId: pack.value })
    return { node, read, count, refreshDirectories: cwd.refresh, valid: () => count.reportValidity() && validLaunchDefaults(read()) }
  }

  private launchSettingsDialog() {
    let dirty = false
    const error = el('p', 'mgr-form-error'); error.id = `settings-error-${crypto.randomUUID()}`; error.setAttribute('role', 'alert')
    const discard = button(X, '放弃启动设置修改', () => { dirty = false; dialog.close() }, '放弃修改'); discard.hidden = true
    const changed = () => { dirty = true; discard.hidden = false; error.textContent = '' }
    const dialog = this.modal('启动设置', () => {
      if (!dirty) return true
      error.textContent = '启动设置尚未保存，请先保存或放弃修改'; error.scrollIntoView({ block: 'nearest' }); return false
    }); dialog.classList.add('mgr-settings-dialog')
    const form = el('form', 'mgr-form'); form.setAttribute('aria-describedby', error.id)
    const directoryRows = el('div', 'mgr-directory-rows')
    const directories: { node: HTMLElement; read: () => SavedDirectory }[] = []
    const defaults = this.defaultsEditor(this.saved.defaults, changed, () => directories.map((item) => item.read()).filter(validSavedDirectory))
    const empty = el('p', 'mgr-muted', '暂无常用目录')
    const update = () => { empty.hidden = !!directories.length; defaults.refreshDirectories() }
    const add = (initial?: SavedDirectory) => {
      if (directories.length >= 50) { error.textContent = '最多保存 50 个常用目录'; return }
      const node = el('div', 'mgr-directory-row')
      const name = input('常用目录名称', initial?.name || '', '项目名称'); name.maxLength = 80
      const path = input('常用目录路径', initial?.path || '', '目录完整路径'); path.maxLength = 4096
      const id = initial?.id || `directory-${crypto.randomUUID()}`
      const item = { node, read: () => ({ id, name: name.value.trim(), path: path.value.trim() }) }
      const pathWrap = el('div', 'mgr-inline')
      pathWrap.append(path, button(FolderOpen, '浏览常用目录', () => {
        void window.spark.pickFolder().then((value) => { if (value && node.isConnected) { path.value = value; changed(); update() } }).catch((e) => { error.textContent = String(e) })
      }))
      node.append(field('名称', name), field('目录', pathWrap), button(Trash2, '移除此常用目录', () => { directories.splice(directories.indexOf(item), 1); node.remove(); changed(); update() }))
      node.addEventListener('input', update)
      directories.push(item); directoryRows.append(node); update()
      if (!initial) { changed(); name.focus() }
    }
    const directorySection = el('section', 'mgr-settings-section')
    const heading = el('div', 'mgr-settings-heading')
    heading.append(el('h3', '', '常用目录'), button(Plus, '添加常用目录', () => add(), '添加目录'))
    directorySection.append(heading, empty, directoryRows)
    const defaultSection = el('section', 'mgr-settings-section'); defaultSection.append(el('h3', '', '实例默认配置'), defaults.node)

    const geminiSection = el('section', 'mgr-settings-section')
    const geminiHeading = el('div', 'mgr-settings-heading')
    const geminiStatus = el('p', 'mgr-muted', '正在检测本机 gemini CLI…')
    const geminiModelSelect = el('select'); geminiModelSelect.setAttribute('aria-label', 'Gemini 默认模型')
    const renderGeminiModels = (models: readonly { id: string; label: string }[], selected: string) => {
      geminiModelSelect.replaceChildren(...models.map((m) => option(m.id, m.label === m.id ? m.id : `${m.label} (${m.id})`)))
      geminiModelSelect.value = normalizeGeminiModel(selected)
    }
    renderGeminiModels(BUILTIN_GEMINI_MODELS, DEFAULT_GEMINI_MODEL)
    const geminiArgsInput = input('Gemini CLI 默认启动参数', '', '例如：--yolo 或 --approval-mode auto_edit（留空仅传模型）')
    geminiArgsInput.maxLength = 1000
    const loadGeminiStatus = async (forceRefresh = false) => {
      if (!window.spark.gemini?.status) {
        geminiStatus.textContent = '当前环境未启用 Gemini 状态接口，将使用内置模型列表'
        return
      }
      if (forceRefresh) geminiStatus.textContent = '正在刷新本机 gemini CLI 模型列表…'
      try {
        const status = await window.spark.gemini.status(forceRefresh)
        renderGeminiModels(status.models, status.defaultModel)
        if (!dirty) geminiArgsInput.value = status.defaultArgs || ''
        geminiStatus.textContent = status.cliAvailable
          ? '已检测到本机 gemini CLI，终端启动时将自动应用以下默认模型与参数'
          : '未在 PATH 中检测到 gemini CLI；安装后可点击刷新识别可用模型'
      } catch {
        geminiStatus.textContent = '无法读取本机 gemini CLI 状态，暂显示内置模型列表'
      }
    }
    const refreshGemini = button(RefreshCw, '刷新本机 Gemini CLI 模型列表', () => { void loadGeminiStatus(true) }, '刷新模型')
    geminiHeading.append(el('h3', '', 'Gemini CLI 设置'), refreshGemini)
    const geminiFields = el('div', 'mgr-default-fields')
    geminiFields.append(field('默认模型', geminiModelSelect), field('默认启动参数（可选）', geminiArgsInput))
    geminiSection.append(geminiHeading, geminiStatus, geminiFields)
    void loadGeminiStatus(false)

    const save = button(Save, '保存启动设置', () => {}, '保存设置'); save.type = 'submit'; save.classList.add('primary')
    const actions = el('div', 'mgr-pack-editor-actions'); actions.append(discard, save)
    form.append(directorySection, defaultSection, geminiSection, error, actions); dialog.append(form)
    form.addEventListener('input', changed)
    form.onsubmit = async (event) => {
      event.preventDefault()
      const values = directories.map((item) => item.read())
      if (values.some((item) => !validSavedDirectory(item))) { error.textContent = '请为每个常用目录填写名称和有效路径'; return }
      if (new Set(values.map((item) => directoryKey(item.path))).size !== values.length) { error.textContent = '常用目录路径重复，请合并后保存'; return }
      if (new Set(values.map((item) => item.name.toLowerCase())).size !== values.length) { error.textContent = '常用目录名称重复，请使用不同名称'; return }
      if (!defaults.valid()) { error.textContent = '请填写有效默认配置，每批可打开 1 至 12 个实例'; return }
      if (this.missingPack([expandLaunchDefaults(defaults.read())[0]])) { error.textContent = '初始化内容包已不存在，请重新选择'; return }
      // eslint-disable-next-line no-control-regex -- Reject terminal control characters in CLI arguments.
      if (/[\r\n\x00-\x1f\x7f]/.test(geminiArgsInput.value)) { error.textContent = 'Gemini 启动参数不能包含换行或终端控制字符'; geminiArgsInput.focus(); return }
      if (!this.persist({ ...this.saved, directories: values, defaults: defaults.read() })) { error.textContent = this.notice.textContent; return }
      const nextModel = normalizeGeminiModel(geminiModelSelect.value)
      const nextArgs = normalizeGeminiArgs(geminiArgsInput.value)
      try {
        if (window.spark.gemini?.setModel) await window.spark.gemini.setModel(nextModel)
        if (window.spark.gemini?.setArgs) await window.spark.gemini.setArgs(nextArgs)
      } catch (e) {
        error.textContent = `保存 Gemini 设置失败：${String(e)}`
        return
      }
      dirty = false; dialog.close(); this.notify('常用目录、实例默认配置和 Gemini CLI 设置已保存')
    }
    form.onkeydown = (event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); form.requestSubmit() } }
    for (const item of this.saved.directories) add(item)
    update(); void this.showDialog(dialog)
  }

  private launchDialog(template?: LaunchTemplate) {
    const dialog = this.modal('批量打开实例'); dialog.classList.add('mgr-launch-dialog')
    const rows = el('div', 'mgr-launch-rows')
    const details = el('details', 'mgr-launch-details'); details.open = !!template
    const summary = el('summary', '', '逐个调整'); details.append(summary)
    const error = el('p', 'mgr-form-error'); error.id = `launch-error-${crypto.randomUUID()}`; error.setAttribute('role', 'alert')
    let custom = !!template
    const initial = template ? { ...this.saved.defaults, ...template.rows[0], count: template.rows.length, packId: template.rows[0].packId || '' } : this.saved.defaults
    const configs: { node: HTMLElement; read: () => InstanceConfig; apply: (key: keyof LaunchDefaults, settings: LaunchDefaults, index: number) => void }[] = []
    const defaults = this.defaultsEditor(initial, (key) => {
      if (!custom) { update(); return }
      if (key === 'count') {
        const settings = defaults.read()
        for (const item of configs.splice(settings.count)) item.node.remove()
        for (const row of expandLaunchDefaults(settings).slice(configs.length)) add(row)
      }
      else configs.forEach((item, index) => item.apply(key, defaults.read(), index))
      update()
    })
    const add = (initial?: InstanceConfig) => {
      if (configs.length >= 12) { this.notify('每批最多打开 12 个实例', true); return }
      const node = el('div', 'mgr-launch-row')
      const name = input('启动实例名称', initial?.name || `终端 ${configs.length + 1}`); name.maxLength = 80
      const cwd = this.directoryPicker('启动工作目录', initial?.cwd || '', () => {})
      const group = input('启动实例分组', initial?.group || '', '未分组'); group.maxLength = 60
      const pack = this.startupPackSelect('启动内容包', initial?.packId)
      const item = {
        node, read: (): InstanceConfig => ({ name: name.value.trim() || '终端', cwd: cwd.read(), group: group.value.trim(), packId: pack.value }),
        apply: (key: keyof LaunchDefaults, settings: LaunchDefaults, index: number) => {
          if (key === 'namePrefix') name.value = `${settings.namePrefix} ${index + 1}`
          if (key === 'cwd') cwd.setValue(settings.cwd)
          if (key === 'group') group.value = settings.group
          if (key === 'packId') pack.value = settings.packId
        }
      }
      const actions = el('div', 'mgr-inline')
      actions.append(button(Copy, '复制此启动配置', () => add(item.read())), button(Trash2, '移除此启动配置', () => { configs.splice(configs.indexOf(item), 1); node.remove(); update() }))
      node.append(field('实例名称', name), field('工作目录', cwd.node), field('分组', group), field('初始化内容包', pack), actions)
      configs.push(item); rows.append(node); update()
    }
    const regenerate = () => {
      if (!defaults.valid()) return
      configs.splice(0); rows.replaceChildren()
      // Build from one snapshot; adding rows also refreshes the visible count.
      for (const row of expandLaunchDefaults(defaults.read())) add(row)
    }
    const tools = el('div', 'mgr-launch-tools')
    tools.append(
      button(Copy, '按数量生成配置', () => { regenerate(); custom = true; details.open = true; update() }, '重新生成'),
      button(Plus, '添加一个实例配置', () => add({ ...expandLaunchDefaults({ ...defaults.read(), count: 1 })[0], name: `${defaults.read().namePrefix} ${configs.length + 1}` }), '添加实例')
    )
    details.append(tools, rows)
    details.ontoggle = () => { if (details.open && !custom) { regenerate(); custom = true; update() } }
    const bottom = el('div', 'mgr-launch-bottom')
    const templateName = input('启动组合名称', template?.name || '', '启动组合名称'); templateName.maxLength = 80
    const readRows = () => custom ? configs.map((item) => item.read()) : expandLaunchDefaults(defaults.read())
    const validate = () => {
      if (!defaults.valid()) { error.textContent = '每批可打开 1 至 12 个实例'; return false }
      if (!readRows().length) { error.textContent = '请至少保留一个实例'; return false }
      if (this.missingPack(readRows())) { error.textContent = '初始化内容包已不存在，请重新选择'; return false }
      return true
    }
    const launch = () => {
      if (!validate()) return
      const values = readRows(); dialog.close(); void this.launchRows(values)
    }
    const start = button(Play, '启动所有配置的实例', () => {}, '打开实例'); start.type = 'submit'; start.classList.add('primary')
    const update = () => {
      const count = custom ? configs.length : Number(defaults.count.value)
      if (custom && configs.length) defaults.count.value = String(configs.length)
      summary.textContent = `逐个调整${custom ? ` · ${configs.length} 个实例` : ''}`
      start.replaceChildren(icon(Play), document.createTextNode(Number.isInteger(count) && count >= 1 && count <= 12 ? `打开 ${count} 个实例` : '打开实例'))
    }
    const saveDefault = button(Save, '保存为实例默认配置', () => {
      if (!defaults.valid()) { error.textContent = '请填写有效默认配置，每批可打开 1 至 12 个实例'; return }
      if (this.missingPack([expandLaunchDefaults(defaults.read())[0]])) { error.textContent = '初始化内容包已不存在，请重新选择'; return }
      if (this.persist({ ...this.saved, defaults: defaults.read() })) { error.textContent = ''; this.notify('实例默认配置已保存'); defaultStatus.textContent = '已保存' }
      else error.textContent = this.notice.textContent
    }, '保存为默认')
    const defaultStatus = el('span', 'mgr-muted'); defaultStatus.setAttribute('role', 'status')
    defaults.node.addEventListener('input', () => { defaultStatus.textContent = '' })
    defaults.node.addEventListener('change', () => { defaultStatus.textContent = '' })
    const common = el('section', 'mgr-launch-common')
    const heading = el('div', 'mgr-settings-heading'); heading.append(el('h3', '', '统一配置'), defaultStatus, saveDefault)
    common.append(heading, defaults.node)
    const save = button(Save, '保存当前启动组合', () => {
      const name = templateName.value.trim()
      if (!name) { error.textContent = '请填写组合名称'; templateName.focus(); return }
      if (!validate()) return
      const remaining = this.saved.templates.filter((t) => t.name !== (template?.name || name))
      if (remaining.length >= 20) { error.textContent = '最多保存 20 个启动组合'; return }
      if (this.persist({ ...this.saved, templates: [...remaining, { name, rows: readRows() }] })) { error.textContent = ''; this.notify('启动组合已保存') }
      else error.textContent = this.notice.textContent
    })
    bottom.append(templateName, save)
    if (template) bottom.append(button(Trash2, '删除此启动组合', () => { if (this.persist({ ...this.saved, templates: this.saved.templates.filter((t) => t !== template) })) dialog.close() }))
    bottom.append(start)
    const form = el('form', 'mgr-launch-form'); form.setAttribute('aria-describedby', error.id)
    form.append(common, details, error, bottom); form.onsubmit = (event) => { event.preventDefault(); launch() }
    dialog.append(form)
    for (const row of template?.rows || []) add(row)
    update(); void this.showDialog(dialog, defaults.count)
  }

  private launching = false
  private missingPack(rows: InstanceConfig[]) { return rows.some((row) => row.packId && !this.packs().some((pack) => pack.id === row.packId)) }
  private async launchRows(rows: InstanceConfig[]) {
    if (this.launching) { this.notify('上一批实例仍在启动，请稍候', true); return }
    if (this.missingPack(rows)) { this.notify('初始化内容包已不存在，请编辑启动组合重新选择', true); return }
    this.launching = true; this.notify(`正在打开 ${rows.length} 个实例…`)
    try {
      const before = new Set((await window.spark.instances.list()).map((s) => s.id))
      const results = await window.spark.instances.launch(rows)
      // A poll started during sequential startup may not include the last window.
      await this.polling
      await this.refresh()
      this.syncSlots()
      const firstNew = this.slots.findIndex(id => id && !before.has(id))
      for (const instance of this.snapshots) if (!before.has(instance.id)) this.select(instance)
      this.renderInstances()
      const failed = results.filter((r) => !r.ok)
      if (failed.length < results.length) {
        this.management = false
        this.solo = ''
        await this.arrange(Math.floor(Math.max(0, firstNew) / 6))
        if (failed.length) this.workspaceStatus.textContent += ' · ' + failed.length + ' 个启动失败'
      }
      this.notify(failed.length ? `已打开 ${results.length - failed.length}/${rows.length} 个：${failed.map((r) => `${r.name}：${r.message}`).join('；')}` : `已打开 ${rows.length} 个实例`, !!failed.length)
    } catch (error) { this.notify(`批量启动失败：${String(error)}`, true) }
    finally {
      this.launching = false
      if (this.page >= 0 && !this.disposed) this.restoreWorkspace()
    }
  }

  dispose() {
    this.offAction()
    this.field.dispose()
    clearTimeout(this.restoreTimer)
    this.disposed = true; clearInterval(this.interval); this.reviewMonitor.dispose(); void this.cancel(); this.dialog?.close()
  }
}

export function mountInstanceManager() {
  const manager = new InstanceManager()
  window.addEventListener('unload', () => manager.dispose(), { once: true })
  return manager
}
