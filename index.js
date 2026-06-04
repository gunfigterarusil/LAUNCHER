const remoteMain = require('@electron/remote/main')
remoteMain.initialize()

// Requirements
const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron')
const autoUpdater                       = require('electron-updater').autoUpdater
const crypto                            = require('crypto')   // used by startYggdrasilServer for RSA keypair
const ejse                              = require('ejs-electron')
const fs                                = require('fs')
const http                              = require('http')     // used by startYggdrasilServer
const https                             = require('https')    // used by startYggdrasilServer
const isDev                             = require('./app/assets/js/isdev')
const path                              = require('path')
const semver                            = require('semver')
const { pathToFileURL }                 = require('url')
const { AZURE_CLIENT_ID, MSFT_OPCODE, MSFT_REPLY_TYPE, MSFT_ERROR, SHELL_OPCODE, NEWS_OPCODE } = require('./app/assets/js/ipcconstants')
const LangLoader                        = require('./app/assets/js/langloader')

// Setup Lang
LangLoader.setupLanguage()

// Setup auto updater.
/**
 * Initialize the auto-updater.
 * @param {Electron.IpcMainEvent} event
 * @param {boolean | { allowPrerelease: boolean, feed: object }} data
 *   Legacy: boolean (allowPrerelease only)
 *   New:    object with .allowPrerelease and .feed (electron-updater FeedURL config)
 */

// Stores the base URL used for updates (set when setFeedURL is called).
// Kept around so the renderer's "force update" UI can read latest.yml directly
// (purely informational: show server version + size estimate).
let _currentUpdateBaseUrl = 'http://149.202.83.15:8089/updates/'

// ── forceUpdate IPC handler ───────────────────────────────────────────────────
// Drives electron-updater (industry-standard differential updater used by
// VS Code, Discord, GDLauncher, etc). Replaces the previous custom ASAR-swap
// + PowerShell implementation, which kept introducing bugs:
//   - EPERM on copyFileSync into Program Files (no admin rights)
//   - $pid is a read-only PS automatic variable → script died silently
//   - fs.ensureDirSync does not exist on Node's built-in fs
//   - UTF-8 BOM corruption on Cyrillic paths
//   - race between exit/close events
// electron-updater handles all of this via a signed NSIS service: differential
// blockmap download (~5-15 MB), atomic file swap, rollback on failure, elevation
// prompt only when needed. We just listen for its events and forward to the UI.

let _updateInProgress = false

ipcMain.on('forceUpdate', async (event) => {
    if (_updateInProgress) {
        // If startup-check already downloaded an update, jump straight to install.
        if (_lastUpdateResult && _lastUpdateResult.arg === 'update-downloaded') {
            autoUpdater.quitAndInstall(false, true)
        }
        return
    }
    _updateInProgress = true

    // Defensive: ensure we don't get auto-download (would parallel-race our flow)
    autoUpdater.autoDownload         = false
    autoUpdater.autoInstallOnAppQuit = false

    const send = (type, data) => {
        try { event.sender.send('forceUpdateProgress', type, data) } catch(_) {}
    }

    // One-time listeners scoped to this force-update flow. We bind directly to
    // autoUpdater (which extends EventEmitter) so we can clean them up afterwards
    // without disturbing the startup auto-check listeners installed elsewhere.
    const onAvailable = (info) => {
        send('version', info.version)
        send('updateType', 'installer')
        send('status', `Завантаження ${info.version}...`)
        autoUpdater.downloadUpdate().catch(err => {
            send('error', err && err.message ? err.message : String(err))
            cleanup()
        })
    }
    const onProgress = (p) => {
        const total      = p.total       || 0
        const transferred = p.transferred || 0
        send('progress', {
            pct:     Math.round(p.percent || 0),
            mb:      (transferred / 1024 / 1024).toFixed(1),
            mbTotal: total > 0 ? (total / 1024 / 1024).toFixed(1) : '?'
        })
    }
    const onDownloaded = (info) => {
        send('done', info.version)
        // quitAndInstall: isSilent=false (show installer UI), isForceRunAfter=true
        // (relaunch after install). The NSIS service handles file swap + elevation.
        setTimeout(() => {
            try { autoUpdater.quitAndInstall(false, true) }
            catch(e) { send('error', e.message); cleanup() }
        }, 500)
    }
    const onError = (err) => {
        send('error', err && err.message ? err.message : String(err))
        cleanup()
    }
    const onNotAvailable = () => {
        send('error', 'На сервері немає новішої версії')
        cleanup()
    }
    const cleanup = () => {
        _updateInProgress = false
        autoUpdater.removeListener('update-available',     onAvailable)
        autoUpdater.removeListener('download-progress',    onProgress)
        autoUpdater.removeListener('update-downloaded',    onDownloaded)
        autoUpdater.removeListener('error',                onError)
        autoUpdater.removeListener('update-not-available', onNotAvailable)
    }

    autoUpdater.on('update-available',     onAvailable)
    autoUpdater.on('download-progress',    onProgress)
    autoUpdater.on('update-downloaded',    onDownloaded)
    autoUpdater.on('error',                onError)
    autoUpdater.on('update-not-available', onNotAvailable)

    send('status', 'Перевірка оновлення на сервері...')

    try {
        // checkForUpdates is idempotent — if the startup check already ran, this
        // returns the cached UpdateCheckResult immediately. The events above will
        // re-fire for our listeners as appropriate.
        const result = await autoUpdater.checkForUpdates()

        // Edge case: events may not re-fire if the result is fully cached. Drive
        // the flow manually based on the resolved promise.
        if (!result || !result.updateInfo) {
            // Nothing to do — onError will have fired via the 'error' event
            return
        }
        const latest = result.updateInfo.version
        if (semver.lte(latest, app.getVersion())) {
            onNotAvailable()
            return
        }
        // If startup-check already downloaded, jump to install directly.
        if (_lastUpdateResult && _lastUpdateResult.arg === 'update-downloaded') {
            onDownloaded(_lastUpdateResult.info || { version: latest })
        }
    } catch(e) {
        onError(e)
    }
})

