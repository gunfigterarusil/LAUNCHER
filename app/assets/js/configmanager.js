const fs   = require('fs-extra')
const { LoggerUtil } = require('helios-core')
const os   = require('os')
const path = require('path')

const logger = LoggerUtil.getLogger('ConfigManager')

const sysRoot = process.env.APPDATA || (process.platform == 'darwin' ? process.env.HOME + '/Library/Application Support' : process.env.HOME)

// Default data root — visible, single location for ALL launcher & game files.
// Stored in the user's home dir so it's easy to find and back up.
// Old default was %APPDATA%\.gummercraft — kept for migration only.
const dataPath = path.join(os.homedir(), 'GummerCraft')
const dataPathLEGACY = path.join(sysRoot, '.gummercraft')

// Electron userData — ONLY used for config.json (the bootstrap config).
// Everything else lives inside getDataDirectory().
const launcherDir = require('@electron/remote').app.getPath('userData')

/**
 * Retrieve the absolute path of the Electron userData directory.
 * Only config.json lives here. All other files live in getDataDirectory().
 *
 * @returns {string} The absolute path of the Electron userData directory.
 */
exports.getLauncherDirectory = function(){
    return launcherDir
}

/**
 * Retrieve the "launcher storage" subdirectory inside the data directory.
 * This is where launcher-specific files live (yggdrasil key, custom skin, etc.)
 * so the user can find everything in one place.
 *
 * @returns {string} {dataDirectory}/launcher
 */
exports.getLauncherStorageDirectory = function(){
    return path.join(exports.getDataDirectory(), 'launcher')
}

/**
 * Get the launcher's data directory. This is where all files related
 * to game launch are installed (common, instances, java, etc).
 * 
 * @returns {string} The absolute path of the launcher's data directory.
 */
exports.getDataDirectory = function(def = false){
    return !def ? config.settings.launcher.dataDirectory : DEFAULT_CONFIG.settings.launcher.dataDirectory
}

/**
 * Set the new data directory.
 * 
 * @param {string} dataDirectory The new data directory.
 */
exports.setDataDirectory = function(dataDirectory){
    config.settings.launcher.dataDirectory = dataDirectory
}

const configPath       = path.join(exports.getLauncherDirectory(), 'config.json')
// Legacy config locations (checked in priority order for migration)
const configPathLEGACY  = path.join(dataPathLEGACY, 'config.json')
const firstLaunch = !fs.existsSync(configPath) && !fs.existsSync(configPathLEGACY)

/**
 * Повертає поточний об'єм вільної оперативної пам'яті в GB (float).
 * Значення динамічне — змінюється залежно від запущених програм.
 * @returns {number} Вільна RAM в GB
 */
exports.getFreeRAMGB = function(){
    return os.freemem() / 1073741824
}

/**
 * Повертає загальний об'єм встановленої оперативної пам'яті в GB (float).
 * @returns {number} Загальна RAM в GB
 */
exports.getTotalRAMGB = function(){
    return os.totalmem() / 1073741824
}

/**
 * Жорстка фізична межа — скільки GB всього встановлено в ПК.
 * Це абсолютний максимум слайдера: гравець може виставити до 100% фізичної RAM.
 * Попередження про нестачу вільної пам'яті показується в UI через getSafeMaxRAM().
 *
 * @returns {number} Загальна RAM системи в цілих GB (≥ 1)
 */
exports.getAbsoluteMaxRAM = function(){
    return Math.max(1, Math.floor(os.totalmem() / 1073741824))
}

/**
 * Рекомендований безпечний максимум — розраховується від ВІЛЬНОЇ пам'яті.
 * Якщо гравець виставив більше цього значення, UI показує попередження про свопінг.
 * Це не жорсткий ліміт — лише підказка.
 *
 * Резервування для ОС + інших програм:
 *   free < 4 GB  → резервуємо 1.5 GB
 *   free < 8 GB  → резервуємо 2.0 GB
 *   free ≥ 8 GB  → резервуємо 2.5 GB
 *
 * @returns {number} Рекомендований максимум в цілих GB (≥ 1)
 */
exports.getSafeMaxRAM = function(){
    const freeMem = os.freemem()
    const freeGB  = freeMem / 1073741824
    let osMarginGB
    if      (freeGB < 4) osMarginGB = 1.5
    else if (freeGB < 8) osMarginGB = 2.0
    else                 osMarginGB = 2.5
    return Math.max(1, Math.floor(freeGB - osMarginGB))
}

exports.getAbsoluteMinRAM = function(ram){
    if(ram?.minimum != null) {
        return Math.min(ram.minimum / 1024, exports.getAbsoluteMaxRAM())
    }
    const mem     = os.totalmem()
    const desired = mem >= (6 * 1073741824) ? 3 : 2
    // absMin must never exceed absMax
    return Math.min(desired, exports.getAbsoluteMaxRAM())
}

