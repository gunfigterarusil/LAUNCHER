/**
 * Script for landing.ejs
 */
// Requirements
const { URL }                 = require('url')
const {
    MojangRestAPI,
    getServerStatus
}                             = require('helios-core/mojang')
const { RestResponseStatus, isDisplayableError, validateLocalFile } = require('helios-core/common')
const {
    FullRepair,
    DistributionIndexProcessor,
    MojangIndexProcessor,
    downloadFile
}                             = require('helios-core/dl')
const {
    validateSelectedJvm,
    ensureJavaDirIsRoot,
    javaExecFromRoot,
    discoverBestJvmInstallation,
    latestOpenJDK,
    extractJdk
}                             = require('helios-core/java')

// Internal Requirements
const DiscordWrapper          = require('./assets/js/discordwrapper')
const ProcessBuilder          = require('./assets/js/processbuilder')
const cryptoMod               = require('crypto')
const createDOMPurify         = require('dompurify')
const DOMPurify               = createDOMPurify(window)

// Launch Elements
const launch_content          = document.getElementById('launch_content')
const launch_details          = document.getElementById('launch_details')
const launch_progress         = document.getElementById('launch_progress')
const launch_progress_label   = document.getElementById('launch_progress_label')
const launch_details_text     = document.getElementById('launch_details_text')
const server_selection_button = document.getElementById('server_selection_button')
const user_text               = document.getElementById('user_text')

const loggerLanding = LoggerUtil.getLogger('Landing')

// News Elements
const newsArticleTitle = document.getElementById('newsArticleTitle')
const newsArticleDate = document.getElementById('newsArticleDate')
const newsArticleAuthor = document.getElementById('newsArticleAuthor')
const newsArticleComments = document.getElementById('newsArticleComments')
const newsNavigationStatus = document.getElementById('newsNavigationStatus')
const newsContent = document.getElementById('newsContent')
const newsArticleContentScrollable = document.getElementById('newsArticleContentScrollable')
let newsActive = false
let newsArr = []

/* Background Randomizer */
function setRandomBackground() {
    const landingContainer = document.getElementById('landingContainer')
    if (!landingContainer) return

  const backgrounds = []
  for (let i = 0; i <= 33; i++) {
    const ext = (i >= 8 && i <= 31) ? 'png' : 'jpg'
    backgrounds.push(`${i}.${ext}`)
  }


    // Pick one randomly
    const randomIndex = Math.floor(Math.random() * backgrounds.length)
    const selectedBackground = backgrounds[randomIndex]

    // Set it as the background of #landingContainer with fade-in effect
    landingContainer.style.background = `url('assets/images/backgrounds/${selectedBackground}') no-repeat center center fixed`
    landingContainer.style.backgroundSize = 'cover'
    landingContainer.style.opacity = '0'
    
    // Fade in
    setTimeout(() => {
        landingContainer.style.transition = 'opacity 1.5s ease-in'
        landingContainer.style.opacity = '1'
    }, 50)
}

/* Launch Progress Wrapper Functions */

/**
 * Show/hide the loading area.
 * 
 * @param {boolean} loading True if the loading area should be shown, otherwise false.
 */
function toggleLaunchArea(loading){
    if(loading){
        launch_details.style.display = 'flex'
        launch_content.style.display = 'none'
    } else {
        launch_details.style.display = 'none'
        launch_content.style.display = 'inline-flex'
    }
}

/* `remote` вже оголошено в uicore.js (`const remote = require('@electron/remote')`) */

/**
 * Set the value of the bottom launch detail label (під progress bar'ом).
 */
function setLaunchDetails(details){
    if(launch_details_text) launch_details_text.textContent = details
}

/**
 * Set the value of the loading progress bar and display percentage.
 */
function setLaunchPercentage(percent){
    if(launch_progress) launch_progress.setAttribute('max', 100)
    if(launch_progress) launch_progress.setAttribute('value', percent)
    if(launch_progress_label) launch_progress_label.textContent = percent + '%'
}

/**
 * Set the value of the bottom download progress bar.
 */
function setDownloadPercentage(percent){
    if(remote && remote.getCurrentWindow) remote.getCurrentWindow().setProgressBar(percent/100)
    setLaunchPercentage(percent)
}

/**
 * Set whether or not the launch button is enabled.
 */
function setLaunchEnabled(val){
    const launchBtn = document.getElementById('launch_button')
    if(launchBtn) launchBtn.disabled = !val
}

/* Selected account / server display */
function updateSelectedAccount(authUser){
    let username = 'NO ACCOUNT'
    if(authUser != null){
        if(authUser.displayName != null) username = authUser.displayName
        const avatarContainer = document.getElementById('avatarContainer')
        if(authUser.uuid != null && avatarContainer){
            // Для offline акаунтів — generate deterministic UUID для рендеру скіна
            let renderUuid = authUser.uuid
            if(authUser.type === 'offline' && renderUuid.startsWith('offline:')) {
                const md5 = cryptoMod.createHash('md5').update('OfflinePlayer:' + authUser.displayName).digest()
                md5[6] = (md5[6] & 0x0f) | 0x30
                md5[8] = (md5[8] & 0x3f) | 0x80
                renderUuid = [
                    md5.slice(0,4).toString('hex'),
                    md5.slice(4,6).toString('hex'),
                    md5.slice(6,8).toString('hex'),
                    md5.slice(8,10).toString('hex'),
                    md5.slice(10,16).toString('hex')
                ].join('-')
            }
            avatarContainer.style.backgroundImage = `url('https://mc-heads.net/body/${renderUuid}/right')`
        }
    }
    if(user_text) user_text.textContent = username
}
updateSelectedAccount(ConfigManager.getSelectedAccount())

function updateSelectedServer(serv){
    if(typeof getCurrentView === 'function' && getCurrentView() === VIEWS.settings && typeof fullSettingsSave === 'function'){
        try { fullSettingsSave() } catch(_){}
    }
    ConfigManager.setSelectedServer(serv != null ? serv.rawServer.id : null)
    ConfigManager.save()
    if(server_selection_button) {
        server_selection_button.textContent = '• ' + (serv != null ? serv.rawServer.name : 'Не обрано')
    }
    setLaunchEnabled(true)
    refreshLaunchButtonState(serv != null ? serv.rawServer.id : null)
}

/**
 * Update the Play button label and update button visibility based on
 * whether the selected server's files are already installed.
 * @param {string|null} serverId
 */
function refreshLaunchButtonState(serverId) {
    const launchBtn  = document.getElementById('launch_button')
    const updateBtn  = document.getElementById('update_button')
    if(!launchBtn) return
    const installed = serverId != null && ConfigManager.isServerInstalled(serverId)
    launchBtn.textContent = installed ? 'ГРАТИ' : 'ВСТАНОВИТИ'
    if(updateBtn) updateBtn.style.display = installed ? 'flex' : 'none'
}

if(server_selection_button) {
    server_selection_button.textContent = '• Завантаження...'
}

/* Mojang status indicators */
const refreshMojangStatuses = async function(){
    try {
        loggerLanding.info('Refreshing Mojang Statuses..')
        let status = 'grey'
        const response = await MojangRestAPI.status()
        let statuses
        if(response.responseStatus === RestResponseStatus.SUCCESS){
            statuses = response.data
        } else {
            statuses = MojangRestAPI.getDefaultStatuses()
        }
        let greenCount = 0
        let greyCount = 0
        for(const service of statuses){
            if(service.status === 'yellow' && status !== 'red') status = 'yellow'
            else if(service.status === 'red') status = 'red'
            else { if(service.status === 'grey') ++greyCount; ++greenCount }
        }
        if(greenCount === statuses.length){
            status = greyCount === statuses.length ? 'grey' : 'green'
        }
        const icon = document.getElementById('mojang_status_icon')
        if(icon) icon.style.color = MojangRestAPI.statusToHex(status)
    } catch(err) {
        loggerLanding.warn('Mojang status refresh failed:', err.message)
    }
}

const refreshLandingServerStatus = async (fade = false) => {
    try {
        loggerLanding.info('Refreshing Server Status')
        const distro = await DistroAPI.getDistribution()
        const serv = distro.getServerById(ConfigManager.getSelectedServer())
        if(!serv) return
        let pLabel = 'Сервер'
        let pVal = 'офлайн'
        try {
            const servStat = await getServerStatus(47, serv.hostname, serv.port)
            pLabel = 'Гравців'
            pVal = servStat.players.online + '/' + servStat.players.max
        } catch (err) {
            loggerLanding.warn('Server offline')
        }
        const lbl = document.getElementById('landingPlayerLabel')
        const val = document.getElementById('player_count')
        if(lbl) lbl.textContent = pLabel
        if(val) val.textContent = pVal
    } catch(err) {
        loggerLanding.warn('Server status refresh failed:', err.message)
    }
}

refreshMojangStatuses()
const _mojangStatusInterval  = setInterval(() => refreshMojangStatuses(), 60*60*1000)
const _serverStatusInterval  = setInterval(() => refreshLandingServerStatus(true), 300000)

// Cleanup intervals when navigating away (prevents accumulation)
window.addEventListener('beforeunload', () => {
    clearInterval(_mojangStatusInterval)
    clearInterval(_serverStatusInterval)
})

/**
 * Shows an error overlay, toggles off the launch area.
 */
function showLaunchFailure(title, desc){
    if(typeof setOverlayContent === 'function'){
        setOverlayContent(title, desc, 'OK')
        if(typeof setOverlayHandler === 'function') setOverlayHandler(null)
        if(typeof toggleOverlay === 'function') toggleOverlay(true)
    } else {
        alert(title + '\n\n' + desc)
    }
    toggleLaunchArea(false)
}

