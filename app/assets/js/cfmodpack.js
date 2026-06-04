/**
 * CurseForge modpack importer.
 *
 * Takes a downloaded CurseForge modpack `.zip` (the kind you get from
 * https://www.curseforge.com/minecraft/modpacks/...) and turns it into a
 * FreePlay profile that the player can launch via the existing
 * `fpLaunchProfile` flow. We deliberately reuse FreePlay's launch
 * infrastructure rather than building a parallel one — the same vanilla
 * download + loader merge + arg construction code that runs for "vanilla
 * 1.20.1" runs for an imported ATM9 modpack.
 *
 * Modpack ZIP layout (CurseForge spec):
 *
 *   modpack.zip
 *   ├── manifest.json          — describes MC version, loader, file list
 *   ├── modlist.html           — human-readable mod list (ignored)
 *   └── overrides/             — files to drop into the game directory
 *       ├── config/
 *       ├── scripts/
 *       ├── resourcepacks/
 *       └── ...
 *
 * manifest.json shape:
 *
 *   {
 *     "minecraft": {
 *       "version": "1.20.1",
 *       "modLoaders": [{ "id": "forge-47.2.0", "primary": true }]
 *     },
 *     "name": "All The Mods 9",
 *     "version": "0.2.60",
 *     "author": "ATMTeam",
 *     "files": [{ "projectID": 238222, "fileID": 4543252, "required": true }, …]
 *   }
 *
 * API-locked mods (mods whose authors disabled third-party API distribution):
 * CurseForge returns `downloadUrl: null` for these. We collect them in
 * `manualDownloads` and surface an overlay so the player can finish the
 * import by clicking "Open in browser" → download by hand → confirm.
 */

'use strict'

const fs           = require('fs-extra')
const path         = require('path')
const crypto       = require('crypto')
const AdmZip       = require('adm-zip')
const got          = require('got')
const stream       = require('stream')
const { promisify } = require('util')
const pipeline     = promisify(stream.pipeline)

const ConfigManager  = require('./configmanager')
const VersionManager = require('./versionmanager')

const CF_BASE = 'https://api.curseforge.com/v1'

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Convert manifest `modLoaders[*].id` (e.g. "forge-47.2.0", "fabric-0.15.6",
 * "neoforge-20.4.196", "quilt-0.20.0") to a FreePlay-compatible
 * { type, loaderVersion } pair.
 */
function _parseModLoaderId(id) {
    if (!id || typeof id !== 'string') return null
    const idx = id.indexOf('-')
    if (idx < 0) return null
    const type = id.slice(0, idx).toLowerCase()
    const ver  = id.slice(idx + 1)
    if (!['forge', 'fabric', 'neoforge', 'quilt'].includes(type)) return null
    return { type, loaderVersion: ver }
}

/**
 * Read the manifest.json embedded in the modpack ZIP.
 * Throws with a clear message if the ZIP isn't a CF modpack.
 */
function parseManifest(zipPath) {
    const zip = new AdmZip(zipPath)
    const entry = zip.getEntry('manifest.json')
    if (!entry) throw new Error('Файл manifest.json не знайдено у .zip — це не CurseForge модпак')
    let manifest
    try {
        manifest = JSON.parse(entry.getData().toString('utf8'))
    } catch (e) {
        throw new Error('manifest.json пошкоджено: ' + e.message)
    }
    if (!manifest.minecraft || !manifest.minecraft.version) {
        throw new Error('manifest.json не містить minecraft.version')
    }
    const primaryLoader = (manifest.minecraft.modLoaders || []).find(l => l.primary) ||
                          (manifest.minecraft.modLoaders || [])[0]
    if (!primaryLoader) throw new Error('manifest.json не вказує жодного modLoader')
    const parsed = _parseModLoaderId(primaryLoader.id)
    if (!parsed) throw new Error('Невідомий формат modLoader.id: ' + primaryLoader.id)

    return {
        mcVersion:     manifest.minecraft.version,
        loaderType:    parsed.type,
        loaderVersion: parsed.loaderVersion,
        name:          manifest.name    || 'Unnamed Modpack',
        version:       manifest.version || '0.0.0',
        author:        manifest.author  || 'Unknown',
        files:         manifest.files   || [],
        rawZip:        zip
    }
}