function resolveSelectedRAM(ram) {
    if(ram?.recommended != null) {
        // Server recommended value — clamp to what's actually free right now
        const recMB  = ram.recommended
        const maxMB  = exports.getAbsoluteMaxRAM() * 1024
        const safeMB = Math.min(recMB, maxMB)
        return `${safeMB}M`
    }
    // Default: half of currently free RAM, capped to absMax and floored at 512 MB
    const absMax   = exports.getAbsoluteMaxRAM()
    const freeGB   = exports.getFreeRAMGB()
    // Suggest ~50% of free RAM so the OS still has breathing room
    let desiredGB  = Math.floor(freeGB * 0.5)
    desiredGB = Math.min(desiredGB, absMax)
    desiredGB = Math.max(0.5, desiredGB)
    return desiredGB % 1 === 0 ? `${desiredGB}G` : `${Math.round(desiredGB * 1024)}M`
}

/**
 * Three types of values:
 * Static = Explicitly declared.
 * Dynamic = Calculated by a private function.
 * Resolved = Resolved externally, defaults to null.
 */
const DEFAULT_CONFIG = {
    settings: {
        game: {
            resWidth: 1280,
            resHeight: 720,
            fullscreen: false,
            autoConnect: true,
            launchDetached: true
        },
        launcher: {
            allowPrerelease: false,
            dataDirectory: dataPath,
            background: null,
            freePlayDirectory: null,
            instanceDirectory: null,
            curseForgeApiKey: null,
            curseForgeModpackDirectory: null,
            serverInstallStates: {},
            updateProvider: 'generic',
            updateGenericUrl: 'http://149.202.83.15:8089/updates/',
            updateGithubOwner: '',
            updateGithubRepo: '',
            updateGitlabHost: 'https://gitlab.com',
            updateGitlabOwner: '',
            updateGitlabRepo: '',
            updateGitlabToken: '',
            skinUrl: ''
        }
    },
    newsCache: {
        date: null,
        content: null,
        dismissed: false
    },
    clientToken: null,
    selectedServer: null, // Resolved
    selectedAccount: null,
    authenticationDatabase: {},
    modConfigurations: [],
    javaConfig: {}
}

let config = null

// Persistance Utility Functions

/**
 * Save the current configuration to a file.
 */
exports.save = function(){
    // Atomic write: write to .tmp then rename so a crash mid-write never corrupts config.json
    const tmp = configPath + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(config, null, 4), 'UTF-8')
    fs.renameSync(tmp, configPath)
}

/**
 * Load the configuration into memory. If a configuration file exists,
 * that will be read and saved. Otherwise, a default configuration will
 * be generated. Note that "resolved" values default to null and will
 * need to be externally assigned.
 */
exports.load = function(){
    let doLoad = true

    if(!fs.existsSync(configPath)){
        // Create all parent directories.
        fs.ensureDirSync(path.join(configPath, '..'))
        if(fs.existsSync(configPathLEGACY)){
            fs.moveSync(configPathLEGACY, configPath)
        } else {
            doLoad = false
            config = DEFAULT_CONFIG
            exports.save()
        }
    }
    if(doLoad){
        let doValidate = false
        try {
            config = JSON.parse(fs.readFileSync(configPath, 'UTF-8'))
            doValidate = true
        } catch (err){
            logger.error(err)
            logger.info('Configuration file contains malformed JSON or is corrupt.')
            try {
                const backupPath = configPath + '.bak'
                fs.copySync(configPath, backupPath)
                logger.info(`Corrupted config saved to ${backupPath}`)
            } catch (_) {}
            logger.info('Generating a new configuration file.')
            fs.ensureDirSync(path.join(configPath, '..'))
            config = DEFAULT_CONFIG
            exports.save()
        }
        if(doValidate){
            config = validateKeySet(DEFAULT_CONFIG, config)
            exports.save()
        }
    }
    logger.info('Successfully Loaded')

    // ── Data directory migration ──────────────────────────────────────────────
    // If the user's dataDirectory is still the old legacy path (%APPDATA%\.gummercraft)
    // AND the new default path doesn't exist yet, migrate automatically so that
    // all game files move to the new unified location (~/GummerCraft).
    _migrateDataDirectoryIfNeeded()
}