/* System (Java) Scan */
async function asyncSystemScan(effectiveJavaOptions, launchAfter = true){
    setLaunchDetails('Перевірка Java...')
    toggleLaunchArea(true)
    setLaunchPercentage(0)
    const jvmDetails = await discoverBestJvmInstallation(
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.supported
    )
    if(jvmDetails == null) {
        if(typeof setOverlayContent === 'function'){
            setOverlayContent(
                'Java не знайдено',
                `Потрібна Java ${effectiveJavaOptions.suggestedMajor}. Завантажити автоматично?`,
                'Завантажити',
                'Скасувати'
            )
            setOverlayHandler(() => {
                setLaunchDetails('Підготовка завантаження Java...')
                toggleOverlay(false)
                downloadJava(effectiveJavaOptions, launchAfter).catch(err => {
                    loggerLanding.error('Java download error', err)
                    showLaunchFailure('Помилка завантаження Java', err.message || 'Перевір консоль')
                })
            })
            setDismissHandler(() => {
                toggleOverlay(false)
                toggleLaunchArea(false)
                _launchInProgress = false
                setLaunchEnabled(true)   // re-enable button so user can try again
            })
            toggleOverlay(true, true)
        } else {
            showLaunchFailure('Java не знайдено', `Встановіть Java ${effectiveJavaOptions.suggestedMajor}`)
        }
    } else {
        const javaExec = javaExecFromRoot(jvmDetails.path)
        ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), javaExec)
        ConfigManager.save()
        if(launchAfter) await dlAsync()
    }
}

async function downloadJava(effectiveJavaOptions, launchAfter = true) {
    const asset = await latestOpenJDK(
        effectiveJavaOptions.suggestedMajor,
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.distribution)
    if(asset == null) throw new Error('Не вдалося знайти JDK для завантаження')

    let received = 0
    await downloadFile(asset.url, asset.path, ({ transferred }) => {
        received = transferred
        setDownloadPercentage(Math.trunc((transferred/asset.size)*100))
    })
    setDownloadPercentage(100)

    if(received != asset.size) {
        if(!await validateLocalFile(asset.path, asset.algo, asset.hash)) {
            throw new Error('Завантажений Java архів пошкоджений.')
        }
    }

    setLaunchDetails('Розпакування Java...')
    const newJavaExec = await extractJdk(asset.path)
    if(remote && remote.getCurrentWindow) remote.getCurrentWindow().setProgressBar(-1)
    ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), newJavaExec)
    ConfigManager.save()
    setLaunchDetails('Java встановлена')
    if(launchAfter) await asyncSystemScan(effectiveJavaOptions, launchAfter)
}

/* Launch flow */
let proc = null
let hasRPC = false
let _launchInProgress = false

/**
 * Run the Forge installer (--installClient) if the post-processed Forge files
 * (client-srg.jar, client-extra.jar, forge-client.jar) don't exist yet.
 * These files cannot be downloaded — they're generated by the installer
 * by patching the vanilla Minecraft client JAR.
 */
async function ensureForgeInstalled(serv, modLoaderData, commonDir, logger) {
    if (!modLoaderData) return  // vanilla — nothing to do

    // Find ForgeHosted module to get installer path + forge version
    const _fs   = require('fs-extra')
    const _path = require('path')
    const { Type } = require('helios-distribution-types')

    const forgeMod = serv.modules.find(m =>
        m.rawModule.type === Type.ForgeHosted || m.rawModule.type === Type.Forge
    )
    if (!forgeMod) return

    // Parse forge version from maven id  e.g. "net.minecraftforge:forge:1.20.1-47.4.10"
    const mavenId = forgeMod.rawModule.id || ''
    const versionPart = mavenId.split(':')[2] || ''  // "1.20.1-47.4.10"
    const mcVer   = serv.rawServer.minecraftVersion  // "1.20.1"
    const forgeVer = versionPart.includes('-') ? versionPart.split('-').slice(1).join('-') : versionPart  // "47.4.10"

    if (!forgeVer) return

    // The sentinel file — exists only after installer has run successfully
    const forgeClientJar = _path.join(
        commonDir, 'libraries',
        'net', 'minecraftforge', 'forge',
        `${mcVer}-${forgeVer}`,
        `forge-${mcVer}-${forgeVer}-client.jar`
    )
    if (_fs.existsSync(forgeClientJar)) return  // already installed

    const installerPath = forgeMod.getPath()
    if (!_fs.existsSync(installerPath)) {
        logger.warn(`Forge installer not found at ${installerPath} — skipping post-install`)
        return
    }

    // MD5 integrity check — detects corrupted/tampered installer before execution.
    // AV heuristic: "download → immediately execute" looks like a dropper pattern.
    // Verifying the hash before spawn signals intentional, controlled execution.
    const expectedMd5 = forgeMod.rawModule.artifact && forgeMod.rawModule.artifact.MD5
    if (expectedMd5) {
        let installerData
        try {
            installerData = _fs.readFileSync(installerPath)
        } catch(readErr) {
            throw new Error(`Не вдалося прочитати Forge installer: ${readErr.message}`)
        }
        const actualMd5 = cryptoMod.createHash('md5').update(installerData).digest('hex')
        if (actualMd5.toLowerCase() !== expectedMd5.toLowerCase()) {
            throw new Error(
                `Forge installer integrity check failed ` +
                `(expected ${expectedMd5}, got ${actualMd5}). ` +
                `Delete the installer and try again.`
            )
        }
        logger.info(`Forge installer MD5 verified: ${actualMd5}`)
    }

    logger.info(`Running Forge installer for ${mcVer}-${forgeVer}...`)
    setLaunchDetails(`Встановлення Forge ${forgeVer} (перший запуск, ~1хв)...`)

    // Forge installer checks for launcher_profiles.json in cwd.
    // Create a dummy file so it doesn't abort with "no minecraft launcher profile".
    const launcherProfilesPath = _path.join(commonDir, 'launcher_profiles.json')
    if (!_fs.existsSync(launcherProfilesPath)) {
        _fs.writeJsonSync(launcherProfilesPath, {
            profiles: {},
            selectedProfile: null,
            clientToken: '00000000-0000-0000-0000-000000000000',
            authenticationDatabase: {}
        })
    }

    const javaExec = ConfigManager.getJavaExecutable(serv.rawServer.id) || 'java'

    await new Promise((resolve, reject) => {
        // --installClient with no path arg uses cwd as the install target.
        const proc = child_process.spawn(
            javaExec,
            ['-Djava.awt.headless=true', '-jar', installerPath, '--installClient'],
            { cwd: commonDir, stdio: ['ignore', 'pipe', 'pipe'] }
        )
        proc.stdout.on('data', d => logger.info('[ForgeInstaller]', d.toString().trim()))
        proc.stderr.on('data', d => logger.warn('[ForgeInstaller]', d.toString().trim()))
        proc.on('close', code => {
            if (code === 0) {
                logger.info('Forge installer completed successfully')
                resolve()
            } else {
                reject(new Error(`Forge installer exited with code ${code}`))
            }
        })
        proc.on('error', err => reject(new Error(`Failed to run Forge installer: ${err.message}`)))
    })
}
const GAME_JOINED_REGEX = /\[.+\]: Sound engine started/
const GAME_LAUNCH_REGEX = /^\[.+\]: (?:MinecraftForge .+ Initialized|ModLauncher .+ starting: .+|Loading Minecraft .+ with Fabric Loader .+|Setting user: .+|Backend library: LWJGL|Reloading ResourceManager)$/
const MIN_LINGER = 5000


/**
 * @param {boolean} login     - Whether to check auth and launch the game.
 * @param {boolean} skipVerify - When true, skip FullRepair file verification/download
 *                               and go straight to the launch stage. Used for fast
 *                               re-launch when the client is already installed.
 */