/**
 * Fetch CurseForge file metadata for every mod listed in manifest.files.
 * Splits the results into:
 *   - downloadable: have a direct CDN url, will go through downloadQueue
 *   - manualDownloads: downloadUrl is null (author disabled API distribution)
 *
 * CF rate-limits its API; we batch via `/v1/mods/files` POST (up to 50 fileIDs
 * per request) instead of N individual GETs.
 */
async function resolveModFiles(files, apiKey, onProgress) {
    if (files.length === 0) return { downloadable: [], manualDownloads: [] }

    // Chunk to 50 file IDs per CF batch call.
    const chunks = []
    for (let i = 0; i < files.length; i += 50) chunks.push(files.slice(i, i + 50))

    const downloadable = []
    const manualDownloads = []
    let processed = 0

    for (const chunk of chunks) {
        const resp = await got.post(`${CF_BASE}/mods/files`, {
            headers: { 'x-api-key': apiKey, 'Accept': 'application/json' },
            json:    { fileIds: chunk.map(f => f.fileID) },
            responseType: 'json',
            timeout: { request: 15000 }
        })
        const data = (resp.body && resp.body.data) || []

        // Build a fileID → ModFile lookup so we don't depend on response order.
        const byId = new Map(data.map(f => [f.id, f]))
        for (const requested of chunk) {
            const f = byId.get(requested.fileID)
            if (!f) {
                // Mod removed from CF, project unavailable, etc. Surface as manual
                // (with a placeholder so the player at least sees something missing).
                manualDownloads.push({
                    projectID: requested.projectID,
                    fileID:    requested.fileID,
                    fileName:  `<missing-${requested.fileID}>.jar`,
                    pageUrl:   `https://www.curseforge.com/projects/${requested.projectID}`,
                    required:  requested.required !== false
                })
                continue
            }
            if (!f.downloadUrl) {
                manualDownloads.push({
                    projectID: requested.projectID,
                    fileID:    f.id,
                    fileName:  f.fileName,
                    pageUrl:   `https://www.curseforge.com/projects/${requested.projectID}/files/${f.id}`,
                    required:  requested.required !== false
                })
            } else {
                const sha1 = (f.hashes || []).find(h => h.algo === 1)
                downloadable.push({
                    url:      f.downloadUrl,
                    fileName: f.fileName,
                    size:     f.fileLength || 0,
                    sha1:     sha1 ? sha1.value : null,
                    required: requested.required !== false
                })
            }
            processed++
            if (onProgress) onProgress(processed, files.length)
        }
    }

    return { downloadable, manualDownloads }
}

/**
 * Stream a single file with progress callback.
 */
function _downloadFile(url, destPath, onProgress) {
    return new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(destPath)
        const dl = got.stream(url, {
            timeout: { request: 0 },
            retry:   { limit: 1 },
            headers: { 'User-Agent': 'GummerCraft-Launcher' }
        })
        dl.on('downloadProgress', p => {
            try { onProgress && onProgress(p.transferred, p.total || 0) } catch(_) {}
        })
        dl.on('error', reject)
        pipeline(dl, ws).then(resolve).catch(reject)
    })
}

function _sha1OfFile(filePath) {
    return new Promise((resolve, reject) => {
        const h  = crypto.createHash('sha1')
        const rs = fs.createReadStream(filePath)
        rs.on('data', c => h.update(c))
        rs.on('end',  () => resolve(h.digest('hex').toLowerCase()))
        rs.on('error', reject)
    })
}

/**
 * Download every mod with a non-null URL into `<profileDir>/mods/`.
 * Reports per-file progress + overall progress through `onProgress(state)`:
 *   state = { current, total, fileName, bytesReceived, bytesTotal }
 */
