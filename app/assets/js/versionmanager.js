'use strict'

const fs   = require('fs-extra')
const path = require('path')
const got = require('got')
const { LoggerUtil } = require('helios-core')

const logger = LoggerUtil.getLogger('VersionManager')

const MOJANG_MANIFEST_URL = 'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json'
const FORGE_MAVEN_META_URL = 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml'
const FABRIC_LOADER_URL = 'https://meta.fabricmc.net/v2/versions/loader'
const NEOFORGE_VERSIONS_URL = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge'
const QUILT_LOADER_URL = 'https://meta.quiltmc.org/v3/versions/loader'

// 30 min in-memory: short enough that a launcher left running overnight picks
// up a new MC release the next morning, long enough to avoid hammering Mojang.
const CACHE_TTL = 30 * 60 * 1000

const _cache    = {}
const _inflight = {}

// Persistent cache lets the version list appear INSTANTLY on launcher start
// (no spinner while Mojang's CDN responds). The cache file is a JSON map of
// { key -> { ts, data } } stored in the user's launcher dir.
let _cacheFile = null
let _cacheLoaded = false
function _getCacheFile() {
    if (_cacheFile) return _cacheFile
    try {
        const remote = require('@electron/remote')
        _cacheFile = path.join(remote.app.getPath('userData'), 'version-cache.json')
    } catch (_) {
        // Main process or test harness: fall back to OS temp.
        _cacheFile = path.join(require('os').tmpdir(), 'gummercraft-version-cache.json')
    }
    return _cacheFile
}
function _loadDiskCache() {
    if (_cacheLoaded) return
    _cacheLoaded = true
    try {
        const file = _getCacheFile()
        if (!fs.existsSync(file)) return
        const disk = fs.readJsonSync(file)
        if (disk && typeof disk === 'object') {
            for (const [k, v] of Object.entries(disk)) {
                if (v && typeof v.ts === 'number' && 'data' in v) _cache[k] = v
            }
            logger.info(`Loaded ${Object.keys(disk).length} cached version entries from disk`)
        }
    } catch (e) {
        logger.warn('Failed to load version cache from disk:', e.message)
    }
}
function _saveDiskCache() {
    try {
        const file = _getCacheFile()
        fs.ensureDirSync(path.dirname(file))
        fs.writeJsonSync(file, _cache)
    } catch (e) {
        logger.warn('Failed to save version cache to disk:', e.message)
    }
}

function _isCacheValid(key) {
    _loadDiskCache()
    return _cache[key] && (Date.now() - _cache[key].ts) < CACHE_TTL
}

function _getStaleCache(key) {
    // Returns data even if expired — used to show something instantly while
    // a fresh request runs in the background.
    _loadDiskCache()
    return _cache[key] ? _cache[key].data : null
}

function _storeCache(key, data) {
    _cache[key] = { ts: Date.now(), data }
    _saveDiskCache()
}

/**
 * Force a refresh of all cached version lists. Use this when the player
 * explicitly clicks a "Refresh versions" button.
 */
function clearCache() {
    for (const k of Object.keys(_cache)) delete _cache[k]
    try {
        const file = _getCacheFile()
        if (fs.existsSync(file)) fs.removeSync(file)
    } catch(_) { /* non-fatal */ }
    logger.info('Version cache cleared')
}

async function _fetchWithRetry(url, options, maxRetries = 3) {
    if (_inflight[url]) return _inflight[url]

    const run = (async () => {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const resp = await got(url, options)
                return resp.body
            } catch (err) {
                if (attempt === maxRetries) throw err
                const delay = 1000 * Math.pow(2, attempt - 1)
                logger.warn(`Fetch failed (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms: ${url}`)
                await new Promise(r => setTimeout(r, delay))
            }
        }
    })().finally(() => { delete _inflight[url] })

    _inflight[url] = run
    return run
}

async function _fetch(url) {
    return _fetchWithRetry(url, { responseType: 'json', timeout: { request: 10000 } })
}

async function _fetchText(url) {
    return _fetchWithRetry(url, { timeout: { request: 15000 } })
}

/**
 * Отримати список версій Minecraft від Mojang.
 * @param {boolean} includeSnapshots Включати snapshots
 * @returns {Promise<Array<{id:string, type:string, url:string}>>}
 */
