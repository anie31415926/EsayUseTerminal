import { BUILTIN_PACKS } from './builtin'
import type { InjectionPack } from './types'
import { validInstanceConfig, validPack, type InstanceConfig } from '../shared/instances'

export const LIBRARY_KEY = 'spark.manager'
export const MAX_LIBRARY_LENGTH = 2_000_000
export interface LaunchTemplate { name: string; rows: InstanceConfig[] }
export interface SavedDirectory { id: string; name: string; path: string }
export interface LaunchDefaults { count: number; namePrefix: string; cwd: string; group: string; packId: string }
export interface PackLibrary { packs: InjectionPack[]; templates: LaunchTemplate[]; directories: SavedDirectory[]; defaults: LaunchDefaults }

export function defaultLaunchSettings(): LaunchDefaults {
  return { count: 3, namePrefix: '终端', cwd: '', group: '', packId: '' }
}

export function validLaunchDefaults(value: unknown): value is LaunchDefaults {
  if (!value || typeof value !== 'object') return false
  const row = value as LaunchDefaults
  return Number.isInteger(row.count) && row.count >= 1 && row.count <= 12
    && typeof row.namePrefix === 'string' && !!row.namePrefix.trim() && row.namePrefix.length <= 65
    && validInstanceConfig({ name: row.namePrefix, cwd: row.cwd, group: row.group, packId: row.packId }) && typeof row.packId === 'string'
}

export function expandLaunchDefaults(settings: LaunchDefaults): InstanceConfig[] {
  if (!validLaunchDefaults(settings)) throw new Error('默认配置无效，每批可打开 1 至 12 个实例')
  return Array.from({ length: settings.count }, (_, i) => ({ name: `${settings.namePrefix} ${i + 1}`, cwd: settings.cwd, group: settings.group, packId: settings.packId }))
}

export function directoryKey(path: string): string {
  const value = path.trim().replace(/\//g, '\\').toLowerCase()
  return /^[a-z]:\\+$/.test(value) ? value.slice(0, 2) + '\\' : value.replace(/\\+$/, '')
}

export function validSavedDirectory(value: unknown): value is SavedDirectory {
  if (!value || typeof value !== 'object') return false
  const row = value as SavedDirectory
  return typeof row.id === 'string' && !!row.id.trim() && row.id.length <= 100
    && typeof row.name === 'string' && !!row.name.trim() && row.name.length <= 80
    && typeof row.path === 'string' && !!row.path.trim() && row.path.length <= 4096
    // eslint-disable-next-line no-control-regex -- Paths and labels must not contain terminal controls or line breaks.
    && !/[\x00-\x1f\x7f]/.test(row.name + row.path)
}

/** The manager, terminals and launch validation read the same atomic preference. */
export function parseLibrary(value: string | null): PackLibrary {
  try {
    const raw = JSON.parse(value || '{}')
    const ids = new Set(BUILTIN_PACKS.map((pack) => pack.id))
    const packs: InjectionPack[] = []
    if (Array.isArray(raw?.packs)) for (const pack of raw.packs) {
      if (packs.length >= 30) break
      if (!validPack(pack) || !pack.id.trim() || !pack.name.trim() || ids.has(pack.id)) continue
      ids.add(pack.id); packs.push(pack)
    }
    const templates = Array.isArray(raw?.templates) ? raw.templates.filter((t: LaunchTemplate) => t && typeof t.name === 'string' && t.name.length <= 80 && Array.isArray(t.rows) && t.rows.length > 0 && t.rows.length <= 12 && t.rows.every(validInstanceConfig)).slice(0, 20) : []
    const directories: SavedDirectory[] = []
    const directoryIds = new Set<string>(); const paths = new Set<string>()
    if (Array.isArray(raw?.directories)) for (const item of raw.directories) {
      if (directories.length >= 50) break
      if (!validSavedDirectory(item) || directoryIds.has(item.id) || paths.has(directoryKey(item.path))) continue
      directoryIds.add(item.id); paths.add(directoryKey(item.path)); directories.push(item)
    }
    const defaults = validLaunchDefaults(raw?.defaults) ? raw.defaults : defaultLaunchSettings()
    return { packs, templates, directories, defaults }
  } catch { return { packs: [], templates: [], directories: [], defaults: defaultLaunchSettings() } }
}

export function libraryPacks(value: string | null): InjectionPack[] {
  return [...BUILTIN_PACKS, ...parseLibrary(value).packs]
}
