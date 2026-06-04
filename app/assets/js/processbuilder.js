const AdmZip                = require('adm-zip')
const child_process         = require('child_process')
const crypto                = require('crypto')
const fs                    = require('fs-extra')
const { LoggerUtil }        = require('helios-core')
const { getMojangOS, isLibraryCompatible, mcVersionAtLeast }  = require('helios-core/common')
const { Type }              = require('helios-distribution-types')
const os                    = require('os')
const path                  = require('path')

const ConfigManager            = require('./configmanager')
const LauncherLog              = require('./launcherlogger')

const logger = LoggerUtil.getLogger('ProcessBuilder')

/**
 * Calculate a safe Xms (initial heap) value from a given Xmx string.
 *
 * Using Xms=Xmx pre-allocates the full heap immediately, which avoids GC
 * resize pauses — but causes an OOM crash at JVM startup if the user set
 * maxRAM higher than currently available free memory.
 *
 * Strategy: Xms = 25% of Xmx, capped between 512 MB and 1 GB.
 * This lets the JVM start even when free RAM is tight, while still leaving
 * room for Minecraft to grow into the full Xmx allocation over time.
 *
 * @param {string} maxRamStr  e.g. '8G', '4096M'
 * @returns {string}          e.g. '1G', '512M'
 */
function _resolveXms(maxRamStr) {
    if (!maxRamStr) return '512M'
    const n = parseFloat(maxRamStr)
    const bytes = maxRamStr.toUpperCase().endsWith('G')
        ? n * 1024 ** 3
        : n * 1024 ** 2
    // 25% of max, clamped [512 MB, 1 GB]
    const xmsBytes = Math.max(512 * 1024 ** 2, Math.min(1024 ** 3, Math.floor(bytes / 4)))
    return xmsBytes >= 1024 ** 3 ? '1G' : `${Math.floor(xmsBytes / (1024 ** 2))}M`
}


/**
 * Only forge and fabric are top level mod loaders.
 * 
 * Forge 1.13+ launch logic is similar to fabrics, for now using usingFabricLoader flag to
 * change minor details when needed.
 * 
 * Rewrite of this module may be needed in the future.
 */
class ProcessBuilder {

    constructor(distroServer, vanillaManifest, modManifest, authUser, launcherVersion){
        this.gameDir = path.join(ConfigManager.getInstanceDirectory(), distroServer.rawServer.id)
        this.commonDir = ConfigManager.getCommonDirectory()
        this.server = distroServer
        this.vanillaManifest = vanillaManifest
        this.modManifest = modManifest
        this.authUser = authUser
        this.launcherVersion = launcherVersion
        this.forgeModListFile = path.join(this.gameDir, 'forgeMods.list') // 1.13+
        this.fmlDir = path.join(this.gameDir, 'forgeModList.json')
        this.llDir = path.join(this.gameDir, 'liteloaderModList.json')
        this.libPath = path.join(this.commonDir, 'libraries')

        this.usingLiteLoader = false
        this.usingFabricLoader = false
        this.llPath = null
    }
    