async function fetchVanillaVersions(includeSnapshots = false) {
    const cacheKey = `vanilla_${includeSnapshots}`
    if (_isCacheValid(cacheKey)) {
        return _cache[cacheKey].data
    }

    logger.info('Fetching Vanilla version list...')
    const manifest = await _fetch(MOJANG_MANIFEST_URL)

    const versions = manifest.versions.filter(v => {
        if (v.type === 'release') return true
        if (includeSnapshots && v.type === 'snapshot') return true
        return false
    }).map(v => ({
        id: v.id,
        type: v.type,
        url: v.url,
        releaseTime: v.releaseTime
    }))

    _storeCache(cacheKey, versions)
    return versions
}

/**
 * Порівняти дві версії forge у форматі "X.Y.Z" або "X.Y.Z.W".
 * Повертає від'ємне число якщо a < b, 0 якщо рівні, позитивне якщо a > b.
 */
function _compareForgeVersion(a, b) {
    const pa = a.split('.').map(Number)
    const pb = b.split('.').map(Number)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0)
        if (diff !== 0) return diff
    }
    return 0
}

/**
 * Отримати версії Forge для конкретної версії Minecraft через maven-metadata.xml.
 * @param {string} mcVersion Версія MC (наприклад "1.20.1")
 * @returns {Promise<Array<{version:string, recommended:boolean, latest:boolean}>>}
 */
async function fetchForgeVersions(mcVersion) {
    const cacheKey = `forge_${mcVersion}`
    if (_isCacheValid(cacheKey)) {
        return _cache[cacheKey].data
    }

    logger.info(`Fetching Forge versions for MC ${mcVersion} from maven-metadata.xml...`)
    let result = []

    try {
        const xml = await _fetchText(FORGE_MAVEN_META_URL)
        const re = /<version>([^<]+)<\/version>/g
        const all = []
        let m
        while ((m = re.exec(xml)) !== null) {
            all.push(m[1])
        }
        const prefix = mcVersion + '-'
        const filtered = all
            .filter(v => v.startsWith(prefix))
            .map(v => v.slice(prefix.length))
        // Видаляємо pre-release, rc, але залишаємо стабільні
            .filter(v => {
                const lower = v.toLowerCase()
                return !lower.includes('_pre') && !lower.includes('-pre') && !lower.includes('rc') && !lower.includes('beta') && !lower.includes('alpha')
            })

        // Визначаємо recommended/latest з promotions API (опціонально)
        let recomVer = null
        let latestVer = null
        try {
            const promo = await _fetch('https://maven.minecraftforge.net/api/maven/versions/promotions/net/minecraftforge/forge')
            if (promo && promo.promos) {
                recomVer = promo.promos[mcVersion + '-recommended'] || null
                latestVer = promo.promos[mcVersion + '-latest'] || null
            }
        } catch(e) {
            // Promotions API не критична
        }

        result = filtered.map(version => ({
            version,
            latest: version === latestVer,
            recommended: version === recomVer
        }))

        // Якщо promotions не дала результатів, позначаємо першу версію як latest/recommended
        if (!latestVer && !recomVer && result.length > 0) {
            result[0].latest = true
            result[0].recommended = true
        }
    } catch(e) {
        logger.error('Failed to fetch Forge versions:', e.message)
    }

    _storeCache(cacheKey, result)
    return result
}

/**
 * Отримати стабільні версії Fabric loader.
 * @returns {Promise<Array<{version:string, stable:boolean}>>}
 */
async function fetchFabricLoaderVersions() {
    const cacheKey = 'fabric_loaders'
    if (_isCacheValid(cacheKey)) {
        return _cache[cacheKey].data
    }

    logger.info('Fetching Fabric loader versions...')
    const loaders = await _fetch(FABRIC_LOADER_URL)

    const result = loaders.map(l => ({
        version: l.version,
        stable: l.stable
    }))

    _storeCache(cacheKey, result)
    return result
}

/**
 * Отримати версії NeoForge.
 * @returns {Promise<string[]>}
 */
async function fetchNeoForgeVersions() {
    const cacheKey = 'neoforge'
    if (_isCacheValid(cacheKey)) {
        return _cache[cacheKey].data
    }

    logger.info('Fetching NeoForge versions...')
    const data = await _fetch(NEOFORGE_VERSIONS_URL)

    // Фільтруємо тільки стабільні (без beta/rc/alpha)
    const versions = (data.versions || [])
        .filter(v => !v.includes('beta') && !v.includes('rc') && !v.includes('alpha'))
        .reverse()

    _storeCache(cacheKey, versions)
    return versions
}

/**
 * Отримати версії NeoForge для конкретної версії Minecraft.
 * NeoForge версії мають формат "X.Y.Z" або "1.X.Y.Z"
 * де X.Y = MC major.minor (наприклад 21.4 = MC 1.21.4)
 * @param {string} mcVersion Версія MC (наприклад "1.21.4")
 * @returns {Promise<string[]>}
 */