async function downloadMods(downloadable, profileDir, onProgress) {
    const modsDir = path.join(profileDir, 'mods')
    fs.ensureDirSync(modsDir)

    const CONCURRENCY = 4   // be polite to the CDN, modpacks have hundreds of mods
    const queue = [...downloadable]
    let done = 0
    const errors = []

    async function worker() {
        while (queue.length > 0) {
            const item = queue.shift()
            const dest = path.join(modsDir, item.fileName)

            // Skip already-correct files (resumability for big modpacks).
            if (fs.existsSync(dest) && item.sha1) {
                try {
                    const got = await _sha1OfFile(dest)
                    if (got === item.sha1.toLowerCase()) {
                        done++
                        if (onProgress) onProgress({ current: done, total: downloadable.length, fileName: item.fileName, bytesReceived: item.size, bytesTotal: item.size, skipped: true })
                        continue
                    }
                } catch(_) {}
            }

            try {
                await _downloadFile(item.url, dest, (recv, total) => {
                    if (onProgress) onProgress({ current: done, total: downloadable.length, fileName: item.fileName, bytesReceived: recv, bytesTotal: total })
                })
                if (item.sha1) {
                    const got = await _sha1OfFile(dest)
                    if (got !== item.sha1.toLowerCase()) {
                        try { fs.removeSync(dest) } catch(_) {}
                        throw new Error('SHA1 mismatch')
                    }
                }
                done++
                if (onProgress) onProgress({ current: done, total: downloadable.length, fileName: item.fileName, bytesReceived: item.size, bytesTotal: item.size })
            } catch (e) {
                errors.push({ fileName: item.fileName, error: e.message, required: item.required })
                // If the mod was required, surface the error; optional mods can be skipped.
                if (!item.required) continue
            }
        }
    }

    await Promise.all(Array(Math.min(CONCURRENCY, downloadable.length)).fill(0).map(() => worker()))

    return errors
}

/**
 * Extract the `overrides/` directory from the modpack ZIP into the profile dir.
 * Configs / scripts / KubeJS files / resourcepacks etc. live here.
 */
function extractOverrides(zip, profileDir) {
    const entries = zip.getEntries()
    let extracted = 0
    for (const e of entries) {
        if (!e.entryName.startsWith('overrides/')) continue
        const rel = e.entryName.slice('overrides/'.length)
        if (!rel) continue
        const dest = path.join(profileDir, rel)
        if (e.isDirectory) {
            fs.ensureDirSync(dest)
        } else {
            fs.ensureDirSync(path.dirname(dest))
            fs.writeFileSync(dest, e.getData())
            extracted++
        }
    }
    return extracted
}

/**
 * Save the modpack as a FreePlay profile so it shows up in the quick-bar
 * modpack menu and can be launched via the existing fpLaunchProfile flow.
 *
 * Profile shape MUST match what freeplay.js expects in its profiles.json:
 *   { id, name, type, mcVersion, loaderVersion, dir, installedAt }
 * We add a couple of CF-specific fields (`isCfModpack`, `cfName`) — extra
 * fields are preserved by saveProfiles' JSON round-trip and ignored by the
 * existing launch code.
 */
function saveAsFreePlayProfile(profile) {
    const fpDir = ConfigManager.getFreePlayDirectory
        ? ConfigManager.getFreePlayDirectory()
        : path.join(ConfigManager.getDataDirectory(), 'freeplay')
    fs.ensureDirSync(fpDir)
    const profilesFile = path.join(fpDir, 'profiles.json')

    let profiles = []
    try {
        if (fs.existsSync(profilesFile)) {
            profiles = JSON.parse(fs.readFileSync(profilesFile, 'utf8')) || []
        }
    } catch(_) { profiles = [] }

    // De-duplicate by id (re-import overwrites the old entry).
    profiles = profiles.filter(p => p.id !== profile.id)
    profiles.unshift(profile)
    fs.writeFileSync(profilesFile, JSON.stringify(profiles, null, 2))
}

// ─── Main entry point ─────────────────────────────────────────────────────────

/**
 * Import a CurseForge modpack ZIP. Returns a FreePlay-compatible profile.
 *
 * Usage:
 *   const result = await CfModpack.importModpack(zipPath, {
 *       apiKey,
 *       onStatus: msg => setStatus(msg),
 *       onProgress: pct => setBar(pct),
 *       onManualMods: async (list, ctx) => {
 *           // Show overlay with download links; resolves when player clicks Continue.
 *       }
 *   })
 *
 * `onManualMods` MUST be supplied if you want to handle API-locked mods —
 * otherwise we just log and skip them.
 */
