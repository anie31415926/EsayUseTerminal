import { createElement, FileVideo, X } from 'lucide'
import { MAX_CLIPBOARD_VIDEO_BYTES, VIDEO_EXTENSIONS, type ImageAttachment, type VideoAttachment } from '../shared/images'
import { prepareLayoutChange } from '../core/LayoutChanges'

type Attachment = ImageAttachment | VideoAttachment
const mimeExtensions = new Map([['quicktime', 'mov'], ['x-matroska', 'mkv'], ['x-msvideo', 'avi'], ['ogg', 'ogv'], ['mp2t', 'ts']])

function videoExtension(file: File) {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase()
  // A .ts file with no video MIME type is usually TypeScript in a terminal.
  if (extension && VIDEO_EXTENSIONS.has(extension) && (extension !== 'ts' || file.type.startsWith('video/'))) return extension
  if (!file.type.startsWith('video/')) return
  const subtype = file.type.slice(6).split(';')[0]
  if (VIDEO_EXTENSIONS.has(subtype)) return subtype
  return mimeExtensions.get(subtype)
}

async function importVideo(file: File): Promise<VideoAttachment> {
  if (!file.size) throw new Error('视频文件为空或无法读取')
  const path = window.spark.getPathForFile(file)
  if (path) return { file, path, id: null }
  const extension = videoExtension(file)
  if (!extension) throw new Error('无法识别视频格式，请从文件夹复制视频文件')
  if (file.size > MAX_CLIPBOARD_VIDEO_BYTES) throw new Error('剪贴板视频超过 32 MiB，请从文件夹复制视频文件')
  const cached = await window.spark.images.addVideo(new Uint8Array(await file.arrayBuffer()), extension)
  return { file, ...cached }
}

function release(attachment: Attachment) {
  if (attachment.id) void window.spark.images.release([attachment.id]).catch(() => {})
}

/** Draft attachment ownership, clipboard loading and previews; no terminal knowledge. */
export class DraftAttachments {
  readonly element = document.createElement('div')
  private attachments: Attachment[] = []
  private pending = new Set<Promise<void>>()
  private tail: Promise<void> = Promise.resolve()
  private pasteError: Error | null = null
  private disposed = false
  private disabled = false
  private preview: HTMLDialogElement | null = null
  private previewRequest = 0
  private visible = true

  constructor(private onError: (message: string) => void, private onChange: () => void) {
    this.element.className = 'input-images'
    this.element.hidden = true
  }

  get items(): readonly Attachment[] { return this.attachments }
  get loading() { return this.pending.size > 0 }

  private async queue(load: () => Promise<void>) {
    this.pasteError = null
    const operation = this.tail.then(load).catch((error: unknown) => {
      this.pasteError = error instanceof Error ? error : new Error(String(error))
      if (!this.disposed) this.onError(this.pasteError.message)
    }).finally(() => this.pending.delete(operation))
    this.pending.add(operation)
    this.tail = operation
    await operation
  }

  async ready() {
    await Promise.all([...this.pending])
    const error = this.pasteError
    this.pasteError = null
    if (error) throw error
    // A borrowed video may have moved since paste. Probe one byte, not the entire file.
    for (const item of this.attachments) {
      if ('file' in item && !item.id) {
        try { await item.file.slice(0, 1).arrayBuffer() }
        catch { throw new Error(`视频“${item.file.name}”已变更或无法读取，请移除后重新粘贴`) }
      }
    }
  }

  add(attachment: Attachment) {
    if (this.disposed) { release(attachment); return }
    this.attachments.push(attachment)
    this.render()
  }

  async pasteClipboard(): Promise<boolean> {
    let found = false
    // Observe failures immediately, even while an earlier paste is still loading.
    const request = window.spark.images.paste().then((image) => ({ image }), (error: unknown) => ({ error }))
    await this.queue(async () => {
      const result = await request
      if ('error' in result) throw result.error
      const { image } = result
      if (image) { found = true; this.add(image) }
    })
    return found
  }

