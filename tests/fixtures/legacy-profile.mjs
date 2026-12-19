import { app, BrowserWindow, session } from 'electron'
import path from 'node:path'
import process from 'node:process'
import console from 'node:console'

app.setPath('userData', process.env.SPARK_USER_DATA)
app.whenReady().then(async () => {
  session.defaultSession.protocol.handle('file', () => new globalThis.Response('<!doctype html><title>Legacy profile</title>', { headers: { 'Content-Type': 'text/html' } }))
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  await win.loadFile(path.resolve('out/renderer/index.html'))
  await win.webContents.executeJavaScript(`localStorage.setItem('spark.fontSize', '19'); localStorage.setItem('spark.zoom', '1.1'); localStorage.setItem('spark.theme', 'midnight'); true`)
  session.defaultSession.flushStorageData()
  app.quit()
}).catch((error) => { console.error(error); app.exit(1) })