async function importModpack(zipPath, opts = {}) {
    const apiKey = opts.apiKey || ConfigManager.getCurseForgeApiKey()
    if (!apiKey) throw new Error('CurseForge API ключ не вказано (Налаштування → CurseForge)')

    const status = (s) => { try { opts.onStatus && opts.onStatus(s) } catch(_) {} }
    const prog   = (p) => { try { opts.onProgress && opts.onProgress(p) } catch(_) {} }

    status('Читання manifest.json...')
    const manifest = parseManifest(zipPath)

    status(`Резолвлю файли модів (${manifest.files.length})...`)
    prog(5)
    const { downloadable, manualDownloads } = await resolveModFiles(
        manifest.files,
        apiKey,
        (n, total) => prog(5 + Math.floor((n / total) * 15))
    )

    // Build the profile object that fpLaunchProfile expects. id must be unique
    // per modpack — combine loader info with a slug of the modpack name + version.
    const fpDir = ConfigManager.getFreePlayDirectory
        ? ConfigManager.getFreePlayDirectory()
        : path.join(ConfigManager.getDataDirectory(), 'freeplay')
    const slug = (manifest.name + '_' + manifest.version)
        .toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 40)
    const profileId = VersionManager.buildProfileId(
        manifest.loaderType,
        manifest.mcVersion,
        manifest.loaderVersion
    ) + '_cf_' + slug
    const profileDir = path.join(fpDir, profileId)
    fs.ensureDirSync(profileDir)

    // Handle API-locked mods first (before download) — the player needs to be
    // told upfront if some files can only come via the browser. We pause here
    // until they confirm so the import doesn't continue with missing required
    // mods (which would just crash on launch).
    if (manualDownloads.length > 0 && typeof opts.onManualMods === 'function') {
        status(`${manualDownloads.length} модів вимагають ручного завантаження...`)
        const modsDir = path.join(profileDir, 'mods')
        fs.ensureDirSync(modsDir)
        await opts.onManualMods(manualDownloads, { modsDir, modpackName: manifest.name })

        // After the player clicks Continue, verify the manual files exist.
        const missing = manualDownloads.filter(m => m.required && !fs.existsSync(path.join(modsDir, m.fileName)))
        if (missing.length > 0) {
            throw new Error(`Не вистачає ${missing.length} обов'язкових модів. Завантажте їх та повторіть.`)
        }
    } else if (manualDownloads.length > 0) {
        // No UI provided — log and continue. Modpack will probably crash but
        // we don't want to block a CLI-style invocation.
        console.warn('CF importModpack: skipping', manualDownloads.length, 'API-locked mods (no onManualMods handler)')
    }

    status(`Завантаження ${downloadable.length} модів...`)
    prog(20)
    const errors = await downloadMods(downloadable, profileDir, (state) => {
        const downloadProgress = state.total > 0 ? state.current / state.total : 0
        prog(20 + Math.floor(downloadProgress * 65))
        status(`Завантаження модів: ${state.current}/${state.total}` +
               (state.fileName ? ` — ${state.fileName}` : ''))
    })

    if (errors.length > 0) {
        const required = errors.filter(e => e.required)
        if (required.length > 0) {
            throw new Error(`Не вдалося завантажити ${required.length} обов'язкових модів. Перший: ${required[0].fileName} (${required[0].error})`)
        }
        console.warn('CF importModpack: optional mod failures:', errors)
    }

    status('Розпакування overrides (конфіги, скрипти)...')
    prog(90)
    const extracted = extractOverrides(manifest.rawZip, profileDir)
    console.info('CF importModpack: extracted', extracted, 'override files')

    status('Збереження профілю...')
    prog(95)

    const profile = {
        id:            profileId,
        name:          `${manifest.name} ${manifest.version}`,
        type:          manifest.loaderType,
        mcVersion:     manifest.mcVersion,
        loaderVersion: manifest.loaderVersion,
        dir:           profileDir,
        installedAt:   new Date().toISOString(),
        // CF-specific bookkeeping (extra fields are tolerated by freeplay.js).
        isCfModpack:   true,
        cfName:        manifest.name,
        cfVersion:     manifest.version,
        cfAuthor:      manifest.author
    }
    saveAsFreePlayProfile(profile)

    prog(100)
    status(`✓ Модпак "${manifest.name}" встановлено. Натисніть ▶ у меню модпаків.`)
    return profile
}

module.exports = {
    importModpack,
    parseManifest,   // exposed for testing / future "preview before import" UI
    resolveModFiles
}