async function fetchNeoForgeVersionsForMc(mcVersion) {
    const cacheKey = `neoforge_${mcVersion}`
    if (_isCacheValid(cacheKey)) {
        return _cache[cacheKey].data
    }

    logger.info(`Fetching NeoForge versions for MC ${mcVersion}...`)
    const data = await _fetch(NEOFORGE_VERSIONS_URL)

    // Конвертуємо MC версію в NeoForge формат
    // "1.21.4" → "21.4", "1.20.1" → "20.1"
    const mcParts = mcVersion.split('.')
    let neoPrefix = ''
    if (mcParts.length >= 3) {
        neoPrefix = `${mcParts[1]}.${mcParts[2]}` // "21.4"
    } else if (mcParts.length >= 2) {
        neoPrefix = `${mcParts[1]}` // "20"
    }

    const versions = (data.versions || [])
        .filter(v => !v.includes('beta') && !v.includes('rc') && !v.includes('alpha'))
        .filter(v => {
            // Нові версії: "21.4.0", "21.4.1" — префікс "21.4"
            if (v.startsWith(neoPrefix + '.')) return true
            // Старі версії: "1.20.1-47.4.10" — містять MC версію
            if (v.startsWith(mcVersion + '-')) return true
            if (v.startsWith(mcVersion)) return true
            return false
        })
        .reverse()

    _storeCache(cacheKey, versions)
    return versions
}

/**
 * Отримати версії Quilt loader.
 * @returns {Promise<Array<{version:string, stable:boolean}>>}
 */
async function fetchQuiltLoaderVersions() {
    const cacheKey = 'quilt_loaders'
    if (_isCacheValid(cacheKey)) {
        return _cache[cacheKey].data
    }

    logger.info('Fetching Quilt loader versions...')
    const loaders = await _fetch(QUILT_LOADER_URL)

    const result = loaders.map(l => ({
        version: l.version,
        stable: !l.version.includes('beta') && !l.version.includes('rc')
    }))

    _storeCache(cacheKey, result)
    return result
}

/**
 * Сформувати ID профілю для Free Play.
 * @param {string} type Тип (vanilla/forge/fabric/neoforge/quilt)
 * @param {string} mcVersion Версія Minecraft
 * @param {string|null} loaderVersion Версія лоадера (якщо є)
 */
function buildProfileId(type, mcVersion, loaderVersion = null) {
    if (loaderVersion) {
        return `freeplay_${type}_mc${mcVersion}_loader${loaderVersion}`
    }
    return `freeplay_${type}_mc${mcVersion}`
}

/**
 * Отримати версію MC з ID NeoForge (наприклад "21.4.0" → "1.21.4").
 * Обробляє як старі (1.X.Y), так і нові формати (X.Y.Z).
 * @param {string} neoVersion
 * @returns {string}
 */
function neoForgeToMcVersion(neoVersion) {
    const parts = neoVersion.split('.')
    if (parts.length >= 3 && parts[0] === '1') {
        return neoVersion
    }
    if (parts.length >= 2) {
        return `1.${parts[0]}.${parts[1]}`
    }
    return `1.${parts[0]}`
}

/** Download a binary file via Node.js built-in https — no external dependencies */
function _downloadBinary(url, dest) {
    const https = require('https')
    const http  = require('http')
    const { createWriteStream } = require('fs')
    return new Promise((resolve, reject) => {
        const protocol = url.startsWith('https') ? https : http
        protocol.get(url, { headers: { 'User-Agent': 'GummerCraft-Launcher' } }, res => {
            if (res.statusCode === 301 || res.statusCode === 302) {
                // follow redirect
                return _downloadBinary(res.headers.location, dest).then(resolve).catch(reject)
            }
            if (res.statusCode !== 200) {
                return reject(new Error(`HTTP ${res.statusCode} for ${url}`))
            }
            const file = createWriteStream(dest)
            res.pipe(file)
            file.on('finish', () => file.close(resolve))
            file.on('error', reject)
        }).on('error', reject)
    })
}