async function dlAsync(login = true, skipVerify = false) {
    const loggerLaunchSuite = LoggerUtil.getLogger('LaunchSuite')
    setLaunchDetails('Завантаження інформації про сервер...')

    let distro
    try {
        distro = await DistroAPI.refreshDistributionOrFallback()
        if(typeof onDistroRefresh === 'function') onDistroRefresh(distro)
    } catch(err) {
        loggerLaunchSuite.error('Unable to refresh distribution index.', err)
        showLaunchFailure('Критична помилка', 'Не вдалося завантажити distribution.json з серверу')
        return
    }

    const serv = distro.getServerById(ConfigManager.getSelectedServer())
    if(!serv) {
        showLaunchFailure('Сервер не знайдено', 'Оберіть сервер у списку')
        return
    }

    if(login && ConfigManager.getSelectedAccount() == null){
        showLaunchFailure('Не авторизовано', 'Увійдіть в акаунт перед запуском')
        return
    }

    setLaunchDetails('Підготовка...')
    toggleLaunchArea(true)
    setLaunchPercentage(0)

    // ── Stale distro file cleanup ─────────────────────────────────────────────
    // Runs on EVERY launch (not only verification), so mods removed from the
    // distro are deleted even when the client is already installed (skipVerify=true).
    //
    // Safety rules:
    //   • Only deletes .jar files (never touches saves, screenshots, options.txt…)
    //   • Only deletes files whose basename is NOT in the current distro manifest
    //   • Never deletes files currently locked by a running Java process (try/catch)
    ;(() => {
        try {
            const _fsC  = require('fs-extra')
            const _pC   = require('path')
            const logS  = LoggerUtil.getLogger('LaunchSuite')
            const modsDir = _pC.join(
                ConfigManager.getInstanceDirectory(),
                ConfigManager.getSelectedServer(),
                'mods'
            )
            if (!_fsC.existsSync(modsDir)) return

            // Collect every filename that the current distro expects in mods/
            const expectedFiles = new Set()
            const collectExpected = (modules) => {
                for (const mdl of (modules || [])) {
                    try {
                        const p = mdl.getPath()
                        if (p) expectedFiles.add(_pC.basename(p))
                    } catch(_) {}
                    collectExpected(mdl.subModules)
                }
            }
            collectExpected(serv.modules)

            // Any .jar in mods/ that is NOT expected by the distro is stale
            // The old filter `.endsWith('-1.0.0.jar')` was WRONG:
            //   it matched only a specific version suffix and silently skipped
            //   every other renamed/re-versioned mod, leaving stale files forever.
            const stale = _fsC.readdirSync(modsDir)
                .filter(f => f.endsWith('.jar') && !expectedFiles.has(f))

            if (stale.length > 0) {
                setLaunchDetails(`Видалення застарілих модів (${stale.length})...`)
                let deleted = 0
                for (const f of stale) {
                    try {
                        _fsC.removeSync(_pC.join(modsDir, f))
                        logS.info(`Видалено застарілий мод: ${f}`)
                        deleted++
                    } catch(e) {
                        // File might be locked (e.g. partially written) — skip silently
                        logS.warn(`Не вдалось видалити ${f}: ${e.message}`)
                    }
                }
                if (deleted > 0) {
                    const LauncherLog = require('../launcherlogger')
                    LauncherLog.info('Cleanup', `Видалено застарілих модів: ${deleted} (${stale.slice(0, deleted).join(', ')})`)
                }
            }
        } catch(err) {
            LoggerUtil.getLogger('LaunchSuite').warn('Помилка при очищенні застарілих модів:', err.message)
        }
    })()
    // ─────────────────────────────────────────────────────────────────────────

    let launchInitiated = false
    try {
        if (!skipVerify) {
            const fullRepairModule = new FullRepair(
                ConfigManager.getCommonDirectory(),
                ConfigManager.getInstanceDirectory(),
                ConfigManager.getLauncherDirectory(),
                ConfigManager.getSelectedServer(),
                DistroAPI.isDevMode()
            )
            fullRepairModule.spawnReceiver()
            fullRepairModule.childProcess.on('error', (err) => {
                loggerLaunchSuite.error('Error during launch', err)
                showLaunchFailure('Помилка запуску', err.message || 'Невідома помилка')
            })
            fullRepairModule.childProcess.on('close', (code) => {
                if(code !== 0){
                    loggerLaunchSuite.error(`Repair Module exited with code ${code}`)
                    showLaunchFailure('Помилка запуску', 'Перегляньте лог для деталей')
                }
            })

            loggerLaunchSuite.info('Validating files.')
            setLaunchDetails('Перевірка цілісності файлів...')
            let invalidFileCount = 0
            try {
                invalidFileCount = await fullRepairModule.verifyFiles(percent => setLaunchPercentage(percent))
                setLaunchPercentage(100)
            } catch (err) {
                fullRepairModule.destroyReceiver()   // must always call or child process leaks
                loggerLaunchSuite.error('Error during file validation.', err)
                showLaunchFailure('Помилка перевірки файлів', err.displayable || err.message || 'Перегляньте лог')
                return
            }

            if(invalidFileCount > 0) {
                loggerLaunchSuite.info(`Downloading ${invalidFileCount} files.`)
                setLaunchDetails('Завантаження файлів...')
                setLaunchPercentage(0)
                try {
                    await fullRepairModule.download(percent => setDownloadPercentage(percent))
                    setDownloadPercentage(100)
                } catch(err) {
                    fullRepairModule.destroyReceiver()   // must always call or child process leaks
                    loggerLaunchSuite.error('Error during download', err)
                    showLaunchFailure('Помилка завантаження', err.displayable || err.message || 'Перегляньте лог')
                    return
                }
            }

            if(remote && remote.getCurrentWindow) remote.getCurrentWindow().setProgressBar(-1)
            fullRepairModule.destroyReceiver()

            // Stale mod cleanup now runs before this block (always, even skipVerify).
            // Moved to the IIFE above so removed mods are purged on every launch.

            // Mark this server as installed so future launches can use the fast path
            const _servId = ConfigManager.getSelectedServer()
            ConfigManager.setServerInstalled(_servId, true)
            ConfigManager.save()
            refreshLaunchButtonState(_servId)
        }

        // Ensure the server is registered in Minecraft's server list (servers.dat),
        // so the player just clicks "Multiplayer" and joins without typing an IP.
        // Runs on EVERY launch (not just first install) — that way if the player
        // deletes the entry from their in-game server list, it comes back on the
        // next launch instead of leaving them stuck.
        try {
            const ServersDat = require('../serversdat')
            const _path      = require('path')
            const _fs        = require('fs-extra')

            const rawServer  = serv.rawServer
            const servId     = ConfigManager.getSelectedServer()
            const gameDir    = _path.join(ConfigManager.getInstanceDirectory(), servId)
            const serversDatPath = _path.join(gameDir, 'servers.dat')

            // Resolve display name. Several distribution.json schemas in the wild
            // use different keys, so cover them all.
            const serverName =
                (rawServer && (rawServer.name || rawServer.serverName)) ||
                (serv.rawServer && serv.rawServer.id) ||
                servId

            // Resolve hostname/port. helios-core's Server class exposes them as
            // properties on the parsed object, but the distribution.json schema
            // historically used `address` ("host:port"). Cover both.
            let host = serv.hostname
            let port = serv.port
            if ((!host || !port) && rawServer && rawServer.address) {
                const [h, p] = String(rawServer.address).split(':')
                host = host || h
                port = port || p || '25565'
            }

            // Diagnostic logging — if the server still isn't visible in the in-game
            // multiplayer list, the log tells us exactly which value was missing.
            loggerLaunchSuite.info(`servers.dat: gameDir=${gameDir}`)
            loggerLaunchSuite.info(`servers.dat: name="${serverName}" host=${host} port=${port}`)

            if (host) {
                // Make sure the gameDir exists — on a freshly-validated install it
                // already does, but on skipVerify=true it might not yet if the
                // user wiped the instances folder between launches.
                _fs.ensureDirSync(gameDir)
                const serverIp = port ? `${host}:${port}` : host
                const added = ServersDat.ensureServer(serversDatPath, serverName, serverIp)
                loggerLaunchSuite.info(`servers.dat: ${added ? 'added' : 'already present'} ${serverIp} (file: ${serversDatPath})`)

                // Also pre-set "lastServer" in options.txt so the Multiplayer
                // screen highlights our server by default. This is a defensive
                // fallback: even if autoconnect (--server / --quickPlayMultiplayer)
                // fails for some reason, the player clicks Multiplayer and our
                // server is already selected — single click to join.
                try {
                    const optsPath = _path.join(gameDir, 'options.txt')
                    let opts = ''
                    if (_fs.existsSync(optsPath)) opts = _fs.readFileSync(optsPath, 'utf8')
                    const lastSrvLine = `lastServer:${serverIp}`
                    if (/^lastServer:.*$/m.test(opts)) {
                        opts = opts.replace(/^lastServer:.*$/m, lastSrvLine)
                    } else {
                        opts = (opts && !opts.endsWith('\n') ? opts + '\n' : opts) + lastSrvLine + '\n'
                    }
                    _fs.writeFileSync(optsPath, opts, 'utf8')
                } catch(optErr) {
                    loggerLaunchSuite.warn('options.txt lastServer write failed:', optErr.message)
                }
            } else {
                loggerLaunchSuite.warn(`servers.dat: no hostname for "${servId}". rawServer keys: ${Object.keys(rawServer || {}).join(',')}`)
            }
        } catch(err) {
            loggerLaunchSuite.warn('servers.dat update failed:', err.stack || err.message)
        }

        setLaunchDetails('Підготовка до запуску...')
        const mojangIndexProcessor = new MojangIndexProcessor(
            ConfigManager.getCommonDirectory(),
            serv.rawServer.minecraftVersion)
        // Bug 27 fix: init() must be called before getVersionJson() — it fetches+caches the version JSON
        await mojangIndexProcessor.init()
        const distributionIndexProcessor = new DistributionIndexProcessor(
            ConfigManager.getCommonDirectory(),
            distro,
            serv.rawServer.id
        )

        let modLoaderData = null
        try {
            modLoaderData = await distributionIndexProcessor.loadModLoaderVersionJson(serv)
        } catch(err) {
            if(!String(err.message || err).toLowerCase().includes('no mod loader')) {
                loggerLaunchSuite.error('Failed to load mod loader version JSON', err)
                showLaunchFailure('Помилка', err.message || 'Не вдалося завантажити модлоадер')
                return
            }
            loggerLaunchSuite.info('Vanilla сервер — пропускаємо modLoaderData')
        }

        // Download Forge-specific libraries from version.json (bootstraplauncher, ASM, etc.)
        // These are not in distribution.json but are required by the Forge module launcher.
        if (modLoaderData && Array.isArray(modLoaderData.libraries)) {
            const _path = require('path')
            const _fs   = require('fs-extra')
            const libDir = _path.join(ConfigManager.getCommonDirectory(), 'libraries')
            const forgeLibsToDownload = []

            for (const lib of modLoaderData.libraries) {
                // Skip libs incompatible with current OS
                if (lib.rules) {
                    let allowed = false
                    for (const rule of lib.rules) {
                        if (rule.action === 'allow' && (!rule.os || rule.os.name === 'windows')) allowed = true
                        if (rule.action === 'disallow' && rule.os && rule.os.name === 'windows') allowed = false
                    }
                    if (!allowed) continue
                }
                // Skip native-only libs
                if (lib.name && lib.name.includes('natives-')) continue
                if (lib.natives != null) continue

                if (lib.downloads && lib.downloads.artifact && lib.downloads.artifact.path && lib.downloads.artifact.url) {
                    // Sanitize filename (don't mangle directory separators)
                    const rawParts = lib.downloads.artifact.path.split('/')
                    rawParts[rawParts.length - 1] = rawParts[rawParts.length - 1].replace(/[:*?"<>|]/g, '_')
                    const libPath = _path.join(libDir, ...rawParts)
                    if (!_fs.existsSync(libPath)) {
                        forgeLibsToDownload.push({ url: lib.downloads.artifact.url, path: libPath, name: lib.downloads.artifact.path })
                    }
                } else if (lib.name) {
                    // Bug 28 fix: url-only libs (e.g. bootstraplauncher, securejarhandler) — build Maven path from name
                    const parts = lib.name.split(':')
                    if (parts.length >= 3) {
                        const group    = parts[0].replace(/\./g, '/')
                        const artifact = parts[1]
                        const version  = parts[2]
                        const classifier = parts.length > 3 ? `-${parts[3]}` : ''
                        const fileName = `${artifact}-${version}${classifier}.jar`
                        const relPath  = _path.join(group, artifact, version, fileName)
                        const libPath  = _path.join(libDir, relPath)
                        if (!_fs.existsSync(libPath)) {
                            let baseUrl = lib.url || 'https://maven.minecraftforge.net/'
                            if (!baseUrl.endsWith('/')) baseUrl += '/'
                            const url = baseUrl + relPath.replace(/\\/g, '/')
                            forgeLibsToDownload.push({ url, path: libPath, name: relPath })
                        }
                    }
                }
            }

            if (forgeLibsToDownload.length > 0) {
                loggerLaunchSuite.info(`Downloading ${forgeLibsToDownload.length} Forge libraries...`)
                setLaunchDetails(`Завантаження бібліотек Forge (${forgeLibsToDownload.length})...`)
                for (const lib of forgeLibsToDownload) {
                    try {
                        await downloadFile(lib.url, lib.path)
                        loggerLaunchSuite.info(`Downloaded Forge lib: ${lib.name}`)
                    } catch(e) {
                        // Critical: missing Forge library = guaranteed JVM crash with cryptic error.
                        // Surface a clear message now instead of a ClassNotFoundException later.
                        loggerLaunchSuite.error(`Failed to download Forge lib ${lib.name}: ${e.message}`)
                        showLaunchFailure(
                            'Помилка завантаження Forge',
                            `Не вдалося завантажити: ${lib.name}\n${e.message}\n\nПеревірте підключення та спробуйте знову.`
                        )
                        return
                    }
                }
            }
        }

        // Run Forge installer if post-processed files are missing.
        // Files like client-srg.jar, client-extra.jar, forge-client.jar are NOT
        // downloadable — they're generated by the installer patching the vanilla client.
        // We detect this by checking for forge-X.Y.Z-client.jar.
        await ensureForgeInstalled(serv, modLoaderData, ConfigManager.getCommonDirectory(), loggerLaunchSuite)

        const versionData = await mojangIndexProcessor.getVersionJson()

        // ── authlib-injector (custom skin) ──────────────────────────────────────
        // Fetch the Yggdrasil server port from the main process and persist it in
        // ConfigManager (runtime only).  Download authlib-injector.jar on first use.
        try {
            const _yggPort = await ipcRenderer.invoke('getYggdrasilPort')
            if (_yggPort) ConfigManager.setYggdrasilPort(_yggPort)

            // Compute the game-side player UUID so the Yggdrasil server can distinguish
            // the local player from others and serve the right skin per UUID.
            const _skinAccount = ConfigManager.getSelectedAccount()
            let _playerUuid = ''
            if (_skinAccount) {
                if (_skinAccount.type === 'offline' && _skinAccount.uuid && _skinAccount.uuid.startsWith('offline:')) {
                    // Derive Type-3 UUID from MD5('OfflinePlayer:name') — same as the game does.
                    const _cryptoMod = require('crypto')
                    const _md5 = _cryptoMod.createHash('md5').update('OfflinePlayer:' + _skinAccount.displayName).digest()
                    _md5[6] = (_md5[6] & 0x0f) | 0x30
                    _md5[8] = (_md5[8] & 0x3f) | 0x80
                    _playerUuid = [
                        _md5.slice(0, 4), _md5.slice(4, 6),
                        _md5.slice(6, 8), _md5.slice(8, 10), _md5.slice(10, 16)
                    ].map(b => b.toString('hex')).join('-').replace(/-/g, '')
                } else {
                    _playerUuid = (_skinAccount.uuid || '').replace(/-/g, '')
                }
            }

            // Push skin URL + player UUID to the Yggdrasil server.
            await ipcRenderer.invoke('yggSetSkinData', {
                url:  ConfigManager.getSkinUrl(),
                uuid: _playerUuid
            })

            if (ConfigManager.getSkinUrl()) {
                const _fsExtra   = require('fs-extra')
                const _authlibDest = require('path').join(ConfigManager.getCommonDirectory(), 'authlib-injector.jar')
                if (!_fsExtra.existsSync(_authlibDest)) {
                    setLaunchDetails('Завантаження authlib-injector...')
                    const _got = require('got')
                    // Resolve latest release dynamically so we never get stuck on an old version
                    let AUTHLIB_URL
                    try {
                        const _ghApi = await _got('https://api.github.com/repos/yushijinhun/authlib-injector/releases/latest', {
                            responseType: 'json', timeout: { request: 8000 },
                            headers: { 'User-Agent': 'GummerCraft-Launcher' }
                        })
                        const _asset = _ghApi.body.assets?.find(a => a.name.endsWith('.jar'))
                        AUTHLIB_URL = _asset?.browser_download_url
                    } catch(_e) { /* fallback to pinned version */ }
                    AUTHLIB_URL = AUTHLIB_URL || 'https://github.com/yushijinhun/authlib-injector/releases/download/v1.2.5/authlib-injector-1.2.5.jar'
                    await new Promise((resolve, reject) => {
                        const _stream  = _got.stream(AUTHLIB_URL)
                        const _outFile = _fsExtra.createWriteStream(_authlibDest)
                        _stream.pipe(_outFile)
                        _outFile.on('finish', resolve)
                        _stream.on('error', err => {
                            _fsExtra.removeSync(_authlibDest)
                            reject(err)
                        })
                    })
                    loggerLaunchSuite.info('authlib-injector downloaded successfully')
                }
            }
        } catch(e) {
            loggerLaunchSuite.warn('authlib-injector setup failed (skin will not apply):', e.message)
        }
        // ────────────────────────────────────────────────────────────────────────

        if(login){
            // Re-validate account after all the awaits above (verify, download, Forge install).
            // If the user logged out mid-launch, getSelectedAccount() returns null.
            const authUser = ConfigManager.getSelectedAccount()
            if(!authUser) {
                showLaunchFailure('Сесія завершена', 'Акаунт було від\'єднано під час завантаження. Увійдіть знову.')
                return
            }
            loggerLaunchSuite.info(`Sending account ${authUser.displayName} to ProcessBuilder.`)

            // Strip UTF-8 BOM from all TOML config files before launch.
            // Some tools (Windows Notepad, some mods) write config files with a BOM (U+FEFF).
            // NightConfig (used by Forge 1.20+) rejects BOM in TOML → crash on loading overlay.
            try {
                const _fsConfig = require('fs-extra')
                const _pConfig  = require('path')
                const configDir = _pConfig.join(ConfigManager.getInstanceDirectory(), ConfigManager.getSelectedServer(), 'config')
                if (_fsConfig.existsSync(configDir)) {
                    for (const f of _fsConfig.readdirSync(configDir)) {
                        if (!f.endsWith('.toml')) continue
                        const fp = _pConfig.join(configDir, f)
                        try {
                            const raw = _fsConfig.readFileSync(fp)
                            if (raw.length >= 3 && raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF) {
                                _fsConfig.writeFileSync(fp, raw.slice(3))
                                loggerLaunchSuite.info(`Stripped UTF-8 BOM from ${f}`)
                            }
                        } catch(_) { /* non-fatal, skip individual file errors */ }
                    }
                }
            } catch(_) { /* non-fatal */ }

            const pb = new ProcessBuilder(serv, versionData, modLoaderData, authUser, remote.app.getVersion())
            setLaunchDetails('Запуск гри...')

            const start = Date.now()
            let _loadCompleted = false
            // Defined here so both tempListener and onLoadComplete share the same reference
            const gameErrorListener = (data) => {
                // Log stderr during loading — helps diagnose early Java crashes
                const line = data.toString().trim()
                if (line) LoggerUtil.getLogger('LaunchSuite').warn('[MC stderr]', line)
            }
            const onLoadComplete = () => {
                if(_loadCompleted) return
                _loadCompleted = true
                toggleLaunchArea(false)
                if(hasRPC && proc){
                    DiscordWrapper.updateDetails('Завантаження...')
                    proc.stdout.on('data', gameStateChange)
                }
                if(proc) proc.stdout.removeListener('data', tempListener)
                if(proc) proc.stderr.removeListener('data', gameErrorListener)
            }
            const tempListener = (data) => {
                if(GAME_LAUNCH_REGEX.test(data.toString().trim())){
                    const diff = Date.now()-start
                    if(diff < MIN_LINGER) setTimeout(onLoadComplete, MIN_LINGER-diff)
                    else onLoadComplete()
                }
            }
            const SERVER_JOINED_REGEX = new RegExp(`\\[.+\\]: \\[CHAT\\] ${authUser.displayName} joined the game`)
            const gameStateChange = (data) => {
                data = data.toString().trim()
                if(SERVER_JOINED_REGEX.test(data)) DiscordWrapper.updateDetails('На сервері')
                else if(GAME_JOINED_REGEX.test(data)) DiscordWrapper.updateDetails('Завантаження світу...')
            }
            try {
                launchInitiated = true
                proc = pb.build()
                proc.stdout.on('data', tempListener)
                proc.stderr.on('data', gameErrorListener)   // captures early Java errors before onLoadComplete
                // Fallback: show launch area again if game never emitted the ready regex
                const _fallbackTimer = setTimeout(() => { if(!_loadCompleted) onLoadComplete() }, MIN_LINGER + 15000)
                const _launchTime = Date.now()

                // NOTE: Do NOT use proc.on('exit') + 400ms timer for crash detection.
                // Root cause of "just says Приємної гри, nothing more" bug:
                //   exit fires → _crashTimer = setTimeout(showFailure, 400ms)
                //   close fires immediately after exit (same tick on Windows)
                //   close handler: clearTimeout(_crashTimer) → timer killed before it runs
                //   onLoadComplete() called → launch area hidden → no error shown ever
                //
                // Fix: handle crash detection in 'close' synchronously (all stdio already
                // flushed by the time 'close' fires — no delay needed).

                if(distro.rawDistribution.discord != null && serv.rawServer.discord != null){
                    DiscordWrapper.initRPC(distro.rawDistribution.discord, serv.rawServer.discord)
                    hasRPC = true
                }

                proc.on('close', (code) => {
                    clearTimeout(_fallbackTimer)
                    if(!_loadCompleted) {
                        // Game exited before emitting the "loaded" regex.
                        // Non-zero code = crash; zero before 60s = suspicious (silent crash).
                        const elapsed = Date.now() - _launchTime
                        const isCrash = (code !== 0 && code !== null) ||
                                        (code === 0 && elapsed < 5000) // Java failed so fast it's clearly wrong
                        if(isCrash && elapsed < 60000) {
                            const LauncherLog = require('../launcherlogger')
                            LauncherLog.error('Landing', `Game crashed, code=${code}, elapsed=${elapsed}ms`)
                            const logPath = LauncherLog.getLogPath()
                            _loadCompleted = true  // prevent fallbackTimer or any other path from hiding overlay
                            showLaunchFailure(
                                'Гра аварійно завершилась',
                                `Код виходу: ${code}\n\nДетальний лог лаунчера:\n${logPath}`
                            )
                        } else {
                            onLoadComplete()
                        }
                    }
                    if(hasRPC) {
                        DiscordWrapper.shutdownRPC()
                        hasRPC = false
                    }
                    proc = null
                    _launchInProgress = false
                    setLaunchEnabled(true)
                })

                setLaunchDetails('Готово. Приємної гри!')
            } catch(err) {
                launchInitiated = false
                loggerLaunchSuite.error('Error during launch', err)
                showLaunchFailure('Помилка запуску', err.message || 'Перегляньте лог для деталей')
            }
        }
    } catch(err) {
        loggerLaunchSuite.error('Unhandled error in dlAsync', err)
        showLaunchFailure('Помилка', (err && err.message) || 'Невідома помилка')
    } finally {
        // If launch was never initiated (no proc started), restore the launch button
        if(!launchInitiated) {
            toggleLaunchArea(false)
            if(remote && remote.getCurrentWindow) remote.getCurrentWindow().setProgressBar(-1)
        }
    }
}

/* Bind launch button */
const _launchBtn = document.getElementById('launch_button')
if(_launchBtn) {
    _launchBtn.addEventListener('click', async (e) => {
        // Double-click / re-entry guard
        if (_launchBtn.disabled) return
        if (_launchInProgress) return
        _launchInProgress = true
        _launchBtn.disabled = true
        loggerLanding.info('Launching game..')
        try {
            const distro = await DistroAPI.getDistribution()
            const server = distro.getServerById(ConfigManager.getSelectedServer())
            if(!server) {
                showLaunchFailure('Помилка', 'Оберіть сервер перед запуском')
                return
            }
            // Fast path: if client is already installed, skip file verification
            const alreadyInstalled = ConfigManager.isServerInstalled(ConfigManager.getSelectedServer())
            const jExe = ConfigManager.getJavaExecutable(ConfigManager.getSelectedServer())
            if(jExe == null){
                await asyncSystemScan(server.effectiveJavaOptions)
            } else {
                setLaunchDetails('Підготовка...')
                toggleLaunchArea(true)
                setLaunchPercentage(0)
                const details = await validateSelectedJvm(ensureJavaDirIsRoot(jExe), server.effectiveJavaOptions.supported)
                if(details != null){
                    loggerLanding.info('Jvm Details', details)
                    await dlAsync(true, alreadyInstalled)
                } else {
                    await asyncSystemScan(server.effectiveJavaOptions)
                }
            }
        } catch(err) {
            loggerLanding.error('Unhandled error during launch.', err)
            showLaunchFailure('Помилка', (err && err.message) || 'Невідома помилка')
        } finally {
            // Re-enable the button whenever we return to the idle state
            if (_launchBtn) _launchBtn.disabled = false
            _launchInProgress = false
        }
    })
}

/* Bind update button — verify + download files from server without launching */
const _updateBtn = document.getElementById('update_button')
if(_updateBtn) {
    _updateBtn.addEventListener('click', async () => {
        loggerLanding.info('Manual update triggered.')
        _updateBtn.disabled = true
        _updateBtn.classList.add('updating')
        try {
            const distro = await DistroAPI.refreshDistributionOrFallback()
            if(typeof onDistroRefresh === 'function') onDistroRefresh(distro)
            const serverId = ConfigManager.getSelectedServer()
            const serv = distro.getServerById(serverId)
            if(!serv) {
                showLaunchFailure('Помилка', 'Оберіть сервер перед оновленням')
                return
            }
            toggleLaunchArea(true)
            setLaunchPercentage(0)

            const fullRepairModule = new FullRepair(
                ConfigManager.getCommonDirectory(),
                ConfigManager.getInstanceDirectory(),
                ConfigManager.getLauncherDirectory(),
                serverId,
                DistroAPI.isDevMode()
            )
            fullRepairModule.spawnReceiver()

            setLaunchDetails('Перевірка файлів...')
            let invalidFileCount = 0
            try {
                invalidFileCount = await fullRepairModule.verifyFiles(percent => setLaunchPercentage(percent))
                setLaunchPercentage(100)
            } catch(err) {
                loggerLanding.error('Update verify error', err)
                showLaunchFailure('Помилка перевірки', err.displayable || err.message || 'Перегляньте лог')
                return
            }

            if(invalidFileCount > 0) {
                setLaunchDetails(`Завантаження оновлень (${invalidFileCount} файл(ів))...`)
                setLaunchPercentage(0)
                try {
                    await fullRepairModule.download(percent => setDownloadPercentage(percent))
                    setDownloadPercentage(100)
                } catch(err) {
                    loggerLanding.error('Update download error', err)
                    showLaunchFailure('Помилка завантаження', err.displayable || err.message || 'Перегляньте лог')
                    return
                }
                loggerLanding.info(`Update complete: ${invalidFileCount} file(s) downloaded.`)
            } else {
                loggerLanding.info('Update check complete: all files are up to date.')
            }

            if(remote && remote.getCurrentWindow) remote.getCurrentWindow().setProgressBar(-1)
            fullRepairModule.destroyReceiver()

            // Видаляємо застарілі моди що зникли з дистрибуції
            let staleCount = 0
            try {
                const _fsUpd  = require('fs-extra')
                const _pUpd   = require('path')
                const modsDir = _pUpd.join(ConfigManager.getInstanceDirectory(), serverId, 'mods')
                if (_fsUpd.existsSync(modsDir)) {
                    const expectedFiles = new Set()
                    const collectPaths = (modules) => {
                        for (const mdl of (modules || [])) {
                            try { const p = mdl.getPath(); if (p) expectedFiles.add(_pUpd.basename(p)) } catch(_) {}
                            collectPaths(mdl.subModules)
                        }
                    }
                    collectPaths(serv.modules)
                    // Fixed: was `.endsWith('-1.0.0.jar')` — only deleted mods with that exact version suffix.
                    // Now deletes any .jar not in the distro, regardless of version naming.
                    const stale = _fsUpd.readdirSync(modsDir)
                        .filter(f => f.endsWith('.jar') && !expectedFiles.has(f))
                    staleCount = stale.length
                    if (staleCount > 0) {
                        setLaunchDetails(`Видалення застарілих файлів (${staleCount})...`)
                        for (const f of stale) {
                            try {
                                _fsUpd.removeSync(_pUpd.join(modsDir, f))
                                loggerLanding.info(`Видалено застарілий мод: ${f}`)
                            } catch(e) {
                                loggerLanding.warn(`Не вдалось видалити ${f}: ${e.message}`)
                                staleCount-- // don't count files we couldn't remove
                            }
                        }
                    }
                }
            } catch(err) {
                loggerLanding.warn('Помилка при видаленні застарілих файлів:', err.message)
            }

            ConfigManager.setServerInstalled(serverId, true)
            ConfigManager.save()
            refreshLaunchButtonState(serverId)

            // Show brief "Done" status then restore the button
            const doneMsg = (invalidFileCount > 0 || staleCount > 0)
                ? `Оновлення завершено! Завантажено: ${invalidFileCount}, видалено застарілих: ${staleCount}.`
                : 'Всі файли актуальні.'
            setLaunchDetails(doneMsg)
            setTimeout(() => toggleLaunchArea(false), 2500)
        } catch(err) {
            loggerLanding.error('Unhandled error during update', err)
            showLaunchFailure('Помилка оновлення', (err && err.message) || 'Невідома помилка')
        } finally {
            _updateBtn.disabled = false
            _updateBtn.classList.remove('updating')
        }
    })
}

// Apply correct button state on startup
refreshLaunchButtonState(ConfigManager.getSelectedServer())

/* Bind settings (gear) button */
const _settingsBtn = document.getElementById('settingsMediaButton')
if(_settingsBtn) {
    _settingsBtn.onclick = async (e) => {
        try { if(typeof prepareSettings === 'function') await prepareSettings() }
        catch(err) { console.error('[landing] prepareSettings error:', err) }
        switchView(getCurrentView(), VIEWS.settings)
    }
}

/* Bind Free Play button */
const _freeplayBtn = document.getElementById('freeplay_button')
if(_freeplayBtn) {
    _freeplayBtn.onclick = async () => {
        try { if(typeof prepareSettings === 'function') await prepareSettings() }
        catch(err) { console.error('[landing] prepareSettings (freeplay):', err) }
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
            const fpNav = document.getElementById('settingsNavFreePlay')
            if(fpNav && typeof settingsNavItemListener === 'function') settingsNavItemListener(fpNav, false)
        })
    }
}