    /**
     * Sanitize a file path by replacing invalid Windows filename characters.
     * @param {string} path The path to sanitize
     * @returns {string} Sanitized path
     */
    _sanitizePath(path) {
        if (!path || typeof path !== 'string') return path
        // Replace characters that are invalid in Windows filenames
        return path.replace(/[:*?"<>|]/g, '_')
    }

    /**
     * Convienence method to run the functions typically used to build a process.
     */
    build(){
        fs.ensureDirSync(this.gameDir)
        const nativeCacheKey  = `${this.server.rawServer.id}_${this.server.rawServer.minecraftVersion}`
        // Natives live inside the data directory (temp/natives/) — not scattered in %TEMP%
        const nativesRoot     = ConfigManager.getNativesDirectory()
        const tempNativePath  = path.join(nativesRoot, nativeCacheKey)

        // Prune stale native directories from previous server versions
        try {
            if (fs.existsSync(nativesRoot)) {
                for (const entry of fs.readdirSync(nativesRoot)) {
                    if (entry !== nativeCacheKey) fs.removeSync(path.join(nativesRoot, entry))
                }
            }
        } catch(_) { /* non-fatal */ }
        this.setupLiteLoader()
        logger.info('Using liteloader:', this.usingLiteLoader)
        this.usingFabricLoader = this.server.modules.some(mdl => mdl.rawModule.type === Type.Fabric)
        logger.info('Using fabric loader:', this.usingFabricLoader)
        const _modCfg = ConfigManager.getModConfiguration(this.server.rawServer.id)
        const modObj = this.resolveModConfiguration(_modCfg ? _modCfg.mods : {}, this.server.modules)
        
        // Mod list below 1.13
        // Fabric only supports 1.14+
        if(!mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            this.constructJSONModList('forge', modObj.fMods, true)
            if(this.usingLiteLoader){
                this.constructJSONModList('liteloader', modObj.lMods, true)
            }
        }
        
        const uberModArr = modObj.fMods.concat(modObj.lMods)
        let args = this.constructJVMArguments(uberModArr, tempNativePath)

        if(mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            args = args.concat(this.constructModList(modObj.fMods))
        }

        // Sanitize: remove any nulls or non-string values that may survive from
        // rule-conditional manifest entries (Forge/Fabric game args can include objects
        // that bypass the null-filter inside _constructJVMArguments113).
        // child_process.spawn requires every element to be a string.
        args = args.filter(a => typeof a === 'string' && a.length > 0)

        LauncherLog.launchStart(
            this.server.rawServer.id,
            ConfigManager.getJavaExecutable(this.server.rawServer.id),
            ConfigManager.getMaxRAM(this.server.rawServer.id)
        )
        // SECURITY NOTE: Do NOT log full args array (contains access tokens, UUIDs, credentials)
        // typeof guard: constructModList can add non-string entries on some loader versions
        const safeArgs = args.filter(a =>
            typeof a === 'string' && (
                a.startsWith('-X') ||      // JVM memory: -Xmx4G
                a.startsWith('-Djava.') || // safe system props
                a.includes('minecraft')    // main class name
            )
        )
        const _jExec = ConfigManager.getJavaExecutable(this.server.rawServer.id)
        let javaVersion = 'unknown'
        if (_jExec) {
            try {
                javaVersion = require('child_process').spawnSync(
                    _jExec, ['-version'],
                    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 3000 }
                ).stderr?.match(/version "([^"]+)"/)?.[1] || 'unknown'
            } catch(_) { /* java not found or timed out — non-fatal */ }
        }
        LauncherLog.info('ProcessBuilder', `Server: ${this.server.rawServer.id}, Java: ${javaVersion}, RAM: ${safeArgs.find(a => a.startsWith('-Xmx')) || '?'}`)

        const child = child_process.spawn(ConfigManager.getJavaExecutable(this.server.rawServer.id), args, {
            cwd: this.gameDir,
            detached: ConfigManager.getLaunchDetached()
        })

        if(ConfigManager.getLaunchDetached()){
            child.unref()
        }

        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')

        const _startTime = Date.now()
        child.stdout.on('data', (data) => {
            LauncherLog.game('out', data)
            data.trim().split('\n').forEach(x => console.log(`\x1b[32m[Minecraft]\x1b[0m ${x}`))
        })
        child.stderr.on('data', (data) => {
            LauncherLog.game('err', data)
            data.trim().split('\n').forEach(x => console.log(`\x1b[31m[Minecraft]\x1b[0m ${x}`))
        })
        child.on('close', (code, signal) => {
            LauncherLog.launchEnd(this.server.rawServer.id, code, Date.now() - _startTime)
            logger.info('Exited with code', code)
        })

        return child
    }

    /**
     * Get the platform specific classpath separator. On windows, this is a semicolon.
     * On Unix, this is a colon.
     * 
     * @returns {string} The classpath separator for the current operating system.
     */
    static getClasspathSeparator() {
        return process.platform === 'win32' ? ';' : ':'
    }

    /**
     * Determine if an optional mod is enabled from its configuration value. If the
     * configuration value is null, the required object will be used to
     * determine if it is enabled.
     * 
     * A mod is enabled if:
     *   * The configuration is not null and one of the following:
     *     * The configuration is a boolean and true.
     *     * The configuration is an object and its 'value' property is true.
     *   * The configuration is null and one of the following:
     *     * The required object is null.
     *     * The required object's 'def' property is null or true.
     * 
     * @param {Object | boolean} modCfg The mod configuration object.
     * @param {Object} required Optional. The required object from the mod's distro declaration.
     * @returns {boolean} True if the mod is enabled, false otherwise.
     */
    static isModEnabled(modCfg, required = null){
        return modCfg != null ? ((typeof modCfg === 'boolean' && modCfg) || (typeof modCfg === 'object' && (typeof modCfg.value !== 'undefined' ? modCfg.value : true))) : required != null ? required.def : true
    }

    /**
     * Function which performs a preliminary scan of the top level
     * mods. If liteloader is present here, we setup the special liteloader
     * launch options. Note that liteloader is only allowed as a top level
     * mod. It must not be declared as a submodule.
     */
    setupLiteLoader(){
        for(let ll of this.server.modules){
            if(ll.rawModule.type === Type.LiteLoader){
                if(!ll.getRequired().value){
                    const _llCfg = ConfigManager.getModConfiguration(this.server.rawServer.id)
                    const modCfg = _llCfg ? _llCfg.mods : {}
                    if(ProcessBuilder.isModEnabled(modCfg[ll.getVersionlessMavenIdentifier()], ll.getRequired())){
                        if(fs.existsSync(ll.getPath())){
                            this.usingLiteLoader = true
                            this.llPath = ll.getPath()
                        }
                    }
                } else {
                    if(fs.existsSync(ll.getPath())){
                        this.usingLiteLoader = true
                        this.llPath = ll.getPath()
                    }
                }
            }
        }
    }