// ─────────────────────────────────────────────────────────────────────────────

// Last known update check result — cached so renderer gets it immediately on connect.
let _lastUpdateResult = null   // { arg, info } or null

function _broadcastUpdate(arg, info) {
    _lastUpdateResult = { arg, info }
    if(_activeUpdateSender) {
        try { _activeUpdateSender.send('autoUpdateNotification', arg, info) } catch(_) {}
    }
}
let _activeUpdateSender = null

function initAutoUpdater(event, data) {
    _activeUpdateSender = event.sender

    // Support both legacy boolean and new object form
    const allowPre   = typeof data === 'object' ? data.allowPrerelease : !!data
    const feedConfig = typeof data === 'object' ? data.feed : null

    if(allowPre) autoUpdater.allowPrerelease = true

    // Не завантажувати автоматично — чекаємо на явний дозвіл
    autoUpdater.autoDownload = false

    // Apply developer-configured feed source (overrides app-update.yml from build)
    if(feedConfig && feedConfig.provider) {
        try {
            autoUpdater.setFeedURL(feedConfig)
            // Keep a copy of the base URL so forceUpdate can use it
            if(feedConfig.provider === 'generic' && feedConfig.url) {
                _currentUpdateBaseUrl = feedConfig.url
            }
            console.log(`[AutoUpdater] Feed source set: provider="${feedConfig.provider}"`,
                feedConfig.provider === 'generic'
                    ? `url="${feedConfig.url}"`
                    : `owner="${feedConfig.owner}" repo="${feedConfig.repo}"`)
        } catch(e) {
            console.error('[AutoUpdater] Failed to apply feed config:', e.message)
        }
    }

    if(isDev){
        autoUpdater.autoInstallOnAppQuit = false
        if(!feedConfig) {
            autoUpdater.updateConfigPath = path.join(__dirname, 'dev-app-update.yml')
        }
    }

    // Remove previous listeners to avoid duplicates on re-init
    autoUpdater.removeAllListeners()

    autoUpdater.on('update-available',     (info) => _broadcastUpdate('update-available',     info))
    autoUpdater.on('download-progress',    (info) => _broadcastUpdate('download-progress',    info))
    autoUpdater.on('update-downloaded',    (info) => _broadcastUpdate('update-downloaded',    info))
    autoUpdater.on('update-not-available', (info) => _broadcastUpdate('update-not-available', info))
    autoUpdater.on('checking-for-update',  ()     => _broadcastUpdate('checking-for-update',  null))
    autoUpdater.on('error',                (err)  => _broadcastUpdate('realerror',            err))
    autoUpdater.on('before-quit-for-update', () => {
        app.removeAllListeners('window-all-closed')
    })

    // If we already have a cached result from the startup check, replay it.
    if(_lastUpdateResult) {
        event.sender.send('autoUpdateNotification', _lastUpdateResult.arg, _lastUpdateResult.info)
    }
}

