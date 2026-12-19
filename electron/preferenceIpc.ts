import { app, BrowserWindow, ipcMain, session } from 'electron'
import { existsSync, watch } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Preferences, preferenceKeys } from './Preferences'
import { reportLifecycle } from './lifecycleLog'

export async function registerPreferenceIpc() {
  const store = new Preferences(app.getPath('userData'))
  try {
    await store.importLegacy(async () => {
      const legacyPath = app.getPath('userData')
      if (!existsSync(join(legacyPath, 'Local Storage', 'leveldb'))) return {}
      reportLifecycle('preference-import-started')
      const legacy = session.fromPath(legacyPath, { cache: false })
      const url = process.env.ELECTRON_RENDERER_URL || pathToFileURL(join(__dirname, '../renderer/index.html')).href
      const scheme = new URL(url).protocol.slice(0, -1)
      // Read the old origin without executing the old application or starting a shell.
      legacy.protocol.handle(scheme, () => new Response('<!doctype html><title>Preferences</title>', { headers: { 'Content-Type': 'text/html' } }))
      const reader = new BrowserWindow({ show: false, webPreferences: { session: legacy, sandbox: true, contextIsolation: true, nodeIntegration: false } })
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          (async () => {
            await reader.loadURL(url)
            return await reader.webContents.executeJavaScript(`Object.fromEntries(${JSON.stringify(preferenceKeys)}.map(key => [key, localStorage.getItem(key)]))`) as Record<string, string | null>
          })(),
          new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Legacy preference reader timed out')), 5000) })
        ])
      } finally {
        clearTimeout(timeout)
        if (!reader.isDestroyed()) reader.destroy()
        legacy.protocol.unhandle(scheme)
      }
    })
  } catch (error) { reportLifecycle('preference-import-failed', String(error)) }
  ipcMain.on('preferences:get', (event, key: string) => {
    try { event.returnValue = { value: store.getItem(key) } }
    catch { event.returnValue = { error: 'Unable to read preference' } }
  })
  ipcMain.on('preferences:set', (event, key: string, value: string | null) => {
    try { store.setItem(key, value); event.returnValue = {} }
    catch { event.returnValue = { error: 'Unable to save preference' } }
  })
  const watcher = watch(store.directory, (_event, filename) => {
    const key = preferenceKeys.find((key) => filename === `${key}.json`)
    if (key) for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('preferences:changed', key)
    }
  })
  watcher.on('error', (error) => reportLifecycle('preference-watch-failed', String(error)))
  app.once('will-quit', () => watcher.close())
  reportLifecycle('preferences-ready')
  return store
}