async function fetchForgeVersionJson(mcVersion, forgeVersion) {
    const versionId    = `${mcVersion}-${forgeVersion}`
    const versionIdNew = `${mcVersion}-${forgeVersion}-${mcVersion}`

    // For Forge < 1.13: client.json was published separately on Maven
    const legacyUrls = [
        `https://maven.minecraftforge.net/net/minecraftforge/forge/${versionIdNew}/forge-${versionIdNew}-client.json`,
        `https://maven.minecraftforge.net/net/minecraftforge/forge/${versionId}/forge-${versionId}-client.json`,
        `https://files.minecraftforge.net/net/minecraftforge/forge/${versionId}/forge-${versionId}-client.json`
    ]

    for (const url of legacyUrls) {
        try {
            const resp = await got(url, {
                headers: { Accept: 'application/json' },
                timeout: { request: 15000 },
                responseType: 'text'
            })
            const trimmed = resp.body.trim()
            if (trimmed.startsWith('<') || trimmed.startsWith('<!DOCTYPE')) continue
            return JSON.parse(trimmed)
        } catch(e) {
            continue
        }
    }

    // Bug 23 fix: For Forge 1.13+ the version JSON lives INSIDE the installer JAR.
    // Download the installer, extract version.json, then delete the temp file.
    logger.info(`Forge client.json not on Maven for ${versionId} — extracting from installer JAR`)
    const os   = require('os')
    const path = require('path')
    const fs   = require('fs-extra')
    const AdmZip = require('adm-zip')

    const installerUrl  = `https://maven.minecraftforge.net/net/minecraftforge/forge/${versionId}/forge-${versionId}-installer.jar`
    const tmpJar = path.join(os.tmpdir(), `forge-installer-${versionId}.jar`)

    try {
        logger.info(`Downloading Forge installer to extract version.json: ${installerUrl}`)
        await fs.ensureDir(path.dirname(tmpJar))
        await _downloadBinary(installerUrl, tmpJar)

        const zip  = new AdmZip(tmpJar)
        const entry = zip.getEntry('version.json')
        if (!entry) throw new Error('version.json not found inside Forge installer JAR')

        const data = JSON.parse(entry.getData().toString('utf8'))
        logger.info(`Extracted version.json from Forge installer for ${versionId}`)
        return data
    } catch(e) {
        logger.error(`Failed to extract Forge version JSON from installer: ${e.message}`)
        throw new Error(`Не вдалося завантажити Forge JSON для ${versionId}: ${e.message}`)
    } finally {
        try { fs.removeSync(tmpJar) } catch(_) {}
    }
}

async function fetchFabricVersionJson(mcVersion, loaderVersion) {
    const url = `https://meta.fabricmc.net/v2/versions/loader/${mcVersion}/${loaderVersion}/profile/json`
    try {
        return await _fetch(url)
    } catch(e) {
        logger.error(`Failed to fetch Fabric version JSON for ${mcVersion}+${loaderVersion}:`, e.message)
        return null
    }
}

async function fetchNeoForgeVersionJson(neoVersion) {
    // NeoForge publishses version JSON on Maven
    const urls = [
        `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoVersion}/neoforge-${neoVersion}-client.json`,
        `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoVersion}/neoforge-${neoVersion}-install.json`,
        `https://maven.neoforged.net/api/maven/artifact/net/neoforged/neoforge/${neoVersion}/json`
    ]

    for (const url of urls) {
        try {
            return await _fetch(url)
        } catch(e) {
            // Спробувати наступний
        }
    }

    logger.error(`Failed to fetch NeoForge version JSON for ${neoVersion}`)
    return null
}

async function fetchQuiltVersionJson(mcVersion, loaderVersion) {
    const url = `https://meta.quiltmc.org/v3/versions/loader/${mcVersion}/${loaderVersion}/profile/json`
    try {
        return await _fetch(url)
    } catch(e) {
        logger.error(`Failed to fetch Quilt version JSON for ${mcVersion}+${loaderVersion}:`, e.message)
        return null
    }
}

async function fetchLoaderVersionJson(type, mcVersion, loaderVersion) {
    switch(type) {
        case 'forge': return await fetchForgeVersionJson(mcVersion, loaderVersion)
        case 'fabric': return await fetchFabricVersionJson(mcVersion, loaderVersion)
        case 'neoforge': return await fetchNeoForgeVersionJson(loaderVersion)
        case 'quilt': return await fetchQuiltVersionJson(mcVersion, loaderVersion)
        default: return null
    }
}

module.exports = {
    fetchVanillaVersions,
    fetchForgeVersions,
    fetchFabricLoaderVersions,
    fetchNeoForgeVersions,
    fetchNeoForgeVersionsForMc,
    fetchQuiltLoaderVersions,
    buildProfileId,
    neoForgeToMcVersion,
    fetchForgeVersionJson,
    fetchFabricVersionJson,
    fetchNeoForgeVersionJson,
    fetchQuiltVersionJson,
    fetchLoaderVersionJson,
    clearCache
}