// Startup auto-check: runs 8 s after the app is ready, before the user opens settings.
// Uses the URL baked into app-update.yml by electron-builder (no renderer needed).
app.once('ready', () => {
    if(isDev) return
    autoUpdater.autoDownload = false
    setTimeout(() => {
        autoUpdater.checkForUpdates().catch(err => {
            console.error('[AutoUpdater] Startup check failed:', err.message || err)
            _lastUpdateResult = { arg: 'realerror', info: err }
        })
    }, 8000)
})

// Open channel to listen for update actions.
ipcMain.on('autoUpdateAction', (event, arg, data) => {
    switch(arg){
        case 'initAutoUpdater':
            console.log('Initializing auto updater.')
            initAutoUpdater(event, data)
            event.sender.send('autoUpdateNotification', 'ready')
            break
        case 'checkForUpdate':
            autoUpdater.checkForUpdates()
                .catch(err => {
                    event.sender.send('autoUpdateNotification', 'realerror', err)
                })
            break
        case 'allowPrereleaseChange':
            if(!data){
                const preRelComp = semver.prerelease(app.getVersion())
                if(preRelComp != null && preRelComp.length > 0){
                    autoUpdater.allowPrerelease = true
                } else {
                    autoUpdater.allowPrerelease = data
                }
            } else {
                autoUpdater.allowPrerelease = data
            }
            break
        case 'installUpdateNow':
            // isSilent=false shows the installer UI; isForceRunAfter=true re-launches after install
            autoUpdater.quitAndInstall(false, true)
            break
        case 'setUpdateFeed':
            // Hot-apply a new feed config without restarting the app.
            // data = { provider, url?, owner?, repo?, host?, token? }
            if(data && data.provider) {
                try {
                    autoUpdater.setFeedURL(data)
                    console.log(`[AutoUpdater] Feed switched to provider="${data.provider}"`)
                    event.sender.send('autoUpdateNotification', 'feed-updated')
                } catch(e) {
                    console.error('[AutoUpdater] setUpdateFeed error:', e.message)
                    event.sender.send('autoUpdateNotification', 'realerror', e)
                }
            }
            break
        default:
            console.log('Unknown argument', arg)
            break
    }
})
// Redirect distribution index event from preloader to renderer.
ipcMain.on('distributionIndexDone', (event, res) => {
    event.sender.send('distributionIndexDone', res)
})

// Allowed hostnames for the FETCH_NEWS IPC handler (prevents SSRF)
const NEWS_ALLOWED_HOSTS = new Set([
    't.me',
    'cdn1.telegram-cdn.org',
    'cdn2.telegram-cdn.org',
    'cdn3.telegram-cdn.org',
    'cdn4.telegram-cdn.org',
    'cdn5.telegram-cdn.org',
])

// Handle news fetch requests from renderer
ipcMain.handle(NEWS_OPCODE.FETCH_NEWS, async (event, url, responseType = 'text') => {
  // Allowlist check — block arbitrary SSRF attempts
  try {
    const { hostname } = new URL(url)
    if (!NEWS_ALLOWED_HOSTS.has(hostname)) {
      return { success: false, error: `Host not allowed: ${hostname}` }
    }
  } catch {
    return { success: false, error: 'Invalid URL' }
  }
  const client = url.startsWith('https') ? https : http
  return new Promise((resolve) => {
    try {
      const req = client.get(url, {
        headers: {
          'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) GummerCraft-Launcher/${app.getVersion()}`,
          'Accept': responseType === 'binary' ? 'image/*' : 'text/html',
          'Accept-Language': 'uk,en;q=0.9'
        },
        timeout: 15000
      }, res => {
        if(responseType === 'binary') {
          const chunks = []
          res.on('data', chunk => chunks.push(chunk))
          res.on('end', () => {
            const buf = Buffer.concat(chunks)
            resolve({ success: true, data: buf.toString('base64'), contentType: res.headers['content-type'] || 'image/jpeg' })
          })
          res.on('error', (err) => resolve({ success: false, error: err.message }))
        } else {
          let data = ''
          res.on('data', chunk => { data += chunk })
          res.on('end', () => resolve({ success: true, data }))
          res.on('error', (err) => resolve({ success: false, error: err.message }))
        }
      })
      req.on('error', (err) => resolve({ success: false, error: err.message }))
      req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'timeout' }) })
    } catch(err) {
      resolve({ success: false, error: err.message })
    }
  })
})