/* Bind avatar overlay */
const _avatarOverlay = document.getElementById('avatarOverlay')
if(_avatarOverlay) {
    _avatarOverlay.onclick = async () => {
        try { if(typeof prepareSettings === 'function') await prepareSettings() }
        catch(err) { console.error('[landing] prepareSettings (avatar):', err) }
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
            const accNav = document.getElementById('settingsNavAccount')
            if(accNav && typeof settingsNavItemListener === 'function') settingsNavItemListener(accNav, false)
        })
    }
}


/**
 * Add keyboard controls to the news UI. Left and right arrows toggle
 * between articles. If you are on the landing page, the up arrow will
 * open the news UI.
 */
document.addEventListener('keydown', (e) => {
    if(newsActive){
        if(e.key === 'Escape' || e.key === 'ArrowDown'){
            const newsBtn = document.getElementById('newsButton')
            if(newsBtn) newsBtn.click()
        } else if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
            const navBtn = document.getElementById(e.key === 'ArrowRight' ? 'newsNavigateRight' : 'newsNavigateLeft')
            if(navBtn) navBtn.click()
        }
    } else {
        if(getCurrentView() === VIEWS.landing){
            if(e.key === 'ArrowUp'){
                const newsBtn = document.getElementById('newsButton')
                if(newsBtn) newsBtn.click()
            }
        }
    }
})

/**
 * Display a news article on the UI.
 * 
 * @param {Object} articleObject The article meta object.
 * @param {number} index The article index.
 */
function displayArticle(articleObject, index){
    newsArticleTitle.textContent = articleObject.title
    newsArticleTitle.href = articleObject.link
    newsArticleAuthor.textContent = 'by ' + articleObject.author
    newsArticleDate.textContent = articleObject.date
    newsArticleComments.textContent = articleObject.comments
    newsArticleComments.href = articleObject.commentsLink
    newsArticleContentScrollable.innerHTML =
        '<div id="newsArticleContentWrapper"><div class="newsArticleSpacerTop"></div>' +
        DOMPurify.sanitize(articleObject.content) +
        '<div class="newsArticleSpacerBot"></div></div>'
    Array.from(newsArticleContentScrollable.getElementsByClassName('bbCodeSpoilerButton')).forEach(v => {
        v.onclick = () => {
            const text = v.parentElement.getElementsByClassName('bbCodeSpoilerText')[0]
            text.style.display = text.style.display === 'block' ? 'none' : 'block'
        }
    })
    newsNavigationStatus.textContent = Lang.query('ejs.landing.newsNavigationStatus', {currentPage: index, totalPages: newsArr.length})
    newsContent.setAttribute('article', index-1)
}

/**
 * Load news from the GummerCraft Telegram channel via IPC.
 */
async function loadNews(){
try {
const { NEWS_OPCODE } = require('./assets/js/ipcconstants')
const result = await ipcRenderer.invoke(NEWS_OPCODE.FETCH_NEWS, 'https://t.me/s/gummercraft')
if(!result.success) {
loggerLanding.warn('Telegram feed fetch error:', result.error)
return { articles: null }
}
const articles = parseTelegramFeed(result.data)
if(articles.length === 0) return { articles: null }

// Fetch images through IPC with binary mode
await Promise.all(articles.map(async (a) => {
if(a.imageUrl) {
try {
// Fix URL if it starts with //
let imgUrl = a.imageUrl
if(imgUrl.startsWith('//')) imgUrl = 'https:' + imgUrl
const imgResult = await ipcRenderer.invoke(NEWS_OPCODE.FETCH_NEWS, imgUrl, 'binary')
if(imgResult.success && imgResult.data) {
const contentType = imgResult.contentType || 'image/jpeg'
a.imageUrl = `data:${contentType};base64,${imgResult.data}`
} else {
a.imageUrl = null
}
} catch(e) {
loggerLanding.warn('Failed to fetch news image:', e.message)
a.imageUrl = null
}
}
}))

return { articles }
} catch(e) {
loggerLanding.warn('loadNews error:', e.message)
return { articles: null }
}
}

/**
 * Parse Telegram public channel HTML into articles array.
 * Extracts posts from .tgme_widget_message_wrap elements.
 *
 * @param {string} html Raw HTML from t.me/s/channelname
 * @returns {Array} Array of article objects for the news viewer.
 */
function parseTelegramFeed(html) {
    const articles = []

    // Match each message block
    const msgRegex = /<div class="tgme_widget_message_wrap[^"]*"[\s\S]*?(?=<div class="tgme_widget_message_wrap|$)/g
    const blocks = html.match(msgRegex) || []

    for (const block of blocks.slice(-15).reverse()) { // last 15 posts, newest first
        // Extract text content
        const textMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)

        // Extract photo URL (background-image style)
        const photoMatch = block.match(/background-image:url\(['"]?([^'")]+)['"]?\)/)
        const imageUrl = photoMatch ? photoMatch[1] : null

        // Skip blocks with neither text nor image
        if (!textMatch && !imageUrl) continue

        let content = ''
        if (textMatch) {
            content = textMatch[1]
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '<a href="$1">$2</a>')
                .replace(/<[^>]+>/g, '')
                .trim()
        }

        // Extract datetime
        const timeMatch = block.match(/datetime="([^"]+)"/)
        const dateStr = timeMatch ? timeMatch[1] : null
        const date = dateStr
            ? new Date(dateStr).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
            : ''

        // Extract post link
        const linkMatch = block.match(/href="(https:\/\/t\.me\/gummercraft\/\d+)"/)
        const link = linkMatch ? linkMatch[1] : 'https://t.me/gummercraft'

        // Use first line as title (max 80 chars)
        const firstLine = content ? content.split('\n')[0].trim() : 'GummerCraft'
        const title = firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : (firstLine || 'GummerCraft')

        // Wrap content as HTML paragraphs for display
        const htmlContent = content
            ? '<p>' + content.split('\n').filter(l => l.trim()).join('</p><p>') + '</p>'
            : ''

        // Skip posts that are only emoji/stickers with no real text and no image
        const plainText = content.replace(/[\u{1F300}-\u{1FFFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '').replace(/\s/g, '').trim()
        if (!plainText && !imageUrl) continue

        articles.push({
            title,
            link,
            date,
            author: 'GummerCraft',
            content: htmlContent,
            imageUrl,
            comments: '',
            commentsLink: link
        })
    }

    return articles
}

/**
 * Render all articles as a scrollable feed in newsArticleContentScrollable.
 * @param {Array} articles
 */
function displayAllArticles(articles) {
    const cards = articles.map(a => {
        // Sanitize image URL — allow only http(s) data URIs, block javascript: etc.
        const safeImg = a.imageUrl && /^(https?:|data:image\/)/.test(a.imageUrl)
            ? `<div class="tgPostImg"><img src="${a.imageUrl}" alt="" loading="lazy"></div>`
            : ''
        // Sanitize HTML content from Telegram (strips <script>, event handlers, etc.)
        const safeContent = a.content ? DOMPurify.sanitize(a.content) : ''
        const textHtml = safeContent ? `<div class="tgPostText">${safeContent}</div>` : ''
        // Title and date are plain text — escape via textContent (set after render)
        return `<div class="tgPostCard" data-link="${encodeURIComponent(a.link)}"
                     data-title="${encodeURIComponent(a.title)}"
                     data-date="${encodeURIComponent(a.date)}">
            <div class="tgPostMeta">
                <a class="tgPostLink" href="#"></a>
                <span class="tgPostDate"></span>
            </div>
            ${safeImg}
            ${textHtml}
        </div>`
    }).join('<hr class="tgPostDivider">')

    newsArticleContentScrollable.innerHTML =
        '<div id="newsArticleContentWrapper"><div class="newsArticleSpacerTop"></div>' +
        cards +
        '<div class="newsArticleSpacerBot"></div></div>'

    // Set plain-text fields safely (no XSS via textContent)
    newsArticleContentScrollable.querySelectorAll('.tgPostCard').forEach(card => {
        const link  = decodeURIComponent(card.dataset.link  || '')
        const title = decodeURIComponent(card.dataset.title || '')
        const date  = decodeURIComponent(card.dataset.date  || '')
        const a = card.querySelector('.tgPostLink')
        const s = card.querySelector('.tgPostDate')
        if (a) { a.textContent = title; a.href = link }
        if (s) s.textContent = date
    })

    // Bind image error handlers (CSP-compliant, no inline onerror)
    newsArticleContentScrollable.querySelectorAll('.tgPostImg img').forEach(img => {
        img.addEventListener('error', function() { this.parentElement.style.display = 'none' })
    })

    // Hide old per-article header elements since we show meta inside each card
    if (newsArticleTitle) newsArticleTitle.style.display = 'none'
    if (newsArticleDate) newsArticleDate.style.display = 'none'
    if (newsArticleAuthor) newsArticleAuthor.style.display = 'none'
    if (newsArticleComments) newsArticleComments.style.display = 'none'
    // Hide navigation arrows
    const navLeft  = document.getElementById('newsNavigateLeft')
    const navRight = document.getElementById('newsNavigateRight')
    if (navLeft)  navLeft.style.display  = 'none'
    if (navRight) navRight.style.display = 'none'
    if (newsNavigationStatus) newsNavigationStatus.style.display = 'none'
    // Hide left status column — not needed with card-based feed layout
    const statusCont = document.getElementById('newsStatusContainer')
    if (statusCont) statusCont.style.display = 'none'

    // Add close button (×) if not already present
    if (newsContent && !document.getElementById('newsCloseBtn')) {
        const closeBtn = document.createElement('button')
        closeBtn.id = 'newsCloseBtn'
        closeBtn.textContent = '✕ Закрити'
        closeBtn.addEventListener('click', () => {
            const nb = document.getElementById('newsButton')
            if (nb) nb.click()
        })
        newsContent.appendChild(closeBtn)
    }
}

async function initNews(){
  const newsErrorContainer = document.getElementById('newsErrorContainer')
  try {
    const result = await loadNews()
    newsArr = result.articles || []
    if(newsArr.length > 0){
      displayAllArticles(newsArr)
      if(newsContent) newsContent.style.display = 'flex'
      if(newsErrorContainer) newsErrorContainer.style.display = 'none'
      const newsButtonAlert = document.getElementById('newsButtonAlert')
      if(newsButtonAlert) newsButtonAlert.style.display = ''
      if(typeof loadBanFeed === 'function') loadBanFeed()
    } else {
      if(newsContent) newsContent.style.display = 'none'
      if(newsErrorContainer) newsErrorContainer.style.display = ''
      const newsErrorNone = document.getElementById('newsErrorNone')
      const newsErrorLoading = document.getElementById('newsErrorLoading')
      if(newsErrorLoading) newsErrorLoading.style.display = 'none'
      if(newsErrorNone) newsErrorNone.style.display = ''
    }
  } catch(e) {
    loggerLanding.warn('initNews failed:', e.message)
    if(newsContent) newsContent.style.display = 'none'
    if(newsErrorContainer) newsErrorContainer.style.display = ''
    const newsErrorFailed = document.getElementById('newsErrorFailed')
    const newsErrorLoading = document.getElementById('newsErrorLoading')
    if(newsErrorLoading) newsErrorLoading.style.display = 'none'
    if(newsErrorFailed) newsErrorFailed.style.display = ''
  }
}
window.initNews = initNews

const _newsBtn = document.getElementById('newsButton')
const _newsContainer = document.getElementById('newsContainer')
if(_newsBtn) {
  _newsBtn.addEventListener('click', () => {
    if(!newsActive) {
      if(_newsContainer) _newsContainer.style.top = '0%'
      newsActive = true
      _newsBtn.classList.add('newsActive')
    } else {
      if(_newsContainer) _newsContainer.style.top = '100%'
      newsActive = false
      _newsBtn.classList.remove('newsActive')
    }
  })
}

/* ============================================================
 * Server Dropdown
 * ============================================================ */

const serverDropdownPanel = document.getElementById('serverDropdownPanel')
const serverDropdownList  = document.getElementById('serverDropdownList')

// Make GC logo always clickable
const _sealContainer    = document.getElementById('image_seal_container')
const _sdCloseBtn       = document.getElementById('serverDropdownClose')

if(_sealContainer) {
    _sealContainer.style.cursor = 'pointer'
    _sealContainer.addEventListener('click', async (e) => {
        if(!serverDropdownPanel) return
        if (serverDropdownPanel.classList.contains('sd-open')) {
            serverDropdownPanel.classList.remove('sd-open')
        } else {
            serverDropdownPanel.classList.add('sd-open')
            await refreshServerDropdown()
        }
    })
}

if(_sdCloseBtn) {
    _sdCloseBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        if(serverDropdownPanel) serverDropdownPanel.classList.remove('sd-open')
    })
}

document.addEventListener('click', (e) => {
    if (!serverDropdownPanel || !serverDropdownPanel.classList.contains('sd-open')) return
    const seal = document.getElementById('image_seal_container')
    const outsidePanel = !serverDropdownPanel.contains(e.target)
    const outsideSeal  = !seal || !seal.contains(e.target)
    if (outsidePanel && outsideSeal) {
        serverDropdownPanel.classList.remove('sd-open')
    }
})

async function refreshServerDropdown() {
    if(!serverDropdownList) return
    const distro = await DistroAPI.getDistribution()
    const selectedId = ConfigManager.getSelectedServer()
    serverDropdownList.innerHTML = ''

    for (const serv of distro.servers) {
        const raw = serv.rawServer
        const isSel = raw.id === selectedId

        const row = document.createElement('div')
        row.className = 'sdRow' + (isSel ? ' sdRowActive' : '')
        row.innerHTML = `
            <img class="sdRowIcon" src="assets/images/SealCircle.png"/>
            <div class="sdRowInfo">
                <span class="sdRowName">${raw.name}</span>
                <span class="sdRowAddr">${serv.hostname}:${serv.port}</span>
            </div>
            <span class="sdRowPlayers" id="sdP_${raw.id}">—</span>
        `
        row.addEventListener('click', () => {
            updateSelectedServer(serv)
            serverDropdownPanel.classList.remove('sd-open')
        })
        serverDropdownList.appendChild(row)

        getServerStatus(47, serv.hostname, serv.port).then(s => {
            const el = document.getElementById(`sdP_${raw.id}`)
            if (el) el.textContent = s.players.online + '/' + s.players.max
        }).catch(() => {
            const el = document.getElementById(`sdP_${raw.id}`)
            if (el) el.textContent = 'offline'
        })
    }
}

/* ============================================================
 * Free Play Quick Bar (bottom-left version selector)
 * ============================================================ */

const fpQType          = document.getElementById('fpQType')
const fpQVersion       = document.getElementById('fpQVersion')
const fpQLoaderVersion = document.getElementById('fpQLoaderVersion')
const fpQPlayBtn = document.getElementById('fpQPlayBtn')
const fpQFolderBtn = document.getElementById('fpQFolderBtn')
const fpQStatus = document.getElementById('fpQStatus')
const fpQModpackBtn = document.getElementById('fpQModpackBtn')
const fpQModpackMenu = document.getElementById('fpQModpackMenu')
const fpQModpackList = document.getElementById('fpQModpackList')

function _fpQGetDir() {
    return ConfigManager.getFreePlayDirectory
        ? ConfigManager.getFreePlayDirectory()
        : require('path').join(ConfigManager.getDataDirectory(), 'freeplay')
}
function _fpCFGetDir() {
    return ConfigManager.getCurseForgeModpackDirectory
        ? ConfigManager.getCurseForgeModpackDirectory()
        : require('path').join(ConfigManager.getDataDirectory(), 'curseforge-modpacks')
}

// Перевірити чи профіль встановлений
function fpQIsProfileInstalled(type, mcVersion, loaderVersion) {
    try {
        const VersionManager = require('./assets/js/versionmanager')
        const profileId = VersionManager.buildProfileId(type, mcVersion, loaderVersion)
        const profileDir = require('path').join(_fpQGetDir(), profileId)
        return require('fs-extra').existsSync(require('path').join(profileDir, 'versionData.json'))
    } catch { return false }
}

function fpQSetStatus(msg, isError) {
    if(!fpQStatus) return
    fpQStatus.textContent = msg
    fpQStatus.style.color = isError ? '#ff6b6b' : 'rgba(255,255,255,0.6)'
}

function fpQUpdatePlayButton() {
    const type = fpQType ? fpQType.value : 'vanilla'
    const mcVersion = fpQVersion ? fpQVersion.value : ''
    const loaderVersion = fpQLoaderVersion && fpQLoaderVersion.style.display !== 'none'
        ? fpQLoaderVersion.value : null
    if (!fpQPlayBtn || !mcVersion ||
		mcVersion.startsWith('Завантаження') || mcVersion.startsWith('Помилка')) return
    const installed = fpQIsProfileInstalled(type, mcVersion, loaderVersion)
    if (installed) {
        fpQPlayBtn.innerHTML = '<svg class="fpQBtnIcon" viewBox="0 0 10 12" fill="currentColor"><path d="M0 0 L10 6 L0 12 Z"/></svg> Грати'
        fpQPlayBtn.classList.remove('fpQInstallBtn')
        fpQPlayBtn.title = `Запустити Minecraft ${mcVersion}`
    } else {
        fpQPlayBtn.innerHTML = '<svg class="fpQBtnIcon" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="1" x2="6" y2="8"/><polyline points="2,5 6,9 10,5"/><line x1="1" y1="11" x2="11" y2="11"/></svg> Встановити'
        fpQPlayBtn.classList.add('fpQInstallBtn')
        fpQPlayBtn.title = `Встановити Minecraft ${mcVersion}`
    }
    fpQPlayBtn.disabled = false
    fpQRefreshModpackBtn()
}

function fpQRefreshModpackBtn() {
    if (!fpQModpackBtn) return
    const fsEx = require('fs-extra')
    const pathMod = require('path')
    const fpDir = _fpQGetDir()
    const cfDir = _fpCFGetDir()
    let hasModpacks = false
    // Check Free Play profiles
    try {
        const profilesFile = pathMod.join(fpDir, 'profiles.json')
        if (fsEx.existsSync(profilesFile)) {
            const profiles = JSON.parse(fsEx.readFileSync(profilesFile, 'utf8'))
            hasModpacks = profiles && profiles.length > 0
        }
    } catch { hasModpacks = false }
    // If no Free Play profiles, check CurseForge modpack directory
    if (!hasModpacks) {
        try {
            if (fsEx.existsSync(cfDir)) {
                // Check for profiles.json (imported modpack profiles)
                const cfProfilesFile = pathMod.join(cfDir, 'profiles.json')
                if (fsEx.existsSync(cfProfilesFile)) {
                    const profiles = JSON.parse(fsEx.readFileSync(cfProfilesFile, 'utf8'))
                    hasModpacks = profiles && profiles.length > 0
                }
                // If still no profiles, check for any .zip files (modpack archives)
                if (!hasModpacks) {
                    const files = fsEx.readdirSync(cfDir)
                    const zipFiles = files.filter(f => f.toLowerCase().endsWith('.zip'))
                    hasModpacks = zipFiles.length > 0
                }
            }
        } catch { hasModpacks = false }
    }
    fpQModpackBtn.style.display = hasModpacks ? '' : 'none'
}

function fpQPopulateModpackMenu() {
    if (!fpQModpackList) return
    const VersionManager = require('./assets/js/versionmanager')
    const fsEx = require('fs-extra')
    const pathMod = require('path')
    const fpDir = _fpQGetDir()
    let profiles = []
    try {
        const profilesFile = pathMod.join(fpDir, 'profiles.json')
        if (fsEx.existsSync(profilesFile)) {
            profiles = JSON.parse(fsEx.readFileSync(profilesFile, 'utf8')) || []
        }
    } catch { profiles = [] }

    if (profiles.length === 0) {
        fpQModpackList.innerHTML = '<div class="fpQModpackEmpty">Немає встановлених модпаків</div>'
        return
    }
    fpQModpackList.innerHTML = ''
    profiles.forEach(profile => {
        const row = document.createElement('div')
        row.className = 'fpQModpackRow'
        const typeLabel = profile.type ? profile.type.charAt(0).toUpperCase() + profile.type.slice(1) : 'Vanilla'
        const info = document.createElement('div')
        info.className = 'fpQModpackInfo'
        const nameSpan = document.createElement('span')
        nameSpan.className = 'fpQModpackName'
        nameSpan.textContent = profile.name || profile.id
        const metaSpan = document.createElement('span')
        metaSpan.className = 'fpQModpackMeta'
        metaSpan.textContent = `${typeLabel} · MC ${profile.mcVersion}`
        info.appendChild(nameSpan)
        info.appendChild(metaSpan)
        const playBtn = document.createElement('button')
        playBtn.className = 'fpQModpackPlay'
        playBtn.textContent = '▶'
        playBtn.setAttribute('data-id', profile.id)
        row.appendChild(info)
        row.appendChild(playBtn)
        fpQModpackList.appendChild(row)
    })
    fpQModpackList.querySelectorAll('.fpQModpackPlay').forEach(btn => {
        btn.onclick = async () => {
            const profile = profiles.find(p => p.id === btn.getAttribute('data-id'))
            if (profile && typeof fpLaunchProfile === 'function') {
                fpQModpackMenu.style.display = 'none'
                fpQSetStatus('Запуск модпаку...')
                await fpLaunchProfile(profile, (msg, isErr) => fpQSetStatus(msg, isErr))
            }
        }
    })
}

// Завантажити версії завантажувача для вибраного MC + типу
async function fpQLoadLoaderVersions(mcVersion) {
    const type = fpQType ? fpQType.value : 'vanilla'
    if (type === 'vanilla' || !fpQLoaderVersion) {
        if(fpQLoaderVersion) fpQLoaderVersion.style.display = 'none'
        return
    }
    fpQLoaderVersion.style.display = ''
    fpQLoaderVersion.innerHTML = '<option disabled selected>Завантаження...</option>'
    fpQLoaderVersion.disabled = true
    if(fpQPlayBtn) fpQPlayBtn.disabled = true

    try {
        const VersionManager = require('./assets/js/versionmanager')
        let options = []
        if (type === 'forge') {
            const vers = await VersionManager.fetchForgeVersions(mcVersion)
            if (vers.length === 0) {
                fpQLoaderVersion.innerHTML = '<option disabled selected>Forge не підтримує цю версію</option>'
                fpQLoaderVersion.disabled = false
                return
            }
            options = vers.map(v => ({ value: v.version, label: v.version + (v.latest ? ' ★' : '') }))
        } else if (type === 'fabric') {
            const vers = await VersionManager.fetchFabricLoaderVersions()
            const stable = vers.filter(v => v.stable)
            const src = stable.length > 0 ? stable : vers
            options = src.slice(0, 30).map(v => ({ value: v.version, label: v.version + (v.stable ? ' ✓' : '') }))
        } else if (type === 'neoforge') {
            const vers = await VersionManager.fetchNeoForgeVersionsForMc(mcVersion)
            options = vers.slice(0, 30).map(v => ({ value: v, label: v }))
        } else if (type === 'quilt') {
            const vers = await VersionManager.fetchQuiltLoaderVersions()
            options = vers.slice(0, 30).map(v => ({ value: v.version, label: v.version }))
        }
        fpQLoaderVersion.innerHTML = options.map(o => `<option value="${o.value}">${o.label}</option>`).join('')
        fpQLoaderVersion.disabled = false
    } catch(err) {
        console.error('fpQLoadLoaderVersions error:', err)
        fpQLoaderVersion.innerHTML = '<option disabled selected>Помилка</option>'
        fpQLoaderVersion.disabled = false
    }
    fpQUpdatePlayButton()
}

// Завантажити список MC версій
async function loadFpQVersions() {
    if(!fpQVersion) return
    fpQVersion.innerHTML = '<option disabled selected>Завантаження...</option>'
    fpQVersion.disabled = true
    if(fpQLoaderVersion) { fpQLoaderVersion.style.display = 'none'; fpQLoaderVersion.innerHTML = '' }
    if(fpQPlayBtn) fpQPlayBtn.disabled = true
    fpQSetStatus('')

    try {
        const VersionManager = require('./assets/js/versionmanager')
        const type = fpQType ? fpQType.value : 'vanilla'
        // Для всіх типів — показуємо список MC-версій
        const vanillaVersions = await VersionManager.fetchVanillaVersions()
        const releases = vanillaVersions.filter(v => v.type === 'release')
        fpQVersion.innerHTML = releases.map(v => `<option value="${v.id}">${v.id}</option>`).join('')
        fpQVersion.disabled = false

        // Одразу завантажуємо версії лоадера для вибраної MC версії
        if(fpQVersion.value && type !== 'vanilla') {
            await fpQLoadLoaderVersions(fpQVersion.value)
        }
    } catch(err) {
        console.error('loadFpQVersions error:', err)
        fpQVersion.innerHTML = '<option disabled selected>Помилка завантаження</option>'
        fpQVersion.disabled = false
    }
    fpQUpdatePlayButton()
}

if (fpQType) fpQType.addEventListener('change', async () => {
    await loadFpQVersions()
})
if (fpQVersion) fpQVersion.addEventListener('change', async () => {
    const type = fpQType ? fpQType.value : 'vanilla'
    if (type !== 'vanilla') {
        await fpQLoadLoaderVersions(fpQVersion.value)
    }
    fpQUpdatePlayButton()
})
if (fpQLoaderVersion) fpQLoaderVersion.addEventListener('change', fpQUpdatePlayButton)
loadFpQVersions()

// Кнопка Грати/Встановити — запускає пряму установку/запуск без переходу в налаштування
if (fpQPlayBtn) {
    fpQPlayBtn.addEventListener('click', async () => {
        const type          = fpQType ? fpQType.value : 'vanilla'
        const mcVersion     = fpQVersion ? fpQVersion.value : ''
        const loaderVersion = fpQLoaderVersion && fpQLoaderVersion.style.display !== 'none' && !fpQLoaderVersion.disabled
            ? fpQLoaderVersion.value : null

        if (!mcVersion || fpQVersion.disabled) return
        if (!ConfigManager.getSelectedAccount()) {
            fpQSetStatus('Увійдіть в акаунт перед грою', true)
            return
        }

        fpQPlayBtn.disabled = true
        fpQSetStatus('Підготовка...')

        try {
            const VersionManager = require('./assets/js/versionmanager')
            const fsEx = require('fs-extra')
            const pathMod = require('path')

            const profileId = VersionManager.buildProfileId(type, mcVersion, loaderVersion)
            const profileDir = pathMod.join(_fpQGetDir(), profileId)
            fsEx.ensureDirSync(profileDir)

            const profile = {
                id:            profileId,
                type,
                mcVersion,
                loaderVersion: loaderVersion || null,
                dir:           profileDir
            }

            // Виклик fpLaunchProfile з freeplay.js (global у тому ж renderer)
            if (typeof fpLaunchProfile === 'function') {
                fpQSetStatus('Запуск...')
                await fpLaunchProfile(profile, (msg, isErr) => fpQSetStatus(msg, isErr))
                // Button stays disabled while Minecraft is running;
                // fpLaunchProfile registers proc.on('close', ...) which re-enables it.
                // We update the button state after the game closes naturally.
                fpQSetStatus('Minecraft запущено')
                fpQUpdatePlayButton()
                return   // don't re-enable button here — proc.on('close') does it
            } else {
                // Fallback: перейти в налаштування
                await prepareSettings()
                switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
                    const fpNav = document.getElementById('settingsNavFreePlay')
                    if (fpNav) settingsNavItemListener(fpNav, false)
                })
                fpQSetStatus('')
            }
        } catch(err) {
            fpQSetStatus('Помилка: ' + (err.message || err), true)
            console.error('fpQPlayBtn error:', err)
        }
        fpQPlayBtn.disabled = false
    })
}

// Кнопка відкрити папку Free Play
if (fpQFolderBtn) {
    fpQFolderBtn.addEventListener('click', () => {
        const shell = require('@electron/remote').shell
        const dir = _fpQGetDir()
        require('fs-extra').ensureDirSync(dir)
        shell.openPath(dir)
    })
}

if (fpQModpackBtn) {
    fpQModpackBtn.addEventListener('click', () => {
        if (!fpQModpackMenu) return
        if (fpQModpackMenu.style.display === 'none') {
            fpQPopulateModpackMenu()
            fpQModpackMenu.style.display = 'block'
        } else {
            fpQModpackMenu.style.display = 'none'
        }
    })
}

const fpQModpackBrowseCF = document.getElementById('fpQModpackBrowseCF')
if (fpQModpackBrowseCF) {
    fpQModpackBrowseCF.addEventListener('click', () => {
        if (fpQModpackMenu) fpQModpackMenu.style.display = 'none'
        if (typeof prepareSettings === 'function') {
            prepareSettings().then(() => {
                switchView(getCurrentView(), VIEWS.settings, 400, 400, () => {
                    const cfNav = document.getElementById('settingsNavCurseForge')
                    if (cfNav) settingsNavItemListener(cfNav, false)
                })
            })
        }
    })
}

const fpQModpackOpenFolder = document.getElementById('fpQModpackOpenFolder')
if (fpQModpackOpenFolder) {
    fpQModpackOpenFolder.addEventListener('click', () => {
        const shell = require('@electron/remote').shell
        const dir = _fpCFGetDir()
        require('fs-extra').ensureDirSync(dir)
        shell.openPath(dir)
        if (fpQModpackMenu) fpQModpackMenu.style.display = 'none'
    })
}

document.addEventListener('click', (e) => {
    if (fpQModpackMenu && fpQModpackMenu.style.display !== 'none') {
        if (!fpQModpackMenu.contains(e.target) && fpQModpackBtn && !fpQModpackBtn.contains(e.target)) {
            fpQModpackMenu.style.display = 'none'
        }
    }
})

/* ============================================================
 * GummerBan Widget — останні бани з t.me/gummerban
 * ============================================================ */

async function loadBanFeed() {
  const banWidget = document.getElementById('banWidget')
  const banList = document.getElementById('banWidgetList')
  if (!banWidget || !banList) return

  try {
    const { NEWS_OPCODE } = require('./assets/js/ipcconstants')
    const result = await ipcRenderer.invoke(NEWS_OPCODE.FETCH_NEWS, 'https://t.me/s/gummerban')
    if(!result.success) {
      loggerLanding.warn('GummerBan feed fetch error:', result.error)
      return
    }
    const html = result.data

    // Парсимо повідомлення
    const msgRegex = /<div class="tgme_widget_message_wrap[^"]*"[\s\S]*?(?=<div class="tgme_widget_message_wrap|$)/g
    const blocks = html.match(msgRegex) || []

    const bans = []
    for (const block of blocks.slice(-5).reverse()) {
      const textMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)
      if (!textMatch) continue
      const text = textMatch[1]
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, '')
        .trim()
        .slice(0, 90)
      const timeMatch = block.match(/datetime="([^"]+)"/)
      const date = timeMatch
        ? new Date(timeMatch[1]).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
        : ''
      const linkMatch = block.match(/href="(https:\/\/t\.me\/gummerban\/\d+)"/)
      const link = linkMatch ? linkMatch[1] : 'https://t.me/gummerban'
      if (text) bans.push({ text, date, link })
    }

    if (bans.length === 0) return

    // XSS guard: sanitize text/date from Telegram HTML; validate link domain
    const _esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
    banList.innerHTML = bans.map(b => {
        const safeLink = /^https:\/\/t\.me\//.test(b.link) ? b.link : 'https://t.me/gummerban'
        return `<div class="banItem"><a class="banText" href="${_esc(safeLink)}">${_esc(b.text)}</a><span class="banDate">${_esc(b.date)}</span></div>`
    }).join('')

    banWidget.style.display = 'flex'
  } catch (e) {
    console.warn('GummerBan feed error:', e.message)
  }
}