    /**
     * Resolve an array of all enabled mods. These mods will be constructed into
     * a mod list format and enabled at launch.
     * 
     * @param {Object} modCfg The mod configuration object.
     * @param {Array.<Object>} mdls An array of modules to parse.
     * @returns {{fMods: Array.<Object>, lMods: Array.<Object>}} An object which contains
     * a list of enabled forge mods and litemods.
     */
    resolveModConfiguration(modCfg, mdls){
        let fMods = []
        let lMods = []

        for(let mdl of mdls){
            const type = mdl.rawModule.type
            if(type === Type.ForgeMod || type === Type.LiteMod || type === Type.LiteLoader || type === Type.FabricMod){
                const o = !mdl.getRequired().value
                const e = ProcessBuilder.isModEnabled(modCfg[mdl.getVersionlessMavenIdentifier()], mdl.getRequired())
                if(!o || (o && e)){
                    if(mdl.subModules.length > 0){
                        const _subEntry = modCfg[mdl.getVersionlessMavenIdentifier()]
                        const v = this.resolveModConfiguration(_subEntry && _subEntry.mods ? _subEntry.mods : {}, mdl.subModules)
                        fMods = fMods.concat(v.fMods)
                        lMods = lMods.concat(v.lMods)
                        if(type === Type.LiteLoader){
                            continue
                        }
                    }
                    if(type === Type.ForgeMod || type === Type.FabricMod){
                        fMods.push(mdl)
                    } else {
                        lMods.push(mdl)
                    }
                }
            }
        }

        return {
            fMods,
            lMods
        }
    }

    _lteMinorVersion(version) {
        if(!this.modManifest) return false
        return Number(this.modManifest.id.split('-')[0].split('.')[1]) <= Number(version)
    }

    /**
     * Test to see if this version of forge requires the absolute: prefix
     * on the modListFile repository field.
     */
    _requiresAbsolute(){
        if(!this.modManifest) return false
        try {
            if(this._lteMinorVersion(9)) {
                return false
            }
            const ver = this.modManifest.id.split('-')[2]
            const pts = ver.split('.')
            const min = [14, 23, 3, 2655]
            for(let i=0; i<pts.length; i++){
                const parsed = Number.parseInt(pts[i])
                if(parsed < min[i]){
                    return false
                } else if(parsed > min[i]){
                    return true
                }
            }
        } catch (err) {
            // We know old forge versions follow this format.
            // Error must be caused by newer version.
        }
        
        // Equal or errored
        return true
    }

    /**
     * Construct a mod list json object.
     * 
     * @param {'forge' | 'liteloader'} type The mod list type to construct.
     * @param {Array.<Object>} mods An array of mods to add to the mod list.
     * @param {boolean} save Optional. Whether or not we should save the mod list file.
     */
    constructJSONModList(type, mods, save = false){
        const modList = {
            repositoryRoot: ((type === 'forge' && this._requiresAbsolute()) ? 'absolute:' : '') + path.join(this.gameDir, 'mods')
        }

        const ids = []
        if(type === 'forge'){
            for(let mod of mods){
                ids.push(mod.getExtensionlessMavenIdentifier())
            }
        } else {
            for(let mod of mods){
                ids.push(mod.getMavenIdentifier())
            }
        }
        modList.modRef = ids
        
        if(save){
            const json = JSON.stringify(modList, null, 4)
            fs.writeFileSync(type === 'forge' ? this.fmlDir : this.llDir, json, 'UTF-8')
        }

        return modList
    }

    // /**
    //  * Construct the mod argument list for forge 1.13
    //  * 
    //  * @param {Array.<Object>} mods An array of mods to add to the mod list.
    //  */
    // constructModArguments(mods){
    //     const argStr = mods.map(mod => {
    //         return mod.getExtensionlessMavenIdentifier()
    //     }).join(',')

    //     if(argStr){
    //         return [
    //             '--fml.mavenRoots',
    //             path.join('..', '..', 'common', 'modstore'),
    //             '--fml.mods',
    //             argStr
    //         ]
    //     } else {
    //         return []
    //     }
        
    // }

    /**
     * Construct the mod argument list for forge 1.13 and Fabric
     * 
     * @param {Array.<Object>} mods An array of mods to add to the mod list.
     */
    constructModList(mods) {
        const writeBuffer = mods.map(mod => {
            if(this.usingFabricLoader) {
                return mod.getPath()
            }
            // Forge 1.13+ forgeMods.list format: "maven_coord,absolute:path"
            //
            // If the line contains only "absolute:path" (no comma), Forge tries to parse
            // the whole string as a Maven coordinate and fails → "Failed to find coordinate"
            // warning for every mod in the log. This was not present in v2.5.
            //
            // Correct format: maven_coordinate comes first, then comma, then absolute path.
            // Forge parses the coordinate correctly and loads the mod from the absolute path.
            return mod.getExtensionlessMavenIdentifier() + ',absolute:' + mod.getPath()
        }).join('\n')

        if(writeBuffer) {
            fs.writeFileSync(this.forgeModListFile, writeBuffer, 'UTF-8')
            return this.usingFabricLoader ? [
                '--fabric.addMods',
                `@${this.forgeModListFile}`
            ] : [
                '--fml.mavenRoots',
                path.join(this.commonDir, 'libraries'),
                '--fml.modLists',
                this.forgeModListFile
            ]
        } else {
            return []
        }
    }