// Handle trash item — only allow paths inside launcher-managed directories.
ipcMain.handle(SHELL_OPCODE.TRASH_ITEM, async (event, ...args) => {
    const targetPath = args[0]
    if (typeof targetPath !== 'string') {
        return { result: false, error: 'Invalid path argument' }
    }
    // Resolve to absolute and verify it's inside one of our managed directories
    const resolved = path.resolve(targetPath)
    const { app: electronApp } = require('electron')
    const dataDir = path.resolve(electronApp.getPath('userData'))
    if (!resolved.startsWith(dataDir)) {
        console.warn(`[TRASH_ITEM] Blocked attempt to trash path outside userData: ${resolved}`)
        return { result: false, error: 'Path outside allowed directory' }
    }
    try {
        await shell.trashItem(resolved)
        return { result: true }
    } catch(error) {
        return { result: false, error: error }
    }
})

// Disable hardware acceleration.
// https://electronjs.org/docs/tutorial/offscreen-rendering
app.disableHardwareAcceleration()


const REDIRECT_URI_PREFIX = 'https://login.microsoftonline.com/common/oauth2/nativeclient?'

// Microsoft Auth Login
let msftAuthWindow
let msftAuthSuccess
let msftAuthViewSuccess
let msftAuthViewOnClose
ipcMain.on(MSFT_OPCODE.OPEN_LOGIN, (ipcEvent, ...arguments_) => {
    if (msftAuthWindow) {
        ipcEvent.reply(MSFT_OPCODE.REPLY_LOGIN, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.ALREADY_OPEN, msftAuthViewOnClose)
        return
    }
    msftAuthSuccess = false
    msftAuthViewSuccess = arguments_[0]
    msftAuthViewOnClose = arguments_[1]
    msftAuthWindow = new BrowserWindow({
        title: LangLoader.queryJS('index.microsoftLoginTitle'),
        backgroundColor: '#222222',
        width: 520,
        height: 600,
        frame: true,
        icon: getPlatformIcon('SealCircle')
    })

    msftAuthWindow.on('closed', () => {
        msftAuthWindow = undefined
    })

    msftAuthWindow.on('close', () => {
        if(!msftAuthSuccess) {
            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGIN, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.NOT_FINISHED, msftAuthViewOnClose)
        }
    })

    msftAuthWindow.webContents.on('did-navigate', (_, uri) => {
        if (uri.startsWith(REDIRECT_URI_PREFIX)) {
            let queries = uri.substring(REDIRECT_URI_PREFIX.length).split('#', 1).toString().split('&')
            let queryMap = {}

            queries.forEach(query => {
                const [name, value] = query.split('=')
                queryMap[name] = decodeURI(value)
            })

            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGIN, MSFT_REPLY_TYPE.SUCCESS, queryMap, msftAuthViewSuccess)

            msftAuthSuccess = true
            msftAuthWindow.close()
            msftAuthWindow = null
        }
    })

    msftAuthWindow.removeMenu()
    msftAuthWindow.loadURL(`https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?prompt=select_account&client_id=${AZURE_CLIENT_ID}&response_type=code&scope=XboxLive.signin%20offline_access&redirect_uri=https://login.microsoftonline.com/common/oauth2/nativeclient`)
})

// Microsoft Auth Logout
let msftLogoutWindow
let msftLogoutSuccess
let msftLogoutSuccessSent
ipcMain.on(MSFT_OPCODE.OPEN_LOGOUT, (ipcEvent, uuid, isLastAccount) => {
    if (msftLogoutWindow) {
        ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.ALREADY_OPEN)
        return
    }

    msftLogoutSuccess = false
    msftLogoutSuccessSent = false
    msftLogoutWindow = new BrowserWindow({
        title: LangLoader.queryJS('index.microsoftLogoutTitle'),
        backgroundColor: '#222222',
        width: 520,
        height: 600,
        frame: true,
        icon: getPlatformIcon('SealCircle')
    })

    msftLogoutWindow.on('closed', () => {
        msftLogoutWindow = undefined
    })

    msftLogoutWindow.on('close', () => {
        if(!msftLogoutSuccess) {
            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.NOT_FINISHED)
        } else if(!msftLogoutSuccessSent) {
            msftLogoutSuccessSent = true
            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.SUCCESS, uuid, isLastAccount)
        }
    })
    
    msftLogoutWindow.webContents.on('did-navigate', (_, uri) => {
        if(uri.startsWith('https://login.microsoftonline.com/common/oauth2/v2.0/logoutsession')) {
            msftLogoutSuccess = true
            setTimeout(() => {
                if(!msftLogoutSuccessSent) {
                    msftLogoutSuccessSent = true
                    ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.SUCCESS, uuid, isLastAccount)
                }

                if(msftLogoutWindow) {
                    msftLogoutWindow.close()
                    msftLogoutWindow = null
                }
            }, 5000)
        }
    })
    
    msftLogoutWindow.removeMenu()
    msftLogoutWindow.loadURL('https://login.microsoftonline.com/common/oauth2/v2.0/logout')
})

