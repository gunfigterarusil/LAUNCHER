const { ipcRenderer } = require('electron') // Повертаємо як було
const fs              = require('fs-extra')
const os              = require('os')
const path            = require('path')

// Замість contextBridge робимо так:
window.fs = fs
window.path = path
window.authManager = require('./authmanager')
window.configManager = require('./configmanager')

const ConfigManager  = require('./configmanager')
const { DistroAPI }  = require('./distromanager')
const LangLoader     = require('./langloader')
const { LoggerUtil } = require('helios-core')
// eslint-disable-next-line no-unused-vars
const { HeliosDistribution } = require('helios-core/common')

const logger = LoggerUtil.getLogger('Preloader')

logger.info('Loading..')

// Load ConfigManager
ConfigManager.load()

// Ініціалізуємо файловий логер — тепер логи в {dataDirectory}/logs/ (поруч з усіма іншими файлами)
try {
    const LauncherLog = require('./launcherlogger')
    LauncherLog.init(ConfigManager.getDataDirectory())   // ← data dir, not Electron userData
    LauncherLog.info('Preloader', 'Launcher started')
    LauncherLog.info('Preloader', `Data dir: ${ConfigManager.getDataDirectory()}`)
    LauncherLog.info('Preloader', `Instance dir: ${ConfigManager.getInstanceDirectory()}`)
    LauncherLog.info('Preloader', `Launcher storage: ${ConfigManager.getLauncherStorageDirectory()}`)
} catch(e) {
    logger.warn('Failed to init LauncherLog:', e.message)
}

// Yuck!
// TODO Fix this
DistroAPI['commonDir'] = ConfigManager.getCommonDirectory()
DistroAPI['instanceDir'] = ConfigManager.getInstanceDirectory()

// Load Strings
LangLoader.setupLanguage()

/**
 * 
 * @param {HeliosDistribution} data 
 */
function onDistroLoad(data){
    if(data != null){
        
        // Resolve the selected server if its value has yet to be set.
        if(ConfigManager.getSelectedServer() == null || data.getServerById(ConfigManager.getSelectedServer()) == null){
            logger.info('Determining default selected server..')
            ConfigManager.setSelectedServer(data.getMainServer().rawServer.id)
            ConfigManager.save()
        }
    }
    ipcRenderer.send('distributionIndexDone', data != null)
}

// Ensure Distribution is downloaded and cached.
DistroAPI.getDistribution()
    .then(heliosDistro => {
        logger.info('Loaded distribution index.')

        onDistroLoad(heliosDistro)
    })
    .catch(err => {
        logger.info('Failed to load an older version of the distribution index.')
        logger.info('Application cannot run.')
        logger.error(err)

        onDistroLoad(null)
    })

// Natives now live in {dataDirectory}/temp/natives/ — no %TEMP% cleanup needed.
// Stale versions are pruned at launch time by processbuilder.js and freeplay.js.