import { LIBRARY_KEY, libraryPacks } from '../presets/library'
import { preferences } from '../core/preferences'
import type { InjectionPack } from '../presets/types'
import { registerInputShortcut } from '../shortcuts'
import { OperationFeedback } from './OperationFeedback'
import type { PackLaunchOptions, PackLaunchResult } from '../presets/launch'

const LAST_KEY = 'spark.lastPackId'

/**
 * 内容包栏：在当前标签启动或注入所选内容包。
 * 内置包和管理器保存的自定义包共用一个内容库。
 */
export class PackBar {
  private select: HTMLSelectElement
  private onLaunch: (pack: InjectionPack, options: PackLaunchOptions, startup: boolean) => Promise<PackLaunchResult>
  private launching = false
  private feedback = new OperationFeedback()
  private packs: InjectionPack[] = []
  private signature = ''
  private events = new AbortController()
  private off: (() => void)[] = []

  constructor(onLaunch: (pack: InjectionPack, options: PackLaunchOptions, startup: boolean) => Promise<PackLaunchResult>) {
    this.onLaunch = onLaunch
    this.select = document.getElementById('pack-select')! as HTMLSelectElement
    document.getElementById('terminal-host')!.before(this.feedback.element)

    this.refreshPacks()

    let lastId = ''
    try { lastId = preferences.getItem(LAST_KEY) || '' } catch { /* Persistence is optional. */ }
    if (lastId && [...this.select.options].some((o) => o.value === lastId)) {
      this.select.value = lastId
    }

    const { signal } = this.events
    document.getElementById('pack-launch')!.addEventListener('click', () => { void this.fire() }, { signal })
    window.addEventListener('focus', () => this.refreshPacks(), { signal })
    this.select.addEventListener('pointerdown', () => this.refreshPacks(), { signal })
    this.off.push(registerInputShortcut('pack.launch', this.select, () => { void this.fire() }))
    const unsubscribe = window.spark?.preferences?.onChange?.((key) => { if (key === LIBRARY_KEY) this.refreshPacks() })
    if (unsubscribe) this.off.push(unsubscribe)
    window.addEventListener('storage', (event) => { if (event.key === LIBRARY_KEY) this.refreshPacks() }, { signal })
    window.addEventListener('unload', () => this.dispose(), { once: true, signal })
  }

  private refreshPacks() {
    let value: string | null = null
    try { value = preferences.getItem(LIBRARY_KEY) } catch { /* Built-in packs remain available. */ }
    const packs = libraryPacks(value)
    const signature = JSON.stringify(packs)
    if (signature === this.signature) return
    this.signature = signature; this.packs = packs
    const previous = this.select.value
    const placeholder = new Option('（不使用内容包）', '')
    this.select.replaceChildren(placeholder)
    for (const pack of packs) {
      const opt = new Option(pack.name, pack.id)
      if (pack.description) opt.title = pack.description
      this.select.append(opt)
    }
    this.select.value = packs.some((pack) => pack.id === previous) ? previous : ''
  }

  private async fire() {
    if (this.launching) return
    const id = this.select.value
    if (!id) return
    this.refreshPacks()
    const pack = this.packs.find((p) => p.id === id)
    if (!pack) return
    await this.launch(pack)
  }

  async launch(pack: InjectionPack, startup = false) {
    if (this.launching) return
    const id = pack.id
    try { preferences.setItem(LAST_KEY, id) } catch { /* 无痕忽略 */ }
    const button = document.getElementById('pack-launch')! as HTMLButtonElement
    this.launching = true
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    this.select.disabled = true
    const abort = new AbortController()
    const prefix = `${pack.name}：`
    this.feedback.start(prefix + '准备注入', () => abort.abort())
    let reportedError = false
    try {
      const result = await this.onLaunch(pack, {
        signal: abort.signal,
        onProgress: (message) => this.feedback.update(prefix + message),
        onError: (message) => {
          reportedError = true
          this.feedback.finish(prefix + message, !abort.signal.aborted)
        }
      }, startup)
      if (result === 'success') this.feedback.finish(prefix + (pack.autoSubmit === false ? '已注入，未自动发送' : '已完成'), false, 2200)
      else if (result === 'ignored') this.feedback.finish(prefix + '原标签已有注入任务')
      else if (result === 'cancelled') this.feedback.finish(prefix + '已停止自动操作，未继续发送；请检查当前草稿')
      else if (result === 'failed' && !reportedError) this.feedback.finish(prefix + '注入失败；请检查当前草稿后重试', true)
    } catch (error) {
      this.feedback.finish(prefix + (error instanceof Error ? error.message : String(error)), true)
    }
    finally {
      this.launching = false
      button.disabled = false
      button.removeAttribute('aria-busy')
      this.select.disabled = false
    }
  }

  dispose() { this.events.abort(); for (const off of this.off) off(); this.off = [] }
}