// Keep a global reference of the window object, if you don't, the window will
// be closed automatically when the JavaScript object is garbage collected.
let win

function createWindow() {

    win = new BrowserWindow({
        width: 980,
        height: 552,
        icon: getPlatformIcon('SealCircle'),
        frame: false,
        webPreferences: {
            preload: path.join(__dirname, 'app', 'assets', 'js', 'preloader.js'),
            nodeIntegration: true,    // Має бути true
            contextIsolation: false   // Має бути false для цього методу
        },
        backgroundColor: '#171614'
    })
    remoteMain.enable(win.webContents)

    const data = {
        bkid: Math.floor((Math.random() * fs.readdirSync(path.join(__dirname, 'app', 'assets', 'images', 'backgrounds')).length)),
        lang: (str, placeHolders) => LangLoader.queryEJS(str, placeHolders)
    }
    Object.entries(data).forEach(([key, val]) => ejse.data(key, val))

    win.loadURL(pathToFileURL(path.join(__dirname, 'app', 'app.ejs')).toString())

    /*win.once('ready-to-show', () => {
        win.show()
    })*/

    win.removeMenu()

    win.resizable = true

    // Block DevTools shortcuts in production builds
    if (!isDev) {
        win.webContents.on('before-input-event', (event, input) => {
            const devToolsKeys =
                input.key === 'F12' ||
                (input.control && input.shift && (input.key === 'I' || input.key === 'i')) ||
                (input.control && input.shift && (input.key === 'J' || input.key === 'j')) ||
                (input.control && (input.key === 'U' || input.key === 'u'))
            if (devToolsKeys) event.preventDefault()
        })
    }

    win.on('closed', () => {
        win = null
    })
}

function createMenu() {
    
    if(process.platform === 'darwin') {

        // Extend default included application menu to continue support for quit keyboard shortcut
        let applicationSubMenu = {
            label: 'Application',
            submenu: [{
                label: 'About Application',
                selector: 'orderFrontStandardAboutPanel:'
            }, {
                type: 'separator'
            }, {
                label: 'Quit',
                accelerator: 'Command+Q',
                click: () => {
                    app.quit()
                }
            }]
        }

        // New edit menu adds support for text-editing keyboard shortcuts
        let editSubMenu = {
            label: 'Edit',
            submenu: [{
                label: 'Undo',
                accelerator: 'CmdOrCtrl+Z',
                selector: 'undo:'
            }, {
                label: 'Redo',
                accelerator: 'Shift+CmdOrCtrl+Z',
                selector: 'redo:'
            }, {
                type: 'separator'
            }, {
                label: 'Cut',
                accelerator: 'CmdOrCtrl+X',
                selector: 'cut:'
            }, {
                label: 'Copy',
                accelerator: 'CmdOrCtrl+C',
                selector: 'copy:'
            }, {
                label: 'Paste',
                accelerator: 'CmdOrCtrl+V',
                selector: 'paste:'
            }, {
                label: 'Select All',
                accelerator: 'CmdOrCtrl+A',
                selector: 'selectAll:'
            }]
        }

        // Bundle submenus into a single template and build a menu object with it
        let menuTemplate = [applicationSubMenu, editSubMenu]
        let menuObject = Menu.buildFromTemplate(menuTemplate)

        // Assign it to the application
        Menu.setApplicationMenu(menuObject)

    }

}