  handlePaste(event: ClipboardEvent) {
    const data = event.clipboardData
    if (!data) return
    const files = [...data.files].filter((file) => file.type.startsWith('image/') || file.type.startsWith('video/') || videoExtension(file))
    if (!files.length && data.types.length > 0 && ![...data.types].some((type) => type.startsWith('image/'))) return
    event.preventDefault()
    if (this.disabled) return
    if (files.length) {
      void this.queue(async () => {
        for (const file of files) {
          if (this.disposed) return
          if (file.type.startsWith('image/')) this.add(await window.spark.images.add(new Uint8Array(await file.arrayBuffer())))
          else this.add(await importVideo(file))
        }
      })
    } else void this.pasteClipboard()
  }

  private render() {
    this.onChange()
    this.element.hidden = this.attachments.length === 0
    this.element.replaceChildren()
    this.attachments.forEach((attachment, index) => {
      const item = document.createElement('div')
      item.className = 'input-image'
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'input-image-open'
      const label = 'file' in attachment ? `视频 ${attachment.file.name}` : `截图 ${index + 1}`
      if ('file' in attachment) {
        item.classList.add('input-video')
        const name = document.createElement('span')
        name.textContent = attachment.file.name
        open.append(createElement(FileVideo), name)
        open.title = `预览${label}（发送本地路径）`
        open.setAttribute('aria-label', open.title)
      } else {
        open.title = `查看${label} (${attachment.width} × ${attachment.height})`
        const thumbnail = document.createElement('img')
        thumbnail.src = attachment.preview
        thumbnail.alt = label
        open.append(thumbnail)
      }
      open.addEventListener('click', () => { void this.showPreview(attachment) })
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'input-image-remove'
      remove.append(createElement(X))
      remove.title = `移除${label}`
      remove.setAttribute('aria-label', remove.title)
      remove.disabled = this.disabled
      remove.addEventListener('click', () => {
        this.closePreview()
        this.attachments = this.attachments.filter((entry) => entry !== attachment)
        release(attachment)
        this.render()
      })
      item.append(open, remove)
      this.element.append(item)
    })
  }

  private async showPreview(attachment: Attachment) {
    if (this.disposed || !this.visible) return
    this.closePreview()
    const request = ++this.previewRequest
    try {
      const dialog = document.createElement('dialog')
      dialog.className = 'image-preview'
      if ('file' in attachment) {
        dialog.setAttribute('aria-label', `视频预览 ${attachment.file.name}`)
        const video = document.createElement('video')
        const url = URL.createObjectURL(attachment.file)
        video.controls = true
        video.src = url
        video.addEventListener('error', () => {
          video.replaceWith('无法预览此视频，仍可发送文件路径。')
        })
        dialog.addEventListener('close', () => {
          video.pause()
          URL.revokeObjectURL(url)
        })
        dialog.append(video)
      } else {
        const source = await window.spark.images.preview(attachment.id)
        if (this.disposed || !this.visible || request !== this.previewRequest || !this.attachments.includes(attachment)) return
        dialog.setAttribute('aria-label', '截图预览')
        const img = document.createElement('img')
        img.src = source
        img.alt = '截图原图'
        dialog.append(img)
      }
      const close = document.createElement('button')
      close.append(createElement(X))
      close.title = '关闭预览'
      close.setAttribute('aria-label', close.title)
      close.addEventListener('click', () => dialog.close())
      dialog.prepend(close)
      dialog.addEventListener('close', () => { dialog.remove(); if (this.preview === dialog) this.preview = null })
      document.body.append(dialog)
      this.preview = dialog
      prepareLayoutChange()
      dialog.showModal()
    } catch (error) { if (!this.disposed && this.visible && request === this.previewRequest) this.onError(error instanceof Error ? error.message : String(error)) }
  }

  private closePreview() {
    if (this.preview) prepareLayoutChange()
    this.previewRequest++
    this.preview?.close()
    this.preview = null
  }

  setVisible(visible: boolean) { this.visible = visible; if (!visible) this.closePreview() }

  setDisabled(disabled: boolean) {
    this.disabled = disabled
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('.input-image-remove')) button.disabled = disabled
  }

  clear() { this.closePreview(); this.attachments = []; this.render() }

  dispose() {
    this.disposed = true
    this.closePreview()
    this.attachments.forEach(release)
    this.attachments = []
    this.element.remove()
  }
}
