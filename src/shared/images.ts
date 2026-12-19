export interface CachedAttachment {
  id: string
  path: string
}

export interface ImageAttachment extends CachedAttachment {
  preview: string
  width: number
  height: number
}

export interface VideoAttachment {
  // Local files are borrowed. Only clipboard-only videos own a cache entry.
  id: string | null
  path: string
  file: File
}

export const MAX_CLIPBOARD_VIDEO_BYTES = 32 * 1024 * 1024
export const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'wmv', 'flv', 'mpeg', 'mpg', 'ogv', '3gp', 'ts', 'mts', 'm2ts'])

export interface InputDraft {
  text: string
  attachments: readonly (ImageAttachment | VideoAttachment)[]
}