function getPlatformIcon(filename){
    let ext
    switch(process.platform) {
        case 'win32':
            ext = 'ico'
            break
        case 'darwin':
        case 'linux':
        default:
            ext = 'png'
            break
    }

    return path.join(__dirname, 'app', 'assets', 'images', `${filename}.${ext}`)
}

// ─── Yggdrasil skin server ───────────────────────────────────────────────────
// A minimal local Yggdrasil-compatible HTTP server that lets authlib-injector
// supply a custom skin URL to the Minecraft client at launch time.
// Runs on a random loopback port; port is exposed to the renderer via IPC.
//
// How it works:
//   1. For the LOCAL player's UUID → returns their custom skin
//   2. For ALL other UUIDs        → proxies to Mojang sessionserver
//
// NOTE: configmanager.js cannot be required here (renderer-only module).
//       Skin URL and player UUID are pushed from renderer via IPC.

// http, https, crypto are already required at the top of this file
let _yggdrasilServer     = null
let _yggdrasilPort       = null
let _yggdrasilSkinUrl    = ''   // resolved direct PNG URL  OR  'LOCAL'
let _yggdrasilPlayerUuid = ''   // local player UUID without dashes (set at launch)

// Legacy: renderer may call the old single-arg handler — keep for compatibility.
ipcMain.handle('yggSetSkinUrl', (event, url) => { _yggdrasilSkinUrl = url || '' })

// New: renderer sends both URL and player UUID before each launch.
ipcMain.handle('yggSetSkinData', (event, { url, uuid } = {}) => {
    _yggdrasilSkinUrl    = url  ? String(url)  : ''
    _yggdrasilPlayerUuid = uuid ? String(uuid).replace(/-/g, '') : ''
})

ipcMain.handle('getYggdrasilPort', () => _yggdrasilPort)

/**
 * Read the user's configured data directory from config.json.
 * Used by the main process (which can't access ConfigManager directly).
 * Falls back to ~/GummerCraft if config doesn't exist yet.
 */
function _getDataDirectory() {
    const configPath = path.join(app.getPath('userData'), 'config.json')
    try {
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'))
        return cfg.settings?.launcher?.dataDirectory || path.join(require('os').homedir(), 'GummerCraft')
    } catch(_) {
        return path.join(require('os').homedir(), 'GummerCraft')
    }
}

