import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { createWindow } from './window'
import { registerIpc } from './ipc'
import { disposeAllTerminals } from './terminal/pty'
import { disposeMcpPool } from './mcp'
import { stopAllBackgroundProcesses } from './tools'
import { isRestricted } from './security/restricted'
import { getSettings } from './settings'
import { coerceNativeConnectors } from './connectors/config'
import { startNativeConnectorAutoConnect } from './connectors/runtime'
import { initializeAccounts } from './auth/accounts'
import { adoptLegacyGuestData } from './auth/migration'
import { getDriveSync, initDriveSync } from './sync/syncService'

// Single-instance lock: a second launch exits immediately; the first instance focuses its window.
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let cleanupIpc: (() => void) | null = null

async function boot(): Promise<void> {
  if (isRestricted()) {
    console.log('[restricted] launching in restricted mode: shell tools, NETTY.md, plugins, skills and MCP servers disabled; permission mode forced to ask.')
  }
  // Multi-account workspace: load the account registry, adopt legacy files into the
  // guest profile and start the Drive sync engine (reconciles on startup when signed in).
  initializeAccounts()
  adoptLegacyGuestData(app.getPath('userData'))
  initDriveSync()
  mainWindow = createWindow()
  cleanupIpc = registerIpc(mainWindow)
  mainWindow.on('focus', () => {
    try {
      getDriveSync().handleWindowFocus()
    } catch {
      // refocus sync is best-effort
    }
  })
  // Auto-connect enabled native MCP connectors (Roblox Studio + Blender) once at startup so their
  // pooled servers and discovered tools live in main memory; skipped under --restricted.
  if (!isRestricted()) {
    void getSettings()
      .then((settings) => startNativeConnectorAutoConnect(coerceNativeConnectors(settings.nativeConnectors)))
      .catch(() => undefined)
  }
  if (process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    await mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

if (hasSingleInstanceLock) {
  app.whenReady().then(boot)
}
app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})
app.on('window-all-closed', () => {
  cleanupIpc?.()
  disposeAllTerminals()
  disposeMcpPool()
  stopAllBackgroundProcesses()
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => {
  disposeAllTerminals()
  disposeMcpPool()
  stopAllBackgroundProcesses()
})
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void boot()
})
