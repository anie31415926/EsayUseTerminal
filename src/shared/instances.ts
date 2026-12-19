import type { InjectionPack } from '../presets/types'

export interface InstanceConfig {
  name: string
  group: string
  cwd: string
  packId?: string
}

export interface InstanceSession {
  id: string
  title: string
  shell: string
  exited: boolean
  preview?: string
  cwd?: string
}

export interface InstanceInitialization {
  state: 'running' | 'success' | 'failed' | 'cancelled'
  packName: string
  message: string
}

export interface InstanceSnapshot extends InstanceConfig {
  windowBounds?: { x: number; y: number; width: number; height: number }
  minimized?: boolean
  dock?: { attached: boolean; visible: boolean; minimized: boolean; left: number; top: number; right: number; bottom: number }
  id: string
  pid: number
  identityColor?: string
  startedAt: number
  activeSessionId: string
  sessions: InstanceSession[]
  preview: string
  busy: boolean
  progress: string
  initialization?: InstanceInitialization
}

export const workspaceSkins = { aurora: '极光', cyberpunk: '霓虹港', overclock: '超频', tide: '潮汐回响', classic: '经典' } as const
export type WorkspaceSkin = keyof typeof workspaceSkins
export function isWorkspaceSkin(value: unknown): value is WorkspaceSkin {
  return typeof value === 'string' && Object.hasOwn(workspaceSkins, value)
}
export type WorkspaceAction = 'manage' | 'zoom'
export type InstanceCommand =
  | { type: 'workspace-action'; action: WorkspaceAction; id: string }
  | { type: 'workspace'; action: 'release' | 'close'; owner: number }
  | { type: 'dock'; owner: number; host: number; bounds: InstanceSnapshot['windowBounds'] | null; skin?: WorkspaceSkin; zoomed?: boolean; motion?: boolean }
  | { type: 'tile'; index: number }
  | { type: 'send'; sessionId: string; text: string; submit: boolean }
  | { type: 'pack'; sessionId: string; pack: InjectionPack }
  | { type: 'focus'; sessionId?: string; identify?: boolean }
  | { type: 'rename'; name: string; group: string }
  | { type: 'cancel' }
  | { type: 'close' }

export interface InstanceResult { ok: boolean; message: string; uncertain?: boolean }
export interface InstanceLaunchResult extends InstanceResult { id: string; name: string }
export interface InstanceBoot { manager: boolean; config: InstanceConfig; id: string; pid: number; identityColor?: string }
export type InstanceReport = Pick<InstanceSnapshot, 'activeSessionId' | 'sessions' | 'preview' | 'cwd' | 'busy' | 'progress' | 'initialization'>

const INSTANCE_COLORS = ['#79c7e3', '#f4b860', '#c7a0ef', '#83d3a3', '#f18e9d', '#e6d783', '#9bbae9', '#e8a879', '#71c9be', '#d6a5d3', '#aacc7d', '#e58c7b']

export function nextInstanceColor(inUse: string[]): string {
  return INSTANCE_COLORS.find((color) => !inUse.includes(color)) ?? INSTANCE_COLORS[inUse.length % INSTANCE_COLORS.length]
}

/** Same process-local identity in the manager, caption and window outline. */
export function instanceColor(id: string, assigned?: string): string {
  if (assigned && INSTANCE_COLORS.includes(assigned)) return assigned
  // Older live windows do not publish a color yet.
  let hash = 0
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return `hsl(${hash % 360} 65% 65%)`
}

export const instanceLabel = (pid: number): string => `窗口 #${pid}`

export const MAX_TEXT_LENGTH = 200000
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const string = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max

export function validInstanceConfig(value: unknown): value is InstanceConfig {
  return record(value) && string(value.name, 80) && string(value.group, 60) && string(value.cwd, 4096)
    && (value.packId === undefined || string(value.packId, 100))
}

export function validPack(value: unknown): value is InjectionPack {
  if (!record(value) || !string(value.id, 100) || !string(value.name, 100)) return false
  for (const key of ['description', 'cwd', 'shell', 'launchCommand', 'inputReadyPattern']) {
    if (value[key] !== undefined && !string(value[key], 4096)) return false
  }
  if (value.injectText !== undefined && !validText(value.injectText)) return false
  // eslint-disable-next-line no-control-regex -- Reject terminal escape sequences in executable commands.
  if (value.launchCommand && /[\r\n\x00-\x1f]/.test(value.launchCommand as string)) return false
  if (value.inputReadyPattern) { try { new RegExp(value.inputReadyPattern as string) } catch { return false } }
  if (value.readyTimeoutMs !== undefined && (typeof value.readyTimeoutMs !== 'number' || !Number.isFinite(value.readyTimeoutMs) || value.readyTimeoutMs < 100 || value.readyTimeoutMs > 120000)) return false
  return (value.autoSubmit === undefined || typeof value.autoSubmit === 'boolean')
    && (value.inputEditor === undefined || typeof value.inputEditor === 'boolean')
    && (value.inputTransport === undefined || ['paste', 'codex-editor'].includes(value.inputTransport as string))
}

export function validText(value: unknown): value is string {
  // eslint-disable-next-line no-control-regex -- Text may contain newlines and tabs, never terminal controls.
  return string(value, MAX_TEXT_LENGTH) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
}

export function validInstanceCommand(value: unknown): value is InstanceCommand {
  if (!record(value)) return false
  switch (value.type) {
    case 'workspace-action': return (value.action === 'manage' || value.action === 'zoom') && string(value.id, 64)
    case 'workspace': return typeof value.owner === 'number' && Number.isSafeInteger(value.owner) && value.owner > 0
      && (value.action === 'release' || value.action === 'close')
    case 'dock': {
      const b = value.bounds
      return [value.owner, value.host].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0)
        && (value.skin === undefined || isWorkspaceSkin(value.skin))
        && (value.zoomed === undefined || typeof value.zoomed === 'boolean')
        && (value.motion === undefined || typeof value.motion === 'boolean')
        && (b === null || (record(b) && [b.x, b.y, b.width, b.height].every(n =>
          typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 65535) && !!b.width && !!b.height))
    }
    case 'tile': return typeof value.index === 'number' && Number.isSafeInteger(value.index) && value.index >= 0
      && value.workspace !== true
    case 'send': return string(value.sessionId, 100) && !!value.sessionId && validText(value.text) && !!value.text.trim() && typeof value.submit === 'boolean'
    case 'pack': return string(value.sessionId, 100) && !!value.sessionId && validPack(value.pack)
    case 'rename': return string(value.name, 80) && !!value.name.trim() && string(value.group, 60)
    case 'focus': return (value.sessionId === undefined || string(value.sessionId, 100)) && (value.identify === undefined || typeof value.identify === 'boolean')
    case 'cancel': case 'close': return true
    default: return false
  }
}

export function validInstanceReport(value: unknown): value is InstanceReport {
  return record(value) && string(value.activeSessionId, 100) && string(value.cwd, 4096)
    && string(value.preview, 6000) && string(value.progress, 300) && typeof value.busy === 'boolean'
    && (value.initialization === undefined || (record(value.initialization) && ['running', 'success', 'failed', 'cancelled'].includes(value.initialization.state as string) && string(value.initialization.packName, 100) && string(value.initialization.message, 2000)))
    && Array.isArray(value.sessions) && value.sessions.length <= 200
    && value.sessions.every((s) => record(s) && string(s.id, 100) && string(s.title, 200) && string(s.shell, 4096) && typeof s.exited === 'boolean'
      && (s.preview === undefined || string(s.preview, 2000)) && (s.cwd === undefined || string(s.cwd, 4096)))
}