    _processAutoConnectArg(args){
        // Auto-connect launches the player directly into the server, skipping
        // the main menu and Multiplayer screen entirely. This is the UX that
        // CurseForge / ATLauncher / Technic / Prism use for server-specific
        // clients: click Play → spawn in the world.
        //
        // Previously gated on BOTH ConfigManager.getAutoConnect() AND
        // server.rawServer.autoconnect=true. That second flag is set by the
        // server admin in distribution.json — and if they forget it, players
        // are stuck typing IPs manually. For a launcher dedicated to a single
        // server pack, "join on launch" is the correct default; the admin
        // only opts OUT by explicitly setting autoconnect=false.
        const playerOptedIn = ConfigManager.getAutoConnect()
        const rawAuto       = this.server.rawServer.autoconnect
        const distroAllows  = rawAuto !== false   // undefined → allow

        if (!playerOptedIn || !distroAllows) return
        if (!this.server.hostname) return         // safety: nothing to connect to

        if (mcVersionAtLeast('1.20', this.server.rawServer.minecraftVersion)) {
            // QuickPlay (1.20+) — official Mojang API for joining a server on launch.
            // Format: --quickPlayMultiplayer host:port (single arg, colon-separated)
            args.push('--quickPlayMultiplayer')
            args.push(`${this.server.hostname}:${this.server.port}`)
        } else {
            // Classic CLI args (1.0–1.19) — same behaviour, older flag names.
            args.push('--server')
            args.push(this.server.hostname)
            args.push('--port')
            args.push(String(this.server.port))   // String(): filter removes numbers
        }
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    constructJVMArguments(mods, tempNativePath){
        if(mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            return this._constructJVMArguments113(mods, tempNativePath)
        } else {
            return this._constructJVMArguments112(mods, tempNativePath)
        }
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * This function is for 1.12 and below.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    _constructJVMArguments112(mods, tempNativePath){

        let args = []

        // Classpath Argument
        args.push('-cp')
        args.push(this.classpathArg(mods, tempNativePath).join(ProcessBuilder.getClasspathSeparator()))

        // Java Arguments
        if(process.platform === 'darwin'){
            args.push('-Xdock:name=GummerCraftLauncher')
            args.push('-Xdock:icon=' + path.join(__dirname, '..', 'images', 'minecraft.icns'))
        }
        const _maxRam112 = ConfigManager.getMaxRAM(this.server.rawServer.id)
        args.push('-Xmx' + _maxRam112)
        args.push('-Xms' + _resolveXms(_maxRam112))
        args = args.concat(ConfigManager.getJVMOptions(this.server.rawServer.id))
        args.push('-Djava.library.path=' + tempNativePath)

        // Main Java Class
        args.push(this.modManifest ? this.modManifest.mainClass : this.vanillaManifest.mainClass)

        // Forge Arguments
        args = args.concat(this._resolveForgeArgs())

        return args
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * This function is for 1.13+
     * 
     * Note: Required Libs https://github.com/MinecraftForge/MinecraftForge/blob/af98088d04186452cb364280340124dfd4766a5c/src/fmllauncher/java/net/minecraftforge/fml/loading/LibraryFinder.java#L82
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    _constructJVMArguments113(mods, tempNativePath){

        if (!this.vanillaManifest || !this.vanillaManifest.arguments) {
            throw new Error('Vanilla manifest is missing or invalid — re-install the client')
        }

        const argDiscovery = /\$\{([^}]+)\}/   // was /\${*(.*)}/ which matched "zero-or-more {" incorrectly

        // JVM Arguments First — Bug 18 fix: shallow copy, never mutate the cached manifest
        let args = [...this.vanillaManifest.arguments.jvm]

        // Debug securejarhandler
        // args.push('-Dbsl.debug=true')

        if(this.modManifest?.arguments?.jvm != null) {
            for(const argEntry of this.modManifest.arguments.jvm) {
                // Forge 1.17+ jvm args are strings; guard against rule-conditional objects
                if(typeof argEntry !== 'string') continue
                args.push(argEntry
                    .replaceAll('${library_directory}', this.libPath)
                    .replaceAll('${classpath_separator}', ProcessBuilder.getClasspathSeparator())
                    .replaceAll('${path_separator}', ProcessBuilder.getClasspathSeparator())
                    .replaceAll('${version_name}', this.modManifest.id)
                )
            }
        }

        //args.push('-Dlog4j.configurationFile=D:\\WesterosCraft\\game\\common\\assets\\log_configs\\client-1.12.xml')

        // Java Arguments
        if(process.platform === 'darwin'){
            args.push('-Xdock:name=GummerCraftLauncher')
            args.push('-Xdock:icon=' + path.join(__dirname, '..', 'images', 'minecraft.icns'))
        }
        const _maxRAM = ConfigManager.getMaxRAM(this.server.rawServer.id)
        args.push('-Xmx' + _maxRAM)
        // Xms = 25% of Xmx, capped [512M, 1G] — lets JVM start even when
        // the user set maxRAM higher than currently free memory (avoids OOM
        // at startup; Java grows into the full Xmx allocation over time).
        args.push('-Xms' + _resolveXms(_maxRAM))
        args = args.concat(ConfigManager.getJVMOptions(this.server.rawServer.id))

        // Custom skin via authlib-injector (prepend as first arg so it's a true Java agent)
        const _skinUrl  = ConfigManager.getSkinUrl()
        const _yggPort  = ConfigManager.getYggdrasilPort()
        if (_skinUrl && _yggPort) {
            const _authlibPath = path.join(this.commonDir, 'authlib-injector.jar')
            if (require('fs-extra').existsSync(_authlibPath)) {
                args.unshift(`-javaagent:${_authlibPath}=http://127.0.0.1:${_yggPort}/`)
            }
        }

        // Main Java Class
        if(this.modManifest) {
            if (!this.modManifest.mainClass) throw new Error('Mod loader manifest missing mainClass')
            args.push(this.modManifest.mainClass)
        } else {
            if (!this.vanillaManifest.mainClass) throw new Error('Vanilla manifest missing mainClass')
            args.push(this.vanillaManifest.mainClass)
        }

        // Vanilla Arguments
        args = args.concat(this.vanillaManifest.arguments.game)

        for(let i=0; i<args.length; i++){
            if(typeof args[i] === 'object' && args[i].rules != null){
                
                let checksum = 0
                for(let rule of args[i].rules){
                    if(rule.os != null){
                        if(rule.os.name === getMojangOS()
                            && (rule.os.version == null || new RegExp(rule.os.version).test(os.release))){
                            if(rule.action === 'allow'){
                                checksum++
                            }
                        } else {
                            if(rule.action === 'disallow'){
                                checksum++
                            }
                        }
                    } else if(rule.features != null){
                        // We don't have many 'features' in the index at the moment.
                        // This should be fine for a while.
                        if(rule.features.has_custom_resolution != null && rule.features.has_custom_resolution === true){
                            if(ConfigManager.getFullscreen()){
                                args[i].value = [
                                    '--fullscreen',
                                    'true'
                                ]
                            }
                            checksum++
                        }
                    }
                }

                // TODO splice not push
                if(checksum === args[i].rules.length){
                    if(typeof args[i].value === 'string'){
                        args[i] = args[i].value
                    } else if(typeof args[i].value === 'object'){
                        //args = args.concat(args[i].value)
                        args.splice(i, 1, ...args[i].value)
                    }

                    // Decrement i to reprocess the resolved value
                    i--
                } else {
                    args[i] = null
                }

            } else if(typeof args[i] === 'string'){
                if(argDiscovery.test(args[i])){
                    const identifier = args[i].match(argDiscovery)[1]
                    let val = null
                    switch(identifier){
                        case 'auth_player_name':
                            val = this.authUser.displayName.trim()
                            break
                        case 'version_name':
                            //val = vanillaManifest.id
                            val = this.server.rawServer.id
                            break
                        case 'game_directory':
                            val = this.gameDir
                            break
                        case 'assets_root':
                            val = path.join(this.commonDir, 'assets')
                            break
                        case 'assets_index_name':
                            val = this.vanillaManifest.assets
                            break
                        case 'auth_uuid':
                            val = this._getAuthUuid()
                            break
                        case 'auth_access_token':
                            val = this.authUser.accessToken
                            break
                        case 'user_type':
                            val = this.authUser.type === 'microsoft' ? 'msa' : (this.authUser.type === 'offline' ? 'legacy' : 'mojang')
                            break
                        case 'version_type':
                            val = this.vanillaManifest.type
                            break
                        case 'resolution_width':
                            val = String(ConfigManager.getGameWidth())   // must be string — filter removes numbers
                            break
                        case 'resolution_height':
                            val = String(ConfigManager.getGameHeight())  // must be string — filter removes numbers
                            break
                        case 'natives_directory':
                            val = args[i].replace(argDiscovery, tempNativePath)
                            break
                        case 'launcher_name':
                            val = args[i].replace(argDiscovery, 'GummerCraft')
                            break
                        case 'launcher_version':
                            val = args[i].replace(argDiscovery, this.launcherVersion)
                            break
                        case 'classpath':
                            val = this.classpathArg(mods, tempNativePath).join(ProcessBuilder.getClasspathSeparator())
                            break
                        // Minecraft 1.19+ Microsoft auth fields — must be handled or
                        // their preceding flags (--clientId, --xuid) get orphaned,
                        // which breaks Minecraft's argument parser on startup.
                        case 'clientid':
                            val = 'GummerCraft'
                            break
                        case 'auth_xuid':
                            // Xbox User ID — available for Microsoft accounts, empty for others
                            val = this.authUser.xuid || this.authUser.uuid || ''
                            break
                        case 'user_properties':
                            // Mojang account properties (now always empty)
                            val = '{}'
                            break
                    }
                    if(val != null){
                        args[i] = val
                    }
                }
            }
        }

        // Autoconnect
        this._processAutoConnectArg(args)

        // Forge Specific Arguments (only when modManifest is present — 1.13+ Forge/Fabric)
        if(this.modManifest?.arguments?.game) {
            args = args.concat(this.modManifest.arguments.game)
        }

        // Filter only null values. Do NOT drop unresolved ${...} placeholders —
        // dropping them leaves orphaned flags (e.g. --clientId without a value)
        // which breaks Minecraft's argument parser. Unknown placeholders are
        // now handled above (clientid, auth_xuid, user_properties).
        args = args.filter(arg => arg != null)

        return args
    }

    /**
     * Resolve the arguments required by forge.
     * 
     * @returns {Array.<string>} An array containing the arguments required by forge.
     */
    _resolveForgeArgs(){
        if(!this.modManifest || !this.modManifest.minecraftArguments) return []
        const mcArgs = this.modManifest.minecraftArguments.split(' ')
        const argDiscovery = /\$\{([^}]+)\}/   // was /\${*(.*)}/ which matched "zero-or-more {" incorrectly

        // Replace the declared variables with their proper values.
        for(let i=0; i<mcArgs.length; ++i){
            if(argDiscovery.test(mcArgs[i])){
                const identifier = mcArgs[i].match(argDiscovery)[1]
                let val = null
                switch(identifier){
                    case 'auth_player_name':
                        val = this.authUser.displayName.trim()
                        break
                    case 'version_name':
                        //val = vanillaManifest.id
                        val = this.server.rawServer.id
                        break
                    case 'game_directory':
                        val = this.gameDir
                        break
                    case 'assets_root':
                        val = path.join(this.commonDir, 'assets')
                        break
                    case 'assets_index_name':
                        val = this.vanillaManifest.assets
                        break
                    case 'auth_uuid':
                        val = this._getAuthUuid()
                        break
                    case 'auth_access_token':
                        val = this.authUser.accessToken
                        break
                    case 'user_type':
                        val = this.authUser.type === 'microsoft' ? 'msa' : (this.authUser.type === 'offline' ? 'legacy' : 'mojang')
                        break
                    case 'user_properties':
                        val = this.authUser.type === 'offline' ? '{}' : '{}'
                        break
                    case 'version_type':
                        val = this.vanillaManifest.type
                        break
                }
                if(val != null){
                    mcArgs[i] = val
                }
            }
        }

        // Autoconnect to the selected server.
        this._processAutoConnectArg(mcArgs)

        // Prepare game resolution
        if(ConfigManager.getFullscreen()){
            mcArgs.push('--fullscreen')
            mcArgs.push(true)
        } else {
            mcArgs.push('--width')
            mcArgs.push(String(ConfigManager.getGameWidth()))    // String() — filter removes numbers
            mcArgs.push('--height')
            mcArgs.push(String(ConfigManager.getGameHeight()))
        }
        
        // Mod List File Argument
        mcArgs.push('--modListFile')
        if(this._lteMinorVersion(9)) {
            mcArgs.push(path.basename(this.fmlDir))
        } else {
            mcArgs.push('absolute:' + this.fmlDir)
        }
        

        // LiteLoader
        if(this.usingLiteLoader){
            mcArgs.push('--modRepo')
            mcArgs.push(this.llDir)

            // Set first arg to liteloader tweak class
            mcArgs.unshift('com.mumfrey.liteloader.launch.LiteLoaderTweaker')
            mcArgs.unshift('--tweakClass')
        }

        return mcArgs
    }

    /**
     * Ensure that the classpath entries all point to jar files.
     * 
     * @param {Array.<String>} list Array of classpath entries.
     */
    _processClassPathList(list) {

        const ext = '.jar'
        const extLen = ext.length
        for(let i=0; i<list.length; i++) {
            const extIndex = list[i].indexOf(ext)
            if(extIndex > -1 && extIndex  !== list[i].length - extLen) {
                list[i] = list[i].substring(0, extIndex + extLen)
            }
        }

    }

    /**
     * Resolve the full classpath argument list for this process. This method will resolve all Mojang-declared
     * libraries as well as the libraries declared by the server. Since mods are permitted to declare libraries,
     * this method requires all enabled mods as an input
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the paths of each library required by this process.
     */
    classpathArg(mods, tempNativePath){
        let cpArgs = []

        // Add the version.jar to the classpath.
        // For Forge 1.17+, Forge's own bootstrap handles it. But for vanilla/Fabric/old Forge we must include it.
        if(this.modManifest == null || this.usingFabricLoader || !mcVersionAtLeast('1.17', this.server.rawServer.minecraftVersion)) {
            const version = this.vanillaManifest.id
            cpArgs.push(path.join(this.commonDir, 'versions', version, version + '.jar'))
        }

        if(this.usingLiteLoader){
            cpArgs.push(this.llPath)
        }

        // Resolve the Mojang declared libraries.
        const mojangLibs = this._resolveMojangLibraries(tempNativePath)

        // Resolve the server declared libraries.
        const servLibs = this._resolveServerLibraries(mods)

        // Merge libraries, server libs with the same
        // maven identifier will override the mojang ones.
        // Ex. 1.7.10 forge overrides mojang's guava with newer version.
        const finalLibs = {...mojangLibs, ...servLibs}

        // For Forge 1.17+, add modManifest libraries to the classpath.
        // BootstrapLauncher scans the classpath and finds the first non-ignored entry
        // (forge-X.Y.Z-universal.jar). Without it, Optional.orElseThrow() at line ~141
        // of BootstrapLauncher throws NoSuchElementException because java.class.path
        // contains no unfiltered entries.
        if(this.modManifest?.libraries && !this.usingFabricLoader
                && mcVersionAtLeast('1.17', this.server.rawServer.minecraftVersion)) {
            for(const lib of this.modManifest.libraries) {
                const artifact = lib.downloads?.artifact
                if(artifact?.path && artifact.path.endsWith('.jar')) {
                    const sanitizedPath = this._sanitizePath(artifact.path)
                    const libFilePath = path.join(this.libPath, sanitizedPath)
                    // Use the full lib.name (including classifier) as the key to avoid
                    // collisions between e.g. universal@jar and client@jar for the same Forge build
                    const versionlessId = lib.name || sanitizedPath
                    // Only add if file exists on disk (downloaded during launch prep)
                    if(fs.existsSync(libFilePath)) {
                        finalLibs[versionlessId] = libFilePath
                    }
                }
            }
        }

        cpArgs = cpArgs.concat(Object.values(finalLibs))

        this._processClassPathList(cpArgs)

        return cpArgs
    }

    /**
     * Resolve the libraries defined by Mojang's version data. This method will also extract
     * native libraries and point to the correct location for its classpath.
     * 
     * TODO - clean up function
     * 
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {{[id: string]: string}} An object containing the paths of each library mojang declares.
     */
    _resolveMojangLibraries(tempNativePath){
        const nativesRegex = /.+:natives-([^-]+)(?:-(.+))?/
        const libs = {}

        const libArr = this.vanillaManifest.libraries
        fs.ensureDirSync(tempNativePath)
        for(let i=0; i<libArr.length; i++){
            const lib = libArr[i]
            if(isLibraryCompatible(lib.rules, lib.natives)){

                // Pre-1.19 has a natives object.
                if(lib.natives != null) {
                    // Extract the native library.
                    const exclusionArr = lib.extract != null ? lib.extract.exclude : ['META-INF/']
                    const artifact = lib.downloads.classifiers[lib.natives[getMojangOS()].replace('${arch}', process.arch.replace('x', ''))]

                    // Location of native zip.
            const to = path.join(this.libPath, this._sanitizePath(artifact.path))

            if (!fs.existsSync(to)) {
                logger.warn(`Native zip missing, skipping: ${to}`)
                continue
            }
            let zip, zipEntries
            try {
                zip = new AdmZip(to)
                zipEntries = zip.getEntries()
            } catch(zipErr) {
                logger.warn(`Corrupt native zip, skipping: ${path.basename(to)} — ${zipErr.message}`)
                continue
            }

            // Unzip the native zip.
            for(let i=0; i<zipEntries.length; i++){
                const fileName = zipEntries[i].entryName

                let shouldExclude = false

                // Exclude noted files.
                exclusionArr.forEach(function(exclusion){
                    if(fileName.indexOf(exclusion) > -1){
                        shouldExclude = true
                    }
                })

                // Extract the file.
                if(!shouldExclude){
                    const sanitizedFileName = this._sanitizePath(fileName)
                    try {
                        fs.writeFileSync(path.join(tempNativePath, sanitizedFileName), zipEntries[i].getData())
                    } catch(writeErr) {
                        logger.warn(`Failed to extract native ${sanitizedFileName}: ${writeErr.message}`)
                    }
                }

            }
        }
        // 1.19+ logic
        else if(lib.name.includes('natives-')) {

            const regexTest = nativesRegex.exec(lib.name)
            if(!regexTest) continue // skip if lib name doesn't match expected natives pattern
            // const os = regexTest[1]
            const arch = regexTest[2]

            if(arch != null && arch != process.arch) {
                continue
            }

            // Extract the native library.
            const exclusionArr = lib.extract != null ? lib.extract.exclude : ['META-INF/', '.git', '.sha1']
            const artifact = lib.downloads.artifact

            // Location of native zip.
            const to = path.join(this.libPath, this._sanitizePath(artifact.path))

            if (!fs.existsSync(to)) {
                logger.warn(`Native zip missing (1.19+), skipping: ${to}`)
                continue
            }
            let zip, zipEntries
            try {
                zip = new AdmZip(to)
                zipEntries = zip.getEntries()
            } catch(zipErr) {
                logger.warn(`Corrupt native zip (1.19+), skipping: ${path.basename(to)} — ${zipErr.message}`)
                continue
            }

                    // Unzip the native zip.
                    for(let i=0; i<zipEntries.length; i++){
                        if(zipEntries[i].isDirectory) {
                            continue
                        }

                        const fileName = zipEntries[i].entryName

                        let shouldExclude = false

                        // Exclude noted files.
                        exclusionArr.forEach(function(exclusion){
                            if(fileName.indexOf(exclusion) > -1){
                                shouldExclude = true
                            }
                        })

                        const extractName = fileName.includes('/') ? fileName.substring(fileName.lastIndexOf('/') + 1) : fileName

                        // Extract the file.
                        if(!shouldExclude){
                            const sanitizedExtractName = this._sanitizePath(extractName)
                            fs.writeFileSync(path.join(tempNativePath, sanitizedExtractName), zipEntries[i].getData())
                        }

                    }
                }
                // No natives
                else {
                    const dlInfo = lib.downloads
                    const artifact = dlInfo.artifact
            const to = path.join(this.libPath, this._sanitizePath(artifact.path))
            const versionIndependentId = lib.name.substring(0, lib.name.lastIndexOf(':'))
                    libs[versionIndependentId] = to
                }
            }
        }

        return libs
    }

    /**
     * Resolve the libraries declared by this server in order to add them to the classpath.
     * This method will also check each enabled mod for libraries, as mods are permitted to
     * declare libraries.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @returns {{[id: string]: string}} An object containing the paths of each library this server requires.
     */
_resolveServerLibraries(mods){
    const mdls = this.server.modules
    let libs = {}

    // Locate Forge/Fabric/Libraries
    for(let mdl of mdls){
        const type = mdl.rawModule.type
        if(type === Type.ForgeHosted){
            // For Forge 1.13+, the ForgeHosted module itself is an installer JAR,
            // NOT a classpath entry. Only add its sub-modules (type=Library).
            // For Forge 1.12 and below, the ForgeHosted JAR contains the actual
            // launch classes and IS a classpath entry.
            if(mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
                if(mdl.subModules.length > 0){
                    const res = this._resolveModuleLibraries(mdl)
                    if(res.length > 0){
                        libs = {...libs, ...res}
                    }
                }
            } else {
                libs[mdl.getVersionlessMavenIdentifier()] = mdl.getPath()
                if(mdl.subModules.length > 0){
                    const res = this._resolveModuleLibraries(mdl)
                    if(res.length > 0){
                        libs = {...libs, ...res}
                    }
                }
            }
        } else if(type === Type.Fabric || type === Type.Library){
            libs[mdl.getVersionlessMavenIdentifier()] = mdl.getPath()
            if(mdl.subModules.length > 0){
                const res = this._resolveModuleLibraries(mdl)
                if(res.length > 0){
                    libs = {...libs, ...res}
                }
            }
        }
    }

    //Check for any libraries in our mod list.
    for(let i=0; i<mods.length; i++){
        if(mods[i].subModules != null && mods[i].subModules.length > 0){  // was sub_modules (snake_case) — always undefined, libs were never resolved
            const res = this._resolveModuleLibraries(mods[i])
            if(res.length > 0){
                libs = {...libs, ...res}
            }
        }
    }

    return libs
}

    /**
     * Recursively resolve the path of each library required by this module.
     * 
     * @param {Object} mdl A module object from the server distro index.
     * @returns {Array.<string>} An array containing the paths of each library this module requires.
     */
    _resolveModuleLibraries(mdl){
        // Guard: subModules may be undefined/null on modules that have no children
        if(!mdl.subModules || mdl.subModules.length === 0){
            return []
        }
        let libs = []
        for(let sm of mdl.subModules){
            if(sm.rawModule.type === Type.Library){
                if(sm.rawModule.classpath ?? true) {
                    const libPath = sm.getPath()
                    // Only add to classpath if the file actually exists on disk.
                    // Missing library = Java classpath error → silent launch failure.
                    if(libPath && fs.existsSync(libPath)) {
                        libs.push(libPath)
                    } else if(libPath) {
                        logger.warn(`Mod library not found on disk, skipping: ${path.basename(libPath)}`)
                    }
                }
            }
            // Recurse into SM's own submodules (not MDL's — that was a bug: checked parent
            // instead of child, causing infinite recursion and crash when sm.subModules is undefined)
            if(sm.subModules && sm.subModules.length > 0){
                const res = this._resolveModuleLibraries(sm)
                if(res.length > 0){
                    libs = libs.concat(res)
                }
            }
        }
        return libs
    }

    /**
 * Get a valid UUID for auth. For offline accounts, generate
 * a Type 3 (name-based) UUID from 'OfflinePlayer:displayName'.
 * @returns {string} A properly formatted UUID.
 */
    _getAuthUuid() {
        if(this.authUser.type === 'offline' && this.authUser.uuid.startsWith('offline:')) {
            const crypto = require('crypto')
            const md5 = crypto.createHash('md5').update('OfflinePlayer:' + this.authUser.displayName).digest()
            md5[6] = (md5[6] & 0x0f) | 0x30
            md5[8] = (md5[8] & 0x3f) | 0x80
            return [
                md5.slice(0, 4).toString('hex'),
                md5.slice(4, 6).toString('hex'),
                md5.slice(6, 8).toString('hex'),
                md5.slice(8, 10).toString('hex'),
                md5.slice(10, 16).toString('hex')
            ].join('-')
        }
        return this.authUser.uuid.trim()
    }
}

module.exports = ProcessBuilder