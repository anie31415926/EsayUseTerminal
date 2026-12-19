import type { ImageAttachment } from '../src/shared/images'
import { DraftAttachments } from '../src/ui/DraftAttachments'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP438DwHwAGgAJ/MhsQdQAAAABJRU5ErkJggg=='
const preview = `data:image/png;base64,${png}`
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
const settle = async () => { for (let i = 0; i < 4; i++) await frame() }
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const assert = (ok: boolean, message: string) => { if (!ok) throw new Error(message) }
type Test = (name: string, run: () => void | Promise<void>) => Promise<void>

export async function runImageInputTests(test: Test, dataHandlers: Map<string, (data: string) => void>, writes: { id: string; text: string }[]) {
  const previous = window.spark.images
  const previousPath = window.spark.getPathForFile
  window.spark.getPathForFile = (file) => file.name === 'blob' ? '' : `C:\\视频 clips\\${file.name}`
  let nextImage = 0
  const released: string[] = []
  const retained: string[] = []
  const makeImage = (): ImageAttachment => ({ id: `image-${++nextImage}`, path: `C:\\截图缓存 with spaces\\${nextImage}.png`, preview, width: 1280, height: 720 })
  let deferred: ((image: ImageAttachment) => void) | null = null
  let delayLoad = false
  window.spark.images = {
    paste: async () => makeImage(),
    addVideo: async (_bytes, extension) => ({ id: 'cached-video', path: `C:\\cache\\video.${extension}` }),
    add: async () => delayLoad ? new Promise((resolve) => { deferred = resolve }) : makeImage(),
    preview: async () => preview,
    release: async (ids) => { released.push(...ids) },
    retain: async (ids) => { retained.push(...ids) }
  }
  document.getElementById('btn-new-tab')!.click()
  await settle()
  const id = document.querySelector<HTMLElement>('.tab.active')!.dataset.id!
  const host = document.getElementById('terminal-host')!
  const terminal = host.querySelector<HTMLTextAreaElement>('.session-host:not([style*="display: none"]) textarea')!
  const draft = () => document.querySelector<HTMLTextAreaElement>('.input-editor:not([hidden]) textarea')!
  const key = (target: HTMLElement, code: string, options: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...options }))
  const screenshot = () => new File([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], 'screenshot.png', { type: 'image/png' })
  const paste = (...files: File[]) => {
    const transfer = new DataTransfer()
    for (const file of files.length ? files : [screenshot()]) transfer.items.add(file)
    transfer.setData('text/plain', 'clipboard text that should not replace the screenshot')
    const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
    draft().dispatchEvent(event)
    return event
  }
  try {
    await test('late screenshot previews never open after hiding or removing their attachment', async () => {
      const original = window.spark.images.preview
      let resolvePreview: (value: string) => void = () => {}
      window.spark.images.preview = () => new Promise((resolve) => { resolvePreview = resolve })
      const attachments = new DraftAttachments(() => {}, () => {})
      document.body.append(attachments.element)
      const image = { id: 'preview-race', path: 'test.png', preview, width: 1, height: 1 }
      try {
        attachments.add(image)
        attachments.element.querySelector<HTMLButtonElement>('.input-image-open')!.click()
        attachments.setVisible(false)
        resolvePreview(preview)
        await settle()
        assert(!document.querySelector('.image-preview'), 'background attachment stole focus with a late modal')
        attachments.setVisible(true)
        attachments.element.querySelector<HTMLButtonElement>('.input-image-open')!.click()
        attachments.element.querySelector<HTMLButtonElement>('.input-image-remove')!.click()
        resolvePreview(preview)
        await settle()
        assert(!document.querySelector('.image-preview'), 'deleted attachment opened a late preview')
      } finally { attachments.dispose(); window.spark.images.preview = original }
    })
    await test('terminal Ctrl+V opens a screenshot draft without sending image paths to the PTY', async () => {
      const start = writes.length
      terminal.focus()
      key(terminal, 'KeyV', { ctrlKey: true })
      await settle()
      assert(!!draft() && document.activeElement === draft(), 'screenshot did not open and focus the local composer')
      assert(document.querySelectorAll('.input-image').length === 1 && writes.length === start, 'pasting a screenshot wrote to the PTY')
    })
    await test('terminal context-menu paste uses the same screenshot import as Ctrl+V and restores input focus', async () => {
      const start = writes.length
      const sessionHost = terminal.closest<HTMLElement>('.session-host')!
      const originalPaste = window.spark.images.paste
      window.spark.images.paste = async () => ({ id: 'context-image', path: 'context.png', preview, width: 1, height: 1 })
      terminal.focus()
      sessionHost.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }))
      const menu = document.querySelector<HTMLElement>('.context-menu')!
      const pasteButton = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent!.startsWith('粘贴'))!
      pasteButton.click()
      await settle()
      window.spark.images.paste = originalPaste
      assert(document.querySelectorAll('.input-image').length === 2 && writes.length === start, 'right-click paste bypassed screenshot import')
      assert(document.activeElement === draft(), 'right-click paste did not focus the screenshot composer')
      document.querySelectorAll<HTMLButtonElement>('.input-image-remove')[1].click()
    })
    await test('clipboard image files become attachments while mixed clipboard text leaves the caption untouched', async () => {
      draft().value = '查看报错'
      const event = paste()
      await settle()
      assert(event.defaultPrevented, 'image paste used the textarea text path')
      assert(document.querySelectorAll('.input-image').length === 2 && draft().value === '查看报错', 'mixed clipboard text corrupted the caption or lost an image')
    })
    await test('screenshot previews open and removing an attachment releases only that image', async () => {
      document.querySelector<HTMLButtonElement>('.input-image-open')!.click()
      await settle()
      const dialog = document.querySelector<HTMLDialogElement>('.image-preview')!
      assert(dialog.open && !!dialog.querySelector('img')!.src, 'full screenshot preview did not open')
      dialog.close()
      document.querySelector<HTMLButtonElement>('.input-image-remove')!.click()
      await settle()
      assert(released.includes('image-1') && document.querySelectorAll('.input-image').length === 1, 'removing a screenshot lost the wrong attachment')
    })
    await test('Codex receives native image path paste, caption and exactly one separate Enter', async () => {
      dataHandlers.get(id)!('\x1b[?2004h\x1b]7501;state=idle:app=codex\x1b\\')
      await settle()
      const start = writes.length
      key(draft(), 'Enter')
      key(draft(), 'Enter')
      await pause(600)
      const sent = writes.slice(start).map((item) => item.text)
      assert(sent.length === 3 && sent[0].startsWith('\x1b[200~"C:') && sent[0].endsWith('2.png"\x1b[201~'), 'image was not pasted as one quoted path')
      assert(sent[1] === '\x1b[200~查看报错\x1b[201~' && sent[2] === '\r', 'caption and submission were combined or sent twice')
      assert(retained.includes('image-2') && !draft().value && !document.querySelector('.input-image'), 'successful send lost its cached file or retained the draft')
    })
    await test('an image-only draft is submitted and retained for Codex to read', async () => {
      paste()
      await settle()
      const start = writes.length
      key(draft(), 'Enter')
      await pause(600)
      assert(writes.length === start + 2 && writes.at(-1)!.text === '\r', 'image-only message was ignored or added empty text')
      assert(retained.includes('image-3') && !released.includes('image-3'), 'sent image was deleted before Codex could read it')
    })
    await test('screenshots are never executed as shell commands and failed sends preserve the whole draft', async () => {
      dataHandlers.get(id)!('\x1b[?2004l')
      await settle()
      paste()
      await settle()
      draft().value = '保留说明'
      const start = writes.length
      key(draft(), 'Enter')
      await settle()
      assert(writes.length === start && draft().value === '保留说明' && !!document.querySelector('.input-image'), 'unsupported shell received an image path or lost the draft')
      assert(document.querySelector('.input-editor-error')!.textContent!.includes('Codex'), 'unsupported target had no useful feedback')
      document.querySelector<HTMLButtonElement>('.input-image-remove')!.click()
      draft().value = ''
      dataHandlers.get(id)!('\x1b[?2004h\x1b]7501;state=idle:app=codex\x1b\\')
      await settle()
    })
    await test('video files stay in the draft on a shell and removing one never deletes the original', async () => {
      dataHandlers.get(id)!('\x1b[?2004l')
      await settle()
      const start = writes.length
      const before = released.length
      draft().value = '检查录屏'
      const event = paste(new File(['video'], '测试 1.MP4'), new File(['video'], '测试 2.mov', { type: 'video/quicktime' }))
      key(draft(), 'Enter')
      await settle()
      assert(event.defaultPrevented && writes.length === start && draft().value === '检查录屏', 'video paste replaced text or executed in shell')
      assert(document.querySelectorAll('.input-video').length === 2, 'failed send lost video attachments')
      document.querySelector<HTMLButtonElement>('.input-video .input-image-remove')!.click()
      assert(released.length === before && document.querySelectorAll('.input-video').length === 1, 'removing a video released the original or its neighbor')
      dataHandlers.get(id)!('\x1b[?2004h\x1b]7501;state=idle:app=codex\x1b\\')
      await settle()
      paste(screenshot(), new File(['video'], '录屏.mkv'))
      key(draft(), 'Enter')
      await pause(650)
      const sent = writes.slice(start).map((item) => item.text)
      assert(sent.length === 3 && sent[0].includes('.png"') && sent[2] === '\r', 'mixed attachments did not submit once')
      assert(sent[1] === '\x1b[200~检查录屏 视频文件："C:\\视频 clips\\测试 2.mov" "C:\\视频 clips\\录屏.mkv"\x1b[201~', 'caption or video paths changed')
      assert(!document.querySelector('.input-video') && !draft().value, 'sent videos remained in the draft')
    })
    await test('clipboard-only video can be previewed and sent without a caption', async () => {
      const canvas = document.createElement('canvas')
      const stream = canvas.captureStream(10)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
      const recording = new Promise<Blob>((resolve) => { recorder.ondataavailable = (event) => resolve(event.data) })
      recorder.start()
      canvas.getContext('2d')!.fillRect(0, 0, 40, 40)
      await pause(200)
      recorder.stop()
      const clip = await recording
      stream.getTracks().forEach((track) => track.stop())
      const start = writes.length
      paste(new File([clip], 'blob', { type: 'video/webm' }))
      await settle()
      document.querySelector<HTMLButtonElement>('.input-video .input-image-open')!.click()
      const player = document.querySelector<HTMLVideoElement>('.image-preview video')!
      await player.play()
      assert(player.controls && player.videoWidth === canvas.width, 'preview could not decode the pasted video')
      player.closest('dialog')!.close()
      await settle()
      assert(player.paused && !document.querySelector('.image-preview'), 'video kept playing after close')
      key(draft(), 'Enter')
      await pause(400)
      assert(writes.length === start + 2 && writes[start].text.includes('视频文件："C:\\cache\\video.webm"') && writes.at(-1)!.text === '\r', 'video-only send failed')
      assert(retained.includes('cached-video') && !released.includes('cached-video'), 'sent video was not retained')
    })
    await test('empty videos fail without sending the caption alone and plain links still paste as text', async () => {
      const start = writes.length
      draft().value = '保留说明'
      paste(new File([], 'empty.mp4'))
      key(draft(), 'Enter')
      await settle()
      assert(writes.length === start && draft().value === '保留说明' && !document.querySelector('.input-video'), 'empty file lost the caption')
      const data = new DataTransfer()
      data.setData('text/plain', 'https://example.com/test.mp4')
      const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      draft().dispatchEvent(event)
      assert(!event.defaultPrevented, 'link paste was intercepted')
      draft().value = ''
    })
    await test('Enter waits for a pending screenshot import before submitting an image-only draft', async () => {
      delayLoad = true
      paste()
      const start = writes.length
      key(draft(), 'Enter')
      await settle()
      assert(writes.length === start && draft().readOnly, 'pending screenshot was skipped or sent early')
      const image = makeImage()
      deferred!(image)
      await pause(600)
      assert(writes.length === start + 2 && retained.includes(image.id), 'pending screenshot was not included in the submitted message')
    })
    await test('closing a session during screenshot import releases the late attachment without sending input', async () => {
      paste()
      await settle()
      const start = writes.length
      key(draft(), 'KeyW', { ctrlKey: true, shiftKey: true })
      const image = makeImage()
      deferred!(image)
      await settle()
      assert(released.includes(image.id) && writes.length === start && !document.querySelector('.input-image'), 'closed composer leaked a screenshot or sent deferred input')
    })
  } finally {
    window.spark.images = previous
    window.spark.getPathForFile = previousPath
  }
}