function startYggdrasilServer() {
    // Launcher-specific files (key, skin) live in {dataDirectory}/launcher/
    // so the user finds everything in one place.
    const launcherStorageDir = path.join(_getDataDirectory(), 'launcher')
    fs.mkdirSync(launcherStorageDir, { recursive: true })
    const keyFile = path.join(launcherStorageDir, 'yggdrasil-key.json')

    // Migrate key from old location (Electron userData) if needed
    const oldKeyFile = path.join(app.getPath('userData'), 'yggdrasil-key.json')
    if (!fs.existsSync(keyFile) && fs.existsSync(oldKeyFile)) {
        try { fs.renameSync(oldKeyFile, keyFile) } catch(_) {}

    // Generate or load persistent RSA key pair used to sign texture properties.
    }

    let kp
    if (fs.existsSync(keyFile)) {
        try {
            const d = JSON.parse(fs.readFileSync(keyFile, 'utf8'))
            kp = { privateKey: crypto.createPrivateKey(d.priv), publicKeyPem: d.pub }
        } catch(_) { kp = null }
    }
    if (!kp) {
        const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 4096 })
        const priv = privateKey.export({ type: 'pkcs8', format: 'pem' })
        const pub  = publicKey.export({ type: 'spki',  format: 'pem' })
        try { fs.writeFileSync(keyFile, JSON.stringify({ priv, pub })) } catch(_) {}
        kp = { privateKey, publicKeyPem: pub }
    }

    // Helper: build a signed Yggdrasil profile response for the local player.
    function _buildProfileResponse(profileId, skinUrl, kp) {
        const texturesObj = {
            timestamp:   Date.now(),
            profileId,
            profileName: 'Player',
            textures:    { SKIN: { url: skinUrl } }
        }
        const texturesJson   = JSON.stringify(texturesObj)
        const texturesBase64 = Buffer.from(texturesJson).toString('base64')
        let signature = ''
        try {
            signature = crypto
                .sign('sha1', Buffer.from(texturesJson),
                      { key: kp.privateKey, padding: crypto.constants.RSA_PKCS1_PADDING })
                .toString('base64')
        } catch(_) {}
        return JSON.stringify({
            id:         profileId,
            name:       'Player',
            properties: [{ name: 'textures', value: texturesBase64, signature }]
        })
    }

    // Helper: proxy a Mojang sessionserver request (for other players).
    function _proxyToMojang(rawUuid, res) {
        const mojangUrl = `https://sessionserver.mojang.com/session/minecraft/profile/${rawUuid}?unsigned=false`
        let done = false
        const _fail = () => { if (!done) { done = true; res.statusCode = 204; res.end() } }
        const req2 = https.get(mojangUrl, { timeout: 8000 }, (mojangRes) => {
            done = true   // response started — don't intercept further
            res.statusCode = mojangRes.statusCode
            res.setHeader('Content-Type', mojangRes.headers['content-type'] || 'application/json')
            mojangRes.pipe(res)
        })
        req2.on('error',   _fail)
        req2.on('timeout', () => { req2.destroy(); _fail() })
    }

    _yggdrasilServer = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        const { pathname } = new URL(req.url, 'http://localhost')

        // ── Metadata — authlib-injector fetches this at game startup ──────────
        if (req.method === 'GET' && pathname === '/') {
            return res.end(JSON.stringify({
                meta: { serverName: 'GummerCraft', implementationVersion: '1.0' },
                skinDomains: ['*'],
                signaturePublickey: kp.publicKeyPem
            }))
        }

        // ── Serve local skin PNG (when skin was loaded from a file) ───────────
        if (req.method === 'GET' && pathname === '/skin') {
            // New location: {dataDirectory}/launcher/custom-skin.png
            // Fallback to old location (Electron userData) for migration compatibility
            const skinFile    = path.join(launcherStorageDir, 'custom-skin.png')
            const skinFileOld = path.join(app.getPath('userData'), 'custom-skin.png')
            const skinPath    = fs.existsSync(skinFile) ? skinFile
                              : fs.existsSync(skinFileOld) ? skinFileOld
                              : null
            if (skinPath) {
                res.setHeader('Content-Type', 'image/png')
                fs.createReadStream(skinPath).pipe(res)
            } else {
                res.statusCode = 404; res.end()
            }
            return
        }

        // ── Profile — game asks for a player's skin by UUID ───────────────────
        if (req.method === 'GET' && /^\/sessionserver\/session\/minecraft\/profile\//.test(pathname)) {
            const rawUuid   = pathname.split('/').pop().split('?')[0]
            // Reject malformed UUIDs — prevents path traversal / unexpected proxying
            if (!/^[0-9a-f-]{32,36}$/i.test(rawUuid)) {
                res.statusCode = 400; return res.end('{}')
            }
            const profileId = rawUuid.replace(/-/g, '')

            // Resolve effective skin URL ('LOCAL' → loopback /skin endpoint)
            let effectiveSkinUrl = _yggdrasilSkinUrl
            if (effectiveSkinUrl === 'LOCAL') {
                effectiveSkinUrl = `http://127.0.0.1:${_yggdrasilPort}/skin`
            }

            // Is this the local player asking for their own skin?
            const isLocalPlayer = effectiveSkinUrl &&
                (!_yggdrasilPlayerUuid || profileId === _yggdrasilPlayerUuid)

            if (isLocalPlayer) {
                return res.end(_buildProfileResponse(profileId, effectiveSkinUrl, kp))
            }

            // Unknown player → proxy to Mojang so other players' Mojang skins show correctly.
            return _proxyToMojang(rawUuid, res)
        }

        // ── Session endpoints (offline servers don't use these) ───────────────
        if (req.method === 'POST') { req.resume(); res.statusCode = 204; return res.end() }
        if (req.method === 'GET' && /\/hasJoined/.test(pathname)) {
            res.statusCode = 204; return res.end()
        }

        res.statusCode = 404
        res.end('{}')
    })

    _yggdrasilServer.listen(0, '127.0.0.1', () => {
        _yggdrasilPort = _yggdrasilServer.address().port
        console.log(`[Yggdrasil] Skin server started on 127.0.0.1:${_yggdrasilPort}`)
    })
}

app.on('ready', createWindow)
app.on('ready', createMenu)
app.on('ready', startYggdrasilServer)

app.on('window-all-closed', () => {
    // On macOS it is common for applications and their menu bar
    // to stay active until the user quits explicitly with Cmd + Q
    if (process.platform !== 'darwin') {
        app.quit()
    }
})

app.on('activate', () => {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (win === null) {
        createWindow()
    }
})