function _migrateDataDirectoryIfNeeded() {
    const currentDir = config.settings.launcher.dataDirectory
    const newDefault = dataPath          // ~/GummerCraft
    const oldDefault = dataPathLEGACY   // %APPDATA%\.gummercraft

    // Only auto-migrate if the user hasn't manually changed their directory
    // and is still on the old default location
    if (currentDir !== oldDefault) return
    if (!fs.existsSync(oldDefault))  return
    if (fs.existsSync(newDefault))   return  // new location already exists — don't overwrite

    try {
        logger.info(`Migrating data directory: ${oldDefault} → ${newDefault}`)
        fs.moveSync(oldDefault, newDefault)
        // Update in-memory config BEFORE save so the path is correct everywhere.
        // If save() throws (disk full, permissions), revert in-memory so the next
        // launch can retry the migration — otherwise the dir is moved but the
        // config still points to the old (now missing) location.
        const prevDir = config.settings.launcher.dataDirectory
        config.settings.launcher.dataDirectory = newDefault
        try {
            exports.save()
        } catch(saveErr) {
            config.settings.launcher.dataDirectory = prevDir
            logger.warn('Migration: save failed, in-memory path reverted:', saveErr.message)
            // Move the directory back so retry is possible
            try { fs.moveSync(newDefault, oldDefault) } catch(_) {}
            return
        }
        logger.info('Data directory migration complete.')
    } catch(err) {
        logger.warn('Could not auto-migrate data directory:', err.message)
        // Non-fatal — user keeps using the old location
    }
}

/**
 * @returns {boolean} Whether or not the manager has been loaded.
 */
exports.isLoaded = function(){
    return config != null
}

/**
 * Validate that the destination object has at least every field
 * present in the source object. Assign a default value otherwise.
 * 
 * @param {Object} srcObj The source object to reference against.
 * @param {Object} destObj The destination object.
 * @returns {Object} A validated destination object.
 */
function validateKeySet(srcObj, destObj){
    if(srcObj == null){
        srcObj = {}
    }
    const validationBlacklist = ['authenticationDatabase', 'javaConfig']
    const keys = Object.keys(srcObj)
    for(let i=0; i<keys.length; i++){
        if(typeof destObj[keys[i]] === 'undefined'){
            destObj[keys[i]] = srcObj[keys[i]]
        } else if(typeof srcObj[keys[i]] === 'object' && srcObj[keys[i]] != null && !(srcObj[keys[i]] instanceof Array) && validationBlacklist.indexOf(keys[i]) === -1){
            destObj[keys[i]] = validateKeySet(srcObj[keys[i]], destObj[keys[i]])
        }
    }
    return destObj
}

/**
 * Check to see if this is the first time the user has launched the
 * application. This is determined by the existance of the data path.
 * 
 * @returns {boolean} True if this is the first launch, otherwise false.
 */
exports.isFirstLaunch = function(){
    return firstLaunch
}

/**
 * Returns the FULL PATH to the natives directory inside the data directory.
 * Natives live in {dataDirectory}/temp/natives/ so the user sees them in
 * one place alongside all other launcher data (not scattered in %TEMP%).
 *
 * @returns {string} Full path to the natives root directory.
 */
exports.getNativesDirectory = function(){
    return path.join(exports.getDataDirectory(), 'temp', 'natives')
}

/** @deprecated Use getNativesDirectory() — kept for backward compatibility */
exports.getTempNativeFolder = function(){
    return 'GCNatives'
}

// System Settings (Unconfigurable on UI)

/**
 * Retrieve the news cache to determine
 * whether or not there is newer news.
 * 
 * @returns {Object} The news cache object.
 */
exports.getNewsCache = function(){
    return config.newsCache
}

/**
 * Set the new news cache object.
 * 
 * @param {Object} newsCache The new news cache object.
 */
exports.setNewsCache = function(newsCache){
    config.newsCache = newsCache
}

/**
 * Set whether or not the news has been dismissed (checked)
 * 
 * @param {boolean} dismissed Whether or not the news has been dismissed (checked).
 */
exports.setNewsCacheDismissed = function(dismissed){
    config.newsCache.dismissed = dismissed
}

/**
 * Retrieve the common directory for shared
 * game files (assets, libraries, etc).
 * 
 * @returns {string} The launcher's common directory.
 */
exports.getCommonDirectory = function(){
    return path.join(exports.getDataDirectory(), 'common')
}

/**
 * Retrieve the instance directory for the per
 * server game directories.
 * 
 * @returns {string} The launcher's instance directory.
 */
exports.getInstanceDirectory = function(){
    const custom = config.settings.launcher.instanceDirectory
    return custom || path.join(exports.getDataDirectory(), 'instances')
}

/**
 * Retrieve the Free Play directory for storing vanilla/modded profiles.
 * Defaults to {dataDirectory}/freeplay if not set.
 *
 * @returns {string} The Free Play directory path.
 */
exports.getFreePlayDirectory = function(){
    const custom = config.settings.launcher.freePlayDirectory
    return custom || path.join(exports.getDataDirectory(), 'freeplay')
}

/**
 * Set the Free Play directory.
 *
 * @param {string} dirPath Absolute path or null to use default.
 */
exports.setFreePlayDirectory = function(dirPath){
    config.settings.launcher.freePlayDirectory = dirPath || null
}

/**
 * Set the instance (server clients) directory.
 *
 * @param {string} dirPath Absolute path or null to use default.
 */
exports.setInstanceDirectory = function(dirPath){
    config.settings.launcher.instanceDirectory = dirPath || null
}

/**
 * Retrieve the CurseForge API key.
 *
 * @returns {string|null} The CurseForge API key, or null if not set.
 */
exports.getCurseForgeApiKey = function(){
    return config.settings.launcher.curseForgeApiKey || null
}

/**
 * Set the CurseForge API key.
 *
 * @param {string|null} key The API key, or null to clear.
 */
exports.setCurseForgeApiKey = function(key){
    config.settings.launcher.curseForgeApiKey = key || null
}

/**
 * Retrieve the CurseForge Modpack directory.
 *
 * @returns {string|null} The directory path or null.
 */
exports.getCurseForgeModpackDirectory = function(){
    return config.settings.launcher.curseForgeModpackDirectory || null
}

/**
 * Set the CurseForge Modpack directory.
 *
 * @param {string|null} dirPath The directory path or null to clear.
 */
exports.setCurseForgeModpackDirectory = function(dirPath){
    config.settings.launcher.curseForgeModpackDirectory = dirPath || null
}

/**
 * Retrieve the launcher's Client Token.
 * There is no default client token.
 * 
 * @returns {string} The launcher's Client Token.
 */
exports.getClientToken = function(){
    return config.clientToken
}

/**
 * Set the launcher's Client Token.
 * 
 * @param {string} clientToken The launcher's new Client Token.
 */
exports.setClientToken = function(clientToken){
    config.clientToken = clientToken
}

/**
 * Retrieve the ID of the selected serverpack.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {string} The ID of the selected serverpack.
 */
exports.getSelectedServer = function(def = false){
    return !def ? config.selectedServer : DEFAULT_CONFIG.selectedServer
}

/**
 * Set the ID of the selected serverpack.
 * 
 * @param {string} serverID The ID of the new selected serverpack.
 */
exports.setSelectedServer = function(serverID){
    config.selectedServer = serverID
}

/**
 * Get an array of each account currently authenticated by the launcher.
 * 
 * @returns {Array.<Object>} An array of each stored authenticated account.
 */
exports.getAuthAccounts = function(){
    return config.authenticationDatabase
}

/**
 * Returns the authenticated account with the given uuid. Value may
 * be null.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @returns {Object} The authenticated account with the given uuid.
 */
exports.getAuthAccount = function(uuid){
    return config.authenticationDatabase[uuid]
}

/**
 * Update the access token of an authenticated mojang account.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The new Access Token.
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.updateMojangAuthAccount = function(uuid, accessToken){
    config.authenticationDatabase[uuid].accessToken = accessToken
    config.authenticationDatabase[uuid].type = 'mojang' // For gradual conversion.
    return config.authenticationDatabase[uuid]
}

/**
 * Adds an authenticated mojang account to the database to be stored.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The accessToken of the authenticated account.
 * @param {string} username The username (usually email) of the authenticated account.
 * @param {string} displayName The in game name of the authenticated account.
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.addMojangAuthAccount = function(uuid, accessToken, username, displayName){
    config.selectedAccount = uuid
    config.authenticationDatabase[uuid] = {
        type: 'mojang',
        accessToken,
        username: username.trim(),
        uuid: uuid.trim(),
        displayName: displayName.trim()
    }
    return config.authenticationDatabase[uuid]
}

/**
 * Update the tokens of an authenticated microsoft account.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The new Access Token.
 * @param {string} msAccessToken The new Microsoft Access Token
 * @param {string} msRefreshToken The new Microsoft Refresh Token
 * @param {date} msExpires The date when the microsoft access token expires
 * @param {date} mcExpires The date when the mojang access token expires
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.updateMicrosoftAuthAccount = function(uuid, accessToken, msAccessToken, msRefreshToken, msExpires, mcExpires) {
    config.authenticationDatabase[uuid].accessToken = accessToken
    config.authenticationDatabase[uuid].expiresAt = mcExpires
    config.authenticationDatabase[uuid].microsoft.access_token = msAccessToken
    config.authenticationDatabase[uuid].microsoft.refresh_token = msRefreshToken
    config.authenticationDatabase[uuid].microsoft.expires_at = msExpires
    return config.authenticationDatabase[uuid]
}

/**
 * Adds an authenticated microsoft account to the database to be stored.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The accessToken of the authenticated account.
 * @param {string} name The in game name of the authenticated account.
 * @param {date} mcExpires The date when the mojang access token expires
 * @param {string} msAccessToken The microsoft access token
 * @param {string} msRefreshToken The microsoft refresh token
 * @param {date} msExpires The date when the microsoft access token expires
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.addMicrosoftAuthAccount = function(uuid, accessToken, name, mcExpires, msAccessToken, msRefreshToken, msExpires) {
    config.selectedAccount = uuid
    config.authenticationDatabase[uuid] = {
        type: 'microsoft',
        accessToken,
        username: name.trim(),
        uuid: uuid.trim(),
        displayName: name.trim(),
        expiresAt: mcExpires,
        microsoft: {
            access_token: msAccessToken,
            refresh_token: msRefreshToken,
            expires_at: msExpires
        }
    }
    return config.authenticationDatabase[uuid]
}

/**
 * Remove an authenticated account from the database. If the account
 * was also the selected account, a new one will be selected. If there
 * are no accounts, the selected account will be null.
 *
 * @param {string} uuid The uuid of the authenticated account.
 *
 * @returns {boolean} True if the account was removed, false if it never existed.
 */
exports.removeAuthAccount = function(uuid){
    if(config.authenticationDatabase[uuid] != null){
        delete config.authenticationDatabase[uuid]
        if(config.selectedAccount === uuid){
            const keys = Object.keys(config.authenticationDatabase)
            if(keys.length > 0){
                config.selectedAccount = keys[0]
            } else {
                config.selectedAccount = null
                config.clientToken = null
            }
        }
        return true
    }
    return false
}

/**
 * Get the currently selected authenticated account.
 * 
 * @returns {Object} The selected authenticated account.
 */
exports.getSelectedAccount = function(){
    let selected = config.authenticationDatabase[config.selectedAccount]
    
    // Якщо вибраного немає, але в базі є акаунти — рятуємо ситуацію
    if(!selected){
        const keys = Object.keys(config.authenticationDatabase)
        if(keys.length > 0){
            config.selectedAccount = keys[0]
            selected = config.authenticationDatabase[config.selectedAccount]
            exports.save() // Запам'ятовуємо цей вибір
        }
    }
    
    return selected
}
/**
 * Set the selected authenticated account.
 * 
 * @param {string} uuid The UUID of the account which is to be set
 * as the selected account.
 * 
 * @returns {Object} The selected authenticated account.
 */
exports.setSelectedAccount = function(uuid){
    const authAcc = config.authenticationDatabase[uuid]
    if(authAcc != null) {
        config.selectedAccount = uuid
        // Зберігаємо вибір акаунта
        exports.save()
    }
    return authAcc
}

/**
 * Get an array of each mod configuration currently stored.
 * 
 * @returns {Array.<Object>} An array of each stored mod configuration.
 */
exports.getModConfigurations = function(){
    return config.modConfigurations
}

/**
 * Set the array of stored mod configurations.
 * 
 * @param {Array.<Object>} configurations An array of mod configurations.
 */
exports.setModConfigurations = function(configurations){
    config.modConfigurations = configurations
}

/**
 * Get the mod configuration for a specific server.
 * 
 * @param {string} serverid The id of the server.
 * @returns {Object} The mod configuration for the given server.
 */
exports.getModConfiguration = function(serverid){
    const cfgs = config.modConfigurations
    for(let i=0; i<cfgs.length; i++){
        if(cfgs[i].id === serverid){
            return cfgs[i]
        }
    }
    return null
}

/**
 * Set the mod configuration for a specific server. This overrides any existing value.
 * 
 * @param {string} serverid The id of the server for the given mod configuration.
 * @param {Object} configuration The mod configuration for the given server.
 */
exports.setModConfiguration = function(serverid, configuration){
    const cfgs = config.modConfigurations
    for(let i=0; i<cfgs.length; i++){
        if(cfgs[i].id === serverid){
            cfgs[i] = configuration
            return
        }
    }
    cfgs.push(configuration)
}

// User Configurable Settings

// Java Settings

function defaultJavaConfig(effectiveJavaOptions, ram) {
    if(effectiveJavaOptions.suggestedMajor > 8) {
        return defaultJavaConfig17(ram)
    } else {
        return defaultJavaConfig8(ram)
    }
}

function defaultJavaConfig8(ram) {
    return {
        minRAM: resolveSelectedRAM(ram),
        maxRAM: resolveSelectedRAM(ram),
        executable: null,
        jvmOptions: [
            // CMS GC — best option for Java 8 (removed in Java 14+)
            '-XX:+UseConcMarkSweepGC',
            // Do the concurrent remark phase with multiple threads — reduces pause time
            '-XX:+CMSParallelRemarkEnabled',
            // Let the JVM calculate young gen size dynamically (not hardcoded -Xmn128M)
            '-XX:-UseAdaptiveSizePolicy',
            // Prevent mods from triggering System.gc() which causes lag spikes
            '-XX:+DisableExplicitGC',
            // Cap metaspace to prevent runaway class-loading from consuming OS RAM
            '-XX:MaxMetaspaceSize=512M',
        ],
    }
}

function defaultJavaConfig17(ram) {
    return {
        minRAM: resolveSelectedRAM(ram),
        maxRAM: resolveSelectedRAM(ram),
        executable: null,
        jvmOptions: [
            '-XX:+UnlockExperimentalVMOptions',
            '-XX:+UseG1GC',
            '-XX:G1NewSizePercent=20',
            '-XX:G1ReservePercent=20',
            '-XX:MaxGCPauseMillis=100',
            '-XX:G1HeapRegionSize=32M',
            '-XX:+UseStringDeduplication',
            '-XX:+DisableExplicitGC',
            '-XX:MaxMetaspaceSize=512M',
            // Обмежуємо off-heap пам'ять щоб Java не виходила за межі виділеного
            '-XX:MaxDirectMemorySize=512M',
            '-XX:ReservedCodeCacheSize=256M',
        ],
    }
}

/**
 * Ensure a java config property is set for the given server.
 * 
 * @param {string} serverid The server id.
 * @param {*} mcVersion The minecraft version of the server.
 */
exports.ensureJavaConfig = function(serverid, effectiveJavaOptions, ram) {
    if(!Object.prototype.hasOwnProperty.call(config.javaConfig, serverid)) {
        config.javaConfig[serverid] = defaultJavaConfig(effectiveJavaOptions, ram)
    }
}

/**
 * Retrieve the minimum amount of memory for JVM initialization. This value
 * contains the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The minimum amount of memory for JVM initialization.
 */
// ── RAM helpers ───────────────────────────────────────────────────────────────
// Parse a RAM string ('4G', '2048M', '4') → megabytes (number).
function _ramToMB(s) {
    if (s == null) return 2048
    const str = String(s).trim().toUpperCase()
    if (str.endsWith('G')) return Math.round(parseFloat(str) * 1024)
    if (str.endsWith('M')) return Math.round(parseFloat(str))
    // Plain number — treat as GB (slider stores GB)
    const n = parseFloat(str)
    return isNaN(n) ? 2048 : Math.round(n * 1024)
}

// Format megabytes → RAM string ('4G', '2048M').
function _mbToRam(mb) {
    if (mb % 1024 === 0 && mb >= 1024) return (mb / 1024) + 'G'
    return mb + 'M'
}
// ─────────────────────────────────────────────────────────────────────────────

exports.getMinRAM = function(serverid){
    // Safe — returns default instead of crashing when javaConfig not yet initialised
    return config.javaConfig[serverid]?.minRAM ?? '512M'
}

exports.setMinRAM = function(serverid, minRAM){
    if (!config.javaConfig[serverid]) return
    // Only hard floor (256 MB) + physical ceiling — user can choose any amount
    const absMaxMB = exports.getAbsoluteMaxRAM() * 1024
    const mb = Math.max(256, Math.min(_ramToMB(minRAM), absMaxMB))
    config.javaConfig[serverid].minRAM = _mbToRam(mb)
}

exports.getMaxRAM = function(serverid){
    // Safe — returns default instead of crashing when javaConfig not yet initialised
    return config.javaConfig[serverid]?.maxRAM ?? '2G'
}

exports.setMaxRAM = function(serverid, maxRAM){
    if (!config.javaConfig[serverid]) return
    // Clamp only to physical RAM ceiling — no "safe margin" restriction.
    // Users can allocate 100% of their RAM if they want to.
    // Warning about exceeding free RAM is shown in UI (populateMemoryStatus).
    const absMaxMB = exports.getAbsoluteMaxRAM() * 1024
    const mb = Math.max(512, Math.min(_ramToMB(maxRAM), absMaxMB))
    config.javaConfig[serverid].maxRAM = _mbToRam(mb)
}

/**
 * Retrieve the path of the Java Executable.
 * 
 * This is a resolved configuration value and defaults to null until externally assigned.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The path of the Java Executable.
 */
exports.getJavaExecutable = function(serverid){
    return config.javaConfig[serverid]?.executable ?? null
}

/**
 * Set the path of the Java Executable.
 * 
 * @param {string} serverid The server id.
 * @param {string} executable The new path of the Java Executable.
 */
exports.setJavaExecutable = function(serverid, executable){
    if (!config.javaConfig[serverid]) return
    config.javaConfig[serverid].executable = executable
}

/**
 * Retrieve the additional arguments for JVM initialization. Required arguments,
 * such as memory allocation, will be dynamically resolved and will not be included
 * in this value.
 * 
 * @param {string} serverid The server id.
 * @returns {Array.<string>} An array of the additional arguments for JVM initialization.
 */
exports.getJVMOptions = function(serverid){
    // Safe — returns [] instead of crashing when javaConfig not yet initialised
    return config.javaConfig[serverid]?.jvmOptions ?? []
}

/**
 * Set the additional arguments for JVM initialization. Required arguments,
 * such as memory allocation, will be dynamically resolved and should not be
 * included in this value.
 * 
 * @param {string} serverid The server id.
 * @param {Array.<string>} jvmOptions An array of the new additional arguments for JVM 
 * initialization.
 */
exports.setJVMOptions = function(serverid, jvmOptions){
    if (!config.javaConfig[serverid]) return
    config.javaConfig[serverid].jvmOptions = jvmOptions
}

// Game Settings

/**
 * Retrieve the width of the game window.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {number} The width of the game window.
 */
exports.getGameWidth = function(def = false){
    return !def ? config.settings.game.resWidth : DEFAULT_CONFIG.settings.game.resWidth
}

/**
 * Set the width of the game window.
 * 
 * @param {number} resWidth The new width of the game window.
 */
exports.setGameWidth = function(resWidth){
    config.settings.game.resWidth = Number.parseInt(resWidth)
}

/**
 * Validate a potential new width value.
 * 
 * @param {number} resWidth The width value to validate.
 * @returns {boolean} Whether or not the value is valid.
 */
exports.validateGameWidth = function(resWidth){
    const nVal = Number.parseInt(resWidth)
    return Number.isInteger(nVal) && nVal >= 0
}

/**
 * Retrieve the height of the game window.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {number} The height of the game window.
 */
exports.getGameHeight = function(def = false){
    return !def ? config.settings.game.resHeight : DEFAULT_CONFIG.settings.game.resHeight
}

/**
 * Set the height of the game window.
 * 
 * @param {number} resHeight The new height of the game window.
 */
exports.setGameHeight = function(resHeight){
    config.settings.game.resHeight = Number.parseInt(resHeight)
}

/**
 * Validate a potential new height value.
 * 
 * @param {number} resHeight The height value to validate.
 * @returns {boolean} Whether or not the value is valid.
 */
exports.validateGameHeight = function(resHeight){
    const nVal = Number.parseInt(resHeight)
    return Number.isInteger(nVal) && nVal >= 0
}

/**
 * Check if the game should be launched in fullscreen mode.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game is set to launch in fullscreen mode.
 */
exports.getFullscreen = function(def = false){
    return !def ? config.settings.game.fullscreen : DEFAULT_CONFIG.settings.game.fullscreen
}

/**
 * Change the status of if the game should be launched in fullscreen mode.
 * 
 * @param {boolean} fullscreen Whether or not the game should launch in fullscreen mode.
 */
exports.setFullscreen = function(fullscreen){
    config.settings.game.fullscreen = fullscreen
}

/**
 * Check if the game should auto connect to servers.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game should auto connect to servers.
 */
exports.getAutoConnect = function(def = false){
    return !def ? config.settings.game.autoConnect : DEFAULT_CONFIG.settings.game.autoConnect
}

/**
 * Change the status of whether or not the game should auto connect to servers.
 * 
 * @param {boolean} autoConnect Whether or not the game should auto connect to servers.
 */
exports.setAutoConnect = function(autoConnect){
    config.settings.game.autoConnect = autoConnect
}

/**
 * Check if the game should launch as a detached process.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game will launch as a detached process.
 */
exports.getLaunchDetached = function(def = false){
    return !def ? config.settings.game.launchDetached : DEFAULT_CONFIG.settings.game.launchDetached
}

/**
 * Change the status of whether or not the game should launch as a detached process.
 * 
 * @param {boolean} launchDetached Whether or not the game should launch as a detached process.
 */
exports.setLaunchDetached = function(launchDetached){
    config.settings.game.launchDetached = launchDetached
}

// Launcher Settings

/**
 * Check if the launcher should download prerelease versions.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the launcher should download prerelease versions.
 */
exports.getAllowPrerelease = function(def = false){
    return !def ? config.settings.launcher.allowPrerelease : DEFAULT_CONFIG.settings.launcher.allowPrerelease
}

/**
 * Change the status of Whether or not the launcher should download prerelease versions.
 * 
 * @param {boolean} launchDetached Whether or not the launcher should download prerelease versions.
 */
exports.setAllowPrerelease = function(allowPrerelease){
    config.settings.launcher.allowPrerelease = allowPrerelease
}

/**
 * Add an offline (cracked) account. Key is 'offline:<username>' —
 * no UUID is assigned since offline accounts are not Mojang/Microsoft.
 *
 * @param {string} username The player nickname.
 * @returns {Object} The created auth account object.
 */
exports.addOfflineAuthAccount = function(username) {
    const key = 'offline:' + username.trim()

    config.selectedAccount = key
    config.authenticationDatabase[key] = {
        type: 'offline',
        accessToken: '0',
        username: username.trim(),
        uuid: key,
        displayName: username.trim()
    }
    return config.authenticationDatabase[key]
}

/**
 * Get the launcher background value ('builtin:N' or absolute path).
 * @returns {string|null}
 */
exports.getLauncherBackground = function(){
    return config.settings.launcher.background ?? null
}

/**
 * Set the launcher background value.
 * @param {string|null} value 'builtin:N' or absolute file path.
 */
exports.setLauncherBackground = function(value){
    config.settings.launcher.background = value
}
/**
 * Видаляє акаунт з бази даних аутентифікації.
 * Поведінка для вибору наступного акаунта — зберігається в об'єднаній версії вище.
 * Цей метод більше не потрібен, оскільки removeAuthAccount вже обробляє все.
 */

/**
 * Get all Microsoft accounts from the authentication database.
 * @returns {Object} Object keyed by uuid of Microsoft accounts.
 */
exports.getMicrosoftAccounts = function(){
    const result = {}
    for(const [uuid, acc] of Object.entries(config.authenticationDatabase)){
        if(acc.type === 'microsoft'){
            result[uuid] = acc
        }
    }
    return result
}

/**
 * Get all Mojang and offline accounts from the authentication database.
 * @returns {Object} Object keyed by uuid of Mojang/offline accounts.
 */
exports.getMojangAccounts = function(){
    const result = {}
    for(const [uuid, acc] of Object.entries(config.authenticationDatabase)){
        if(acc.type === 'mojang' || acc.type === 'offline'){
            result[uuid] = acc
        }
    }
    return result
}

/**
 * Check whether a server's client files have been fully installed.
 * @param {string} serverId The server identifier.
 * @returns {boolean}
 */
exports.isServerInstalled = function(serverId){
    return !!(config.settings.launcher.serverInstallStates || {})[serverId]
}

/**
 * Mark a server as installed (or not installed).
 * @param {string} serverId The server identifier.
 * @param {boolean} installed
 */
exports.setServerInstalled = function(serverId, installed){
    if(!config.settings.launcher.serverInstallStates){
        config.settings.launcher.serverInstallStates = {}
    }
    config.settings.launcher.serverInstallStates[serverId] = installed
}

// ─── Auto-updater source ──────────────────────────────────────────────────────

/**
 * Build the feed-URL config object for electron-updater based on stored settings.
 * @returns {{ provider: string, url?: string, owner?: string, repo?: string,
 *             host?: string, token?: string }}
 */
exports.getUpdateFeedConfig = function(){
    const l = config.settings.launcher
    const provider = l.updateProvider || 'generic'
    if(provider === 'github'){
        return {
            provider: 'github',
            owner: l.updateGithubOwner || '',
            repo:  l.updateGithubRepo  || ''
        }
    }
    if(provider === 'gitlab'){
        const cfg = {
            provider: 'gitlab',
            host:  l.updateGitlabHost  || 'https://gitlab.com',
            owner: l.updateGitlabOwner || '',
            repo:  l.updateGitlabRepo  || ''
        }
        if(l.updateGitlabToken) cfg.token = l.updateGitlabToken
        return cfg
    }
    // generic (default)
    return {
        provider: 'generic',
        url: l.updateGenericUrl || 'http://149.202.83.15:8089/updates/'
    }
}

exports.getUpdateProvider      = function(){ return config.settings.launcher.updateProvider      || 'generic' }
exports.getUpdateGenericUrl    = function(){ return config.settings.launcher.updateGenericUrl    || '' }
exports.getUpdateGithubOwner   = function(){ return config.settings.launcher.updateGithubOwner  || '' }
exports.getUpdateGithubRepo    = function(){ return config.settings.launcher.updateGithubRepo   || '' }
exports.getUpdateGitlabHost    = function(){ return config.settings.launcher.updateGitlabHost   || 'https://gitlab.com' }
exports.getUpdateGitlabOwner   = function(){ return config.settings.launcher.updateGitlabOwner  || '' }
exports.getUpdateGitlabRepo    = function(){ return config.settings.launcher.updateGitlabRepo   || '' }
exports.getUpdateGitlabToken   = function(){ return config.settings.launcher.updateGitlabToken  || '' }

exports.setUpdateProvider      = function(v){ config.settings.launcher.updateProvider      = v }
exports.setUpdateGenericUrl    = function(v){ config.settings.launcher.updateGenericUrl    = v }
exports.setUpdateGithubOwner   = function(v){ config.settings.launcher.updateGithubOwner   = v }
exports.setUpdateGithubRepo    = function(v){ config.settings.launcher.updateGithubRepo    = v }
exports.setUpdateGitlabHost    = function(v){ config.settings.launcher.updateGitlabHost    = v }
exports.setUpdateGitlabOwner   = function(v){ config.settings.launcher.updateGitlabOwner   = v }
exports.setUpdateGitlabRepo    = function(v){ config.settings.launcher.updateGitlabRepo    = v }
exports.setUpdateGitlabToken   = function(v){ config.settings.launcher.updateGitlabToken   = v }

// Skin URL (persisted)
exports.getSkinUrl = function(){ return config.settings.launcher.skinUrl || '' }
exports.setSkinUrl = function(v){ config.settings.launcher.skinUrl = v || '' }

// Yggdrasil port — runtime only, NOT persisted to config.json
let _yggdrasilPort = null
exports.getYggdrasilPort = function(){ return _yggdrasilPort }
exports.setYggdrasilPort = function(port){ _yggdrasilPort = port }

