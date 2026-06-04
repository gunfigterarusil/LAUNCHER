'use strict'

function fpMcVersionAtLeast(target, actual) {
  const tParts = target.split('.').map(Number)
  const aParts = actual.split('.').map(Number)
  for(let i = 0; i < Math.max(tParts.length, aParts.length); i++) {
    const t = tParts[i] || 0
    const a = aParts[i] || 0
    if(a > t) return true
    if(a < t) return false
  }
  return true
}

function fpSanitizePath(p) {
    if (!p || typeof p !== 'string') return p
    return p.replace(/[:*?"<>|]/g, '_')
}

// Free Play — вільна гра без сервера
// Підтримує: Vanilla, Forge, Fabric, NeoForge, Quilt (повний запуск)

const { MojangIndexProcessor: _fpMojangIndexProcessor, downloadQueue: _fpDownloadQueue } = require('helios-core/dl')
const fs   = require('fs-extra')
const _fpPath = require('path')
const _fpOs   = require('os')
const child_process = require('child_process')
const crypto = require('crypto')
const { javaExecFromRoot: _fpJavaExecFromRoot, discoverBestJvmInstallation: _fpDiscoverBestJvm } = require('helios-core/java')

const fpLogger = LoggerUtil.getLogger('FreePlay')
const VersionManager = require('./assets/js/versionmanager')

// Поточний стан
const fpState = {
    type: 'vanilla',      // loader type
    mcVersion: null,      // selected MC version id
    loaderVersion: null   // selected loader version (for non-vanilla)
}

// All loaded versions cache
let fpAllVersions = []

// Директорія для зберігання Free Play профілів
function getFreePlayDir() {
    return ConfigManager.getFreePlayDirectory
        ? ConfigManager.getFreePlayDirectory()
        : _fpPath.join(ConfigManager.getDataDirectory(), 'freeplay')
}

function getProfilesFile() {
    return _fpPath.join(getFreePlayDir(), 'profiles.json')
}

function loadProfiles() {
    try {
        if (fs.existsSync(getProfilesFile())) {
            return JSON.parse(fs.readFileSync(getProfilesFile(), 'utf8'))
        }
    } catch (e) {
        fpLogger.error('Failed to load Free Play profiles:', e)
    }
    return []
}

function saveProfiles(profiles) {
    fs.ensureDirSync(getFreePlayDir())
    fs.writeFileSync(getProfilesFile(), JSON.stringify(profiles, null, 2))
}

function isProfileInstalled(profileId) {
    return loadProfiles().some(p => p.id === profileId)
}

// --- UI Helpers ---

function fpSetStatus(text, isError = false) {
    const el = document.getElementById('fpStatusText')
    if (!el) return
    el.textContent = text
    el.style.color = isError ? '#e74c3c' : '#aaa'
}

function fpSetPlayButtonState(enabled, text = null) {
    const btn = document.getElementById('fpPlayButton')
    if (!btn) return
    btn.disabled = !enabled
    if (text) btn.textContent = text
}

// --- Version list rendering ---

function fpRenderVersionList(versions, filter = '') {
    const container = document.getElementById('fpVersionList')
    if (!container) return

    const lower = filter.toLowerCase()
    const filtered = filter
        ? versions.filter(v => v.id.toLowerCase().includes(lower))
        : versions

    if (filtered.length === 0) {
        container.innerHTML = '<div class="fpVersionLoading">Версій не знайдено</div>'
        return
    }

    container.innerHTML = ''
    for (const v of filtered) {
        const item = document.createElement('div')
        item.className = 'fpVersionItem'
        if (v.id === fpState.mcVersion) item.classList.add('fpVersionItemActive')
        item.setAttribute('data-id', v.id)

        const badge = v.type === 'snapshot' ? ' <span class="fpVersionBadge fpVersionBadgeSnap">snapshot</span>'
            : v.type === 'old_beta'  ? ' <span class="fpVersionBadge fpVersionBadgeLegacy">legacy</span>'
                : v.type === 'old_alpha' ? ' <span class="fpVersionBadge fpVersionBadgeLegacy">alpha</span>'
                    : ''
        const idSpan = document.createElement('span')
        idSpan.className = 'fpVersionItemId'
        idSpan.textContent = v.id
        item.appendChild(idSpan)
        if (badge) item.insertAdjacentHTML('beforeend', badge)

        item.addEventListener('click', () => {
            fpState.mcVersion = v.id
            // Update active class
            container.querySelectorAll('.fpVersionItem').forEach(el => el.classList.remove('fpVersionItemActive'))
            item.classList.add('fpVersionItemActive')
            onMcVersionChanged()
        })
        container.appendChild(item)
    }
}

function fpRenderProfilesList() {
    const container = document.getElementById('fpProfilesList')
    if (!container) return

    const profiles = loadProfiles()

    if (profiles.length === 0) {
        container.innerHTML = '<span class="fpEmptyNote">Немає встановлених профілів</span>'
        return
    }

    container.innerHTML = ''
    profiles.forEach(profile => {
        const row = document.createElement('div')
        row.classList.add('fpProfileRow')

        const infoDiv = document.createElement('div')
        infoDiv.className = 'fpProfileInfo'
        const nameSpan = document.createElement('span')
        nameSpan.className = 'fpProfileName'
        nameSpan.textContent = profile.name
        const metaSpan = document.createElement('span')
        metaSpan.className = 'fpProfileMeta'
        metaSpan.textContent = `${profile.type} · MC ${profile.mcVersion}`
        infoDiv.appendChild(nameSpan)
        infoDiv.appendChild(metaSpan)

        const actionsDiv = document.createElement('div')
        actionsDiv.className = 'fpProfileActions'
        const playBtn = document.createElement('button')
        playBtn.className = 'fpProfilePlay'
        playBtn.setAttribute('data-id', profile.id)
        playBtn.textContent = 'Грати'
        const deleteBtn = document.createElement('button')
        deleteBtn.className = 'fpProfileDelete'
        deleteBtn.setAttribute('data-id', profile.id)
        deleteBtn.textContent = '✕'
        actionsDiv.appendChild(playBtn)
        actionsDiv.appendChild(deleteBtn)

        row.appendChild(infoDiv)
        row.appendChild(actionsDiv)
        container.appendChild(row)
    })

    container.querySelectorAll('.fpProfilePlay').forEach(btn => {
        btn.onclick = () => {
            const profile = loadProfiles().find(p => p.id === btn.getAttribute('data-id'))
            if (profile) fpLaunchProfile(profile)
        }
    })

    container.querySelectorAll('.fpProfileDelete').forEach(btn => {
        btn.onclick = () => fpDeleteProfile(btn.getAttribute('data-id'))
    })
}

function fpDeleteProfile(profileId) {
    saveProfiles(loadProfiles().filter(p => p.id !== profileId))
    fpRenderProfilesList()
}

// --- Завантаження версій ---

async function fpLoadMcVersions() {
    const container = document.getElementById('fpVersionList')
    if (container) container.innerHTML = '<div class="fpVersionLoading">Завантаження версій...</div>'
    fpSetPlayButtonState(false)
    fpState.mcVersion = null

    try {
        const includeSnapshots = document.getElementById('fpSnapshotToggle')?.checked || false
        // Always load all vanilla versions (releases + optionally snapshots)
        const versions = await VersionManager.fetchVanillaVersions(includeSnapshots)
        fpAllVersions = versions
        const searchVal = document.getElementById('fpVersionSearch')?.value || ''
        fpRenderVersionList(fpAllVersions, searchVal)
        fpSetStatus('')
    } catch (e) {
        fpLogger.error('Failed to load versions:', e)
        if (container) container.innerHTML = '<div class="fpVersionLoading" style="color:#e74c3c">Помилка завантаження. Перевірте інтернет.</div>'
        fpSetPlayButtonState(false)
    }
}

async function onMcVersionChanged() {
    const loaderVersionRow = document.getElementById('fpLoaderVersionRow')
    if (!loaderVersionRow) {
        refreshPlayButton()
        return
    }

    if (fpState.type === 'vanilla') {
        loaderVersionRow.style.display = 'none'
        fpState.loaderVersion = null
        refreshPlayButton()
        return
    }

    loaderVersionRow.style.display = 'flex'
    const lSel = document.getElementById('fpLoaderVersionSelect')
    if (lSel) {
        lSel.innerHTML = '<option disabled selected>Завантаження...</option>'
        lSel.disabled = true
    }
    fpSetPlayButtonState(false)

    try {
        let options = []

        if (fpState.type === 'forge') {
            if (!fpState.mcVersion) { refreshPlayButton(); return }
            const forgeVersions = await VersionManager.fetchForgeVersions(fpState.mcVersion)
            if (forgeVersions.length === 0) {
                if (lSel) { lSel.innerHTML = '<option disabled selected>Forge недоступний для цієї версії</option>'; lSel.disabled = false }
                fpSetPlayButtonState(false)
                return
            }
            options = forgeVersions.map(v => ({
                value: v.version,
                label: v.version + (v.recommended ? ' ★' : v.latest ? ' (latest)' : '')
            }))

        } else if (fpState.type === 'fabric') {
            const fabricVersions = await VersionManager.fetchFabricLoaderVersions()
            const stable = fabricVersions.filter(v => v.stable)
            const src = stable.length > 0 ? stable : fabricVersions
            options = src.map(v => ({ value: v.version, label: v.version + (v.stable ? ' (stable)' : '') }))

        } else if (fpState.type === 'neoforge') {
            const neoVersions = await VersionManager.fetchNeoForgeVersionsForMc(fpState.mcVersion)
            options = neoVersions.map(v => ({ value: v, label: v }))

        } else if (fpState.type === 'quilt') {
            const quiltVersions = await VersionManager.fetchQuiltLoaderVersions()
            options = quiltVersions.map(v => ({ value: v.version, label: v.version }))
        }

        if (lSel) {
            lSel.innerHTML = options.map(o => `<option value="${o.value}">${o.label}</option>`).join('')
            lSel.disabled = false
            fpState.loaderVersion = options[0]?.value || null
        }

        refreshPlayButton()
    } catch (e) {
        fpLogger.error('Failed to load loader versions:', e)
        if (lSel) { lSel.innerHTML = '<option disabled selected>Помилка завантаження</option>'; lSel.disabled = false }
        fpSetPlayButtonState(false)
    }
}

function refreshPlayButton() {
    if (!fpState.mcVersion) {
        fpSetPlayButtonState(false, 'Оберіть версію')
        return
    }
    const profileId = VersionManager.buildProfileId(fpState.type, fpState.mcVersion, fpState.loaderVersion)
    const installed = isProfileInstalled(profileId)
    fpSetPlayButtonState(true, installed ? 'Грати' : 'Встановити та грати')
}

// --- Запуск ---

async function fpOnPlayClick() {
    if (!fpState.mcVersion) return
    const profileId = VersionManager.buildProfileId(fpState.type, fpState.mcVersion, fpState.loaderVersion)
    if (!isProfileInstalled(profileId)) {
        await fpInstallAndLaunch(profileId)
    } else {
        const profile = loadProfiles().find(p => p.id === profileId)
        if (profile) fpLaunchProfile(profile)
    }
}

async function fpInstallAndLaunch(profileId) {
    fpSetPlayButtonState(false, 'Встановлення...')
    fpSetStatus(`Підготовка профілю ${fpState.type} ${fpState.mcVersion}...`)

    const loaderLabel = fpState.loaderVersion ? ` + ${fpState.loaderVersion}` : ''
    const typeName = fpState.type.charAt(0).toUpperCase() + fpState.type.slice(1)
    const profileName = `${typeName} ${fpState.mcVersion}${loaderLabel}`
    const profileDir = _fpPath.join(getFreePlayDir(), profileId)
    fs.ensureDirSync(profileDir)

    const profile = {
        id: profileId,
        name: profileName,
        type: fpState.type,
        mcVersion: fpState.mcVersion,
        loaderVersion: fpState.loaderVersion || null,
        dir: profileDir,
        installedAt: new Date().toISOString()
    }

    // Bug 8 fix: save profile only after successful launch, not before
    // fpLaunchProfile will save it internally when it succeeds
    try {
        await fpLaunchProfile(profile)
    } catch(e) {
        fpLogger.error('Install+launch failed, NOT saving profile:', e)
        // Cleanup: remove partially-installed profile directory so the next
        // attempt starts fresh instead of hitting a corrupt half-install
        try {
            if (profileDir && fs.existsSync(profileDir)) {
                fs.removeSync(profileDir)
                fpLogger.info('Cleaned up partial install directory:', profileDir)
            }
        } catch (cleanErr) {
            fpLogger.warn('Cleanup failed:', cleanErr.message)
        }
        fpSetPlayButtonState(true, 'Встановити та грати')
        fpSetStatus(`Помилка: ${e.message}`, true)
    }
}

function fpMergeVersionData(vanillaData, loaderData, profile, commonDir) {
    const merged = JSON.parse(JSON.stringify(vanillaData))
    const libsDir = _fpPath.join(commonDir, 'libraries')

    if (loaderData.mainClass) {
        merged.mainClass = loaderData.mainClass
    }

   if (loaderData.libraries) {
    if (!merged._loaderLibraries) merged._loaderLibraries = []
    for (const lib of loaderData.libraries) {
      if (!fpLibCompatible(lib)) continue
      if (lib.name && lib.name.includes('natives-')) continue
      if (lib.natives != null) continue
      merged.libraries = merged.libraries || []
      // Deduplicate: if a library with the same group:artifact already exists, replace it
      const libNameBase = lib.name.split(':').slice(0, 2).join(':')
      const existingIdx = merged.libraries.findIndex(existing => {
        if (!existing || !existing.name) return false
        return existing.name.split(':').slice(0, 2).join(':') === libNameBase
      })
      if (existingIdx >= 0) {
        merged.libraries[existingIdx] = lib
      } else {
        merged.libraries.push(lib)
      }
      merged._loaderLibraries.push(lib)
    }
  }

    if (loaderData.arguments) {
        if (!merged.arguments) merged.arguments = { jvm: [], game: [] }
        if (!merged.arguments.jvm) merged.arguments.jvm = []
        if (!merged.arguments.game) merged.arguments.game = []
        if (loaderData.arguments.jvm) {
            merged.arguments.jvm = merged.arguments.jvm.concat(loaderData.arguments.jvm)
        }
        if (loaderData.arguments.game) {
            merged.arguments.game = merged.arguments.game.concat(loaderData.arguments.game)
        }
    } else if (loaderData.minecraftArguments) {
        if (!merged.arguments) merged.arguments = { jvm: [], game: [] }
        const legacyGameArgs = loaderData.minecraftArguments.split(' ')
        merged.arguments.game = merged.arguments.game.concat(legacyGameArgs)
    }

    if (loaderData.id) {
        merged.id = loaderData.id
    }

    return merged
}

async function fpDownloadLoaderLibraries(loaderData, commonDir, setS) {
    if (!loaderData || !loaderData.libraries) return
    const libsDir = _fpPath.join(commonDir, 'libraries')
    fs.ensureDirSync(libsDir)

    let downloaded = 0
    let totalSize = 0
    const toDownload = []

    for (const lib of loaderData.libraries) {
        if (!fpLibCompatible(lib)) continue
        if (lib.name && lib.name.includes('natives-')) continue
        if (lib.natives != null) continue

        if (lib.downloads && lib.downloads.artifact) {
                // Bug 7 fix: sanitize only filename, not entire relative path
                const aParts = lib.downloads.artifact.path.split('/')
                aParts[aParts.length - 1] = fpSanitizePath(aParts[aParts.length - 1])
                const libPath = _fpPath.join(libsDir, ...aParts)
                if (!fs.existsSync(libPath)) {
                    toDownload.push({ url: lib.downloads.artifact.url, path: libPath, size: lib.downloads.artifact.size })
                totalSize += lib.downloads.artifact.size || 0
            }
        } else if (lib.url || lib.name) {
            const parts = lib.name.split(':')
            if (parts.length >= 3) {
                const group = parts[0].replace(/\./g, '/')
                const artifact = parts[1]
                const version = parts[2]
                const classifier = parts.length > 3 ? `-${parts[3]}` : ''
                const fileName = `${artifact}-${version}${classifier}.jar`
                const relPath = _fpPath.join(group, artifact, version, fileName)
                const libPath = _fpPath.join(libsDir, relPath)
                if (!fs.existsSync(libPath)) {
                    let baseUrl = lib.url || 'https://maven.minecraftforge.net/'
                    if (!baseUrl.endsWith('/')) baseUrl += '/'
                    const url = baseUrl + relPath.replace(/\\/g, '/')
                    toDownload.push({ url, path: libPath, size: 0 })
                }
            }
        }
    }

    if (toDownload.length === 0) return

    // Deduplicate by URL — prevents race conditions if the same lib appears twice
    const seen = new Set()
    const unique = toDownload.filter(item => {
        if (seen.has(item.url)) return false
        seen.add(item.url)
        return true
    })

    setS(`Завантаження бібліотек лоадера: ${unique.length} файлів...`)

    const got = require('got')
    const CONCURRENCY = 5
    const queue = [...unique]
    async function worker() {
        while (queue.length > 0) {
            const item = queue.shift()
            fs.ensureDirSync(_fpPath.dirname(item.path))
            try {
                const response = await got(item.url, { responseType: 'buffer', timeout: { request: 30000 } })
                fs.writeFileSync(item.path, response.body)
                downloaded++
                if (downloaded % 5 === 0) {
                    setS(`Завантаження бібліотек... ${downloaded}/${toDownload.length}`)
                }
            } catch(e) {
                const errMsg = `Failed to download ${item.name || item.url}: ${e.message}`
                console.error(errMsg)
                throw new Error(errMsg)
            }
        }
    }
    await Promise.all(Array(Math.min(CONCURRENCY, toDownload.length)).fill(null).map(() => worker()))

    fpLogger.info(`Downloaded ${downloaded}/${toDownload.length} loader libraries`)
}

/**
 * Запустити або встановити Free Play профіль.
 * @param {Object} profile — { id, name, type, mcVersion, loaderVersion, dir }
 * @param {Function} [statusCb] — optional (msg, isError) callback for external status display
 */
async function fpLaunchProfile(profile, statusCb) {
    // Уніфікована функція встановлення статусу — пише і в Free Play UI і в external callback
    const setS = (msg, isErr) => {
        fpSetStatus(msg, isErr)
        if (typeof statusCb === 'function') statusCb(msg, isErr)
    }

    const profileName = profile.name || `${profile.type} ${profile.mcVersion}`
    setS(`Запуск ${profileName}...`)
    fpSetPlayButtonState(false, 'Запуск...')

    // Profile is saved AFTER successful game spawn (see bottom of this function)
    // This prevents corrupt "installed" state if download/launch fails mid-way

    // Модовані версії — завантажуємо loader version JSON
    let modVersionData = null
    if (profile.type !== 'vanilla') {
        setS(`Завантаження метаданих ${profile.type}...`)
        modVersionData = await VersionManager.fetchLoaderVersionJson(
            profile.type,
            profile.mcVersion,
            profile.loaderVersion
        )
        if (!modVersionData) {
            setS(`Не вдалося завантажити метадані ${profile.type}. Перевірте інтернет та версію.`, true)
            fpSetPlayButtonState(true, 'Грати')
            return
        }
        // Зберегти loader version JSON локально
        const loaderJsonPath = _fpPath.join(profile.dir, 'loader_version.json')
        fs.writeJsonSync(loaderJsonPath, modVersionData)
    }

    const account = ConfigManager.getSelectedAccount()
    if (!account) {
        setS('Увійдіть в акаунт перед запуском.', true)
        fpSetPlayButtonState(true, 'Грати')
        return
    }

    try {
        const commonDir = ConfigManager.getCommonDirectory()

        // Для модованих версій — завантажити бібліотеки лоадера
        if (modVersionData) {
            await fpDownloadLoaderLibraries(modVersionData, commonDir, setS)
        }

        const mojangProcessor = new _fpMojangIndexProcessor(commonDir, profile.mcVersion)

        // Крок 1: Ініціалізація (завантажити version.json + asset index)
        setS('Ініціалізація версії...')
        await mojangProcessor.init()

        // Крок 2: Перевірка файлів
        setS('Перевірка файлів...')
        const invalidFiles = await mojangProcessor.validate(async () => {})
        const toDownload = Object.values(invalidFiles).flat()

        // Крок 3: Завантажити відсутні файли
        if (toDownload.length > 0) {
            const totalBytes = toDownload.reduce((sum, a) => sum + (a.size || 0), 0)
            setS(`Завантаження: ${toDownload.length} файлів (${(totalBytes / 1024 / 1024).toFixed(1)} MB)...`)
            fpLogger.info(`Downloading ${toDownload.length} missing files (${(totalBytes / 1024 / 1024).toFixed(1)} MB)`)

            await _fpDownloadQueue(toDownload, (received) => {
                const pct = totalBytes > 0 ? Math.floor(received / totalBytes * 100) : 0
                setS(`Завантаження... ${pct}% (${(received / 1024 / 1024).toFixed(1)} / ${(totalBytes / 1024 / 1024).toFixed(1)} MB)`)
            })

            setS('Завершення встановлення...')
            await mojangProcessor.postDownload()

            // Зберегти versionData.json для перевірки "встановлено"
            const vd = await mojangProcessor.getVersionJson()
            fs.writeJsonSync(_fpPath.join(profile.dir, 'versionData.json'), { id: vd.id, installedAt: new Date().toISOString() })
        }

        // Крок 4: Отримати version JSON для побудови classpath
        let versionData = await mojangProcessor.getVersionJson()

        // Крок 5: Знайти Java
        setS('Пошук Java...')
        const javaExec = await fpFindJavaExecutable(profile.mcVersion)
        if (!javaExec) {
            setS('Java не знайдена. Встановіть Java 17+ і перезапустіть лаунчер.', true)
            fpSetPlayButtonState(true, 'Грати')
            return
        }

        // Крок 6: Підготувати директорію natives та витягти нативні бібліотеки
        // Уніфіковано з processbuilder.js — всі natives в data/temp/natives/, не в %TEMP%
        const nativesRoot   = ConfigManager.getNativesDirectory()
        const tmpNativePath = _fpPath.join(nativesRoot, `${profile.id}_${profile.mcVersion}`)

        // Cleanup stale native dirs from OLD profiles (keep only the current one)
        try {
            const currentKey = `${profile.id}_${profile.mcVersion}`
            if (fs.existsSync(nativesRoot)) {
                for (const entry of fs.readdirSync(nativesRoot)) {
                    if (entry !== currentKey) {
                        fs.removeSync(_fpPath.join(nativesRoot, entry))
                    }
                }
            }
        } catch(_) { /* non-fatal */ }

        fs.ensureDirSync(tmpNativePath)

        // Витягнути natives з vanilla та modded бібліотек
        fpExtractNatives(versionData, commonDir, tmpNativePath)
        if (modVersionData && modVersionData.libraries) {
            fpExtractNatives(modVersionData, commonDir, tmpNativePath)
        }

        // Крок 7: Якщо є modVersionData — злити з vanilla versionData
        if (modVersionData) {
            versionData = fpMergeVersionData(versionData, modVersionData, profile, commonDir)
        }

        // Крок 8: Побудувати аргументи запуску
        setS('Підготовка запуску...')
    fs.ensureDirSync(_fpPath.join(profile.dir, 'mods'))

    const args = fpBuildVanillaArgs(versionData, profile, account, commonDir, tmpNativePath)

    // Крок 9: Запустити Minecraft
    setS(`Запуск Minecraft ${profile.mcVersion}...`)
    fpLogger.info(`Launching MC ${profile.mcVersion} java: ${javaExec}`)

        const proc = child_process.spawn(javaExec, args, {
            cwd: profile.dir,
            detached: ConfigManager.getLaunchDetached()
        })

        proc.stdout.on('data', data => fpLogger.info(`[MC] ${data.toString().trim()}`))
        proc.stderr.on('data', data => fpLogger.warn(`[MC] ${data.toString().trim()}`))
        proc.on('close', code => {
            fpLogger.info(`MC process exited with code ${code}`)
            setS('')
            fpSetPlayButtonState(true, 'Грати')
            // Native library directory is kept as a cache — not deleted on close
        })

        // Detect immediate spawn failures (executable not found, permission denied).
        // Strategy: race a 2-second timeout against an 'error' event.
        // 400ms was too tight — on slow Windows systems the error event can arrive late.
        // We also check proc.exitCode: if Java exited instantly (code != null) it crashed.
        let spawnError = null
        await new Promise(resolve => {
            const done = (err) => {
                spawnError = err || null
                clearTimeout(timer)
                proc.removeListener('error', onErr)
                resolve()
            }
            const onErr  = (err) => done(err)
            const onExit = ()    => { if (proc.exitCode !== null && proc.exitCode !== 0) done(new Error(`Java exited immediately with code ${proc.exitCode}`)) }
            const timer  = setTimeout(() => done(null), 2000)
            proc.once('error', onErr)
            proc.once('close', onExit)
        })

        if (spawnError) {
            fpLogger.error('Failed to spawn MC process:', spawnError)
            setS(`Помилка запуску: ${spawnError.message}`, true)
            fpSetPlayButtonState(true, 'Грати')
            return
        }

        // Ongoing error handler (after startup window passed)
        proc.on('error', err => {
            fpLogger.error('MC process error:', err)
        })

        // Save profile only after confirming Java started without errors
        const existingProfiles = loadProfiles()
        if (!existingProfiles.find(p => p.id === profile.id)) {
            existingProfiles.unshift({
                ...profile,
                name: profileName,
                installedAt: new Date().toISOString()
            })
            saveProfiles(existingProfiles)
            fpRenderProfilesList()
        }

        setS(`Minecraft ${profile.mcVersion} запущено!`)

    } catch (e) {
        fpLogger.error('Free Play launch failed:', e)
        setS(`Помилка: ${e.message}`, true)
        fpSetPlayButtonState(true, 'Грати')
    }
}

function fpExtractNatives(versionData, commonDir, nativesDir) {
    if (!versionData.libraries) return
    const AdmZip = require('adm-zip')
    const libsDir = _fpPath.join(commonDir, 'libraries')
    const mojangOS = getMojangOS()
    const arch = process.arch === 'x64' ? 'x64' : 'x86'
    const nativesRegex = /.+:natives-([^-]+)(?:-(.+))?/

    for (const lib of versionData.libraries) {
        if (!fpLibCompatible(lib)) continue

        // Pre-1.19: lib.natives object
        if (lib.natives != null && lib.downloads && lib.downloads.classifiers) {
            let nativeKey = lib.natives[mojangOS]
            if (!nativeKey) continue
            nativeKey = nativeKey.replace('${arch}', arch.replace('x', ''))

            const nativeArtifact = lib.downloads.classifiers[nativeKey]
            if (!nativeArtifact) continue

            const nativePath = _fpPath.join(libsDir, nativeArtifact.path)
            if (!fs.existsSync(nativePath)) continue

            const exclusionArr = (lib.extract && lib.extract.exclude) ? lib.extract.exclude : ['META-INF/']  // Bug 12 fix
            try {
                const zip = new AdmZip(nativePath)
                const entries = zip.getEntries()
                for (const entry of entries) {
                    if (entry.entryName.startsWith('META-INF')) continue
                    if (!entry.isDirectory) {
                        let shouldExclude = false
                        for (const ex of exclusionArr) {
                            if (entry.entryName.indexOf(ex) > -1) { shouldExclude = true; break }
                        }
                        if (!shouldExclude) {
                            zip.extractEntryTo(entry, nativesDir, false, true)
                        }
                    }
                }
            } catch (e) {
                fpLogger.warn(`Failed to extract native: ${nativePath}`, e.message)
            }
        }
        // 1.19+: natives in lib.name
        else if (lib.name && lib.name.includes('natives-') && lib.downloads && lib.downloads.artifact) {
            const regexTest = nativesRegex.exec(lib.name)
            if (!regexTest) continue
            const libArch = regexTest[2]
            if (libArch != null && libArch !== process.arch) continue

            const artifact = lib.downloads.artifact
            // Bug 7 fix: sanitize only filename, not full path
            const nParts = artifact.path.split('/')
            nParts[nParts.length - 1] = fpSanitizePath(nParts[nParts.length - 1])
            const nativePath = _fpPath.join(libsDir, ...nParts)
            if (!fs.existsSync(nativePath)) continue

            const exclusionArr = (lib.extract && lib.extract.exclude) ? lib.extract.exclude : ['META-INF/', '.git', '.sha1']  // Bug 12 fix
            try {
                const zip = new AdmZip(nativePath)
                const entries = zip.getEntries()
                for (const entry of entries) {
                    if (entry.isDirectory) continue
                    const fileName = entry.entryName
                    let shouldExclude = false
                    for (const ex of exclusionArr) {
                        if (fileName.indexOf(ex) > -1) { shouldExclude = true; break }
                    }
                    if (!shouldExclude) {
                        const extractName = fileName.includes('/') ? fileName.substring(fileName.lastIndexOf('/') + 1) : fileName
                        const sanitizedExtractName = extractName.split(_fpPath.sep).map(part => part.replace(/[:*?"<>|]/g, '_')).join(_fpPath.sep)
                        fs.writeFileSync(_fpPath.join(nativesDir, sanitizedExtractName), entry.getData())
                    }
                }
            } catch (e) {
                fpLogger.warn(`Failed to extract native: ${nativePath}`, e.message)
            }
        }
    }
}

async function fpFindJavaExecutable(mcVersion) {
    try {
        // Required Java major version per Mojang's runtime spec:
        //   1.0 – 1.16.x  → Java 8
        //   1.17 – 1.20.4 → Java 17
        //   1.20.5+       → Java 21 (Mojang switched the bundled runtime here)
        //
        // Using too-low a Java version for newer MC = silent crash on startup
        // with "UnsupportedClassVersionError" — exactly the symptom of the
        // "FreePlay doesn't launch" reports.
        let suggestedMajor
        if      (fpMcVersionAtLeast('1.20.5', mcVersion)) suggestedMajor = 21
        else if (fpMcVersionAtLeast('1.17',   mcVersion)) suggestedMajor = 17
        else                                              suggestedMajor = 8

        // Allow any Java newer than the required major but cap below the next
        // LTS that hasn't been validated yet (Java 22+ may break older Forge).
        const exactRange = `${suggestedMajor}.x`
        const broadRange = suggestedMajor === 21
            ? '>=21 <26'      // Java 21 LTS + next two LTS windows
            : suggestedMajor === 17
                ? '>=17 <22'  // Java 17 LTS, exclude 22+ (Forge module loader breaks)
                : '>=8 <17'   // Old MC, Java 8/11 era

        let jvmDetails = await _fpDiscoverBestJvm(ConfigManager.getDataDirectory(), exactRange)
        if (!jvmDetails) {
            jvmDetails = await _fpDiscoverBestJvm(ConfigManager.getDataDirectory(), broadRange)
        }
        if (jvmDetails) {
            fpLogger.info(`MC ${mcVersion} needs Java ${suggestedMajor}; found Java ${jvmDetails.semver?.major || '?'} at: ${jvmDetails.path}`)
            return _fpJavaExecFromRoot(jvmDetails.path)
        }
        fpLogger.warn(`No managed Java ${suggestedMajor} found for MC ${mcVersion}`)
    } catch (e) {
        fpLogger.warn('discoverBestJvmInstallation failed, falling back to system java:', e.message)
    }
    // Fallback: use whatever java is on PATH
    fpLogger.warn('No managed JVM found — using system java (may be wrong version)')
    return 'java'
}

function fpBuildVanillaArgs(versionData, profile, account, commonDir, nativesDir) {
    const args = []
    const _appVersion = require('@electron/remote').app.getVersion()
    const libsDir = _fpPath.join(commonDir, 'libraries')
    const clientJar = _fpPath.join(commonDir, 'versions', profile.mcVersion, `${profile.mcVersion}.jar`)
    const assetsDir = _fpPath.join(commonDir, 'assets')
    const assetIndex = versionData.assetIndex ? versionData.assetIndex.id : profile.mcVersion

    // Classpath — збираємо бібліотеки
    const classpathEntries = []
    if (versionData.libraries) {
        for (const lib of versionData.libraries) {
            if (!fpLibCompatible(lib)) continue
            if (lib.name && lib.name.includes('natives-')) continue
            if (lib.natives != null) continue
            if (lib.downloads && lib.downloads.artifact) {
                // Bug 7 fix: sanitize only filename component, not full relative path
                const cpParts = lib.downloads.artifact.path.split('/')
                cpParts[cpParts.length - 1] = fpSanitizePath(cpParts[cpParts.length - 1])
                const libPath = _fpPath.join(libsDir, ...cpParts)
                if (fs.existsSync(libPath)) {
                    classpathEntries.push(libPath)
                }
            }
        }
    }
  // For Forge 1.17+, do not add the client jar to classpath (Forge finds it itself)
  // Fabric always needs it
  const isForgeModern = profile.type === 'forge' && fpMcVersionAtLeast('1.17', profile.mcVersion)
  if(fs.existsSync(clientJar) && !isForgeModern) {
    classpathEntries.push(clientJar)
  }

    const sep = process.platform === 'win32' ? ';' : ':'
    const classpathStr = classpathEntries.join(sep)

    // JVM arguments. Note: rules can also gate on `features` (custom resolution,
    // demo user, etc.) — we expose none of those in FreePlay, so feature-gated
    // args are correctly ignored. Without an explicit branch for them the rule
    // loop used to count them as "allowed" via the `rule.os == null` else-branch.
    const isModern = versionData.arguments && versionData.arguments.jvm
    let classpathInjected = false   // track if ${classpath} was substituted; inject -cp manually if not

    const jvmSub = (s) => s
        .replaceAll('${natives_directory}',   nativesDir)
        .replaceAll('${classpath_separator}', sep)
        .replaceAll('${library_directory}',   libsDir)
        .replaceAll('${version_name}',        profile.mcVersion)
        .replaceAll('${launcher_name}',       'GummerCraft')
        .replaceAll('${launcher_version}',    _appVersion)
        .replaceAll('${game_directory}',      profile.dir)

    if (isModern) {
        for (const jvmArg of versionData.arguments.jvm) {
            if (typeof jvmArg === 'string') {
                let resolved = jvmSub(jvmArg)
                if (resolved.includes('${classpath}')) {
                    resolved = resolved.replaceAll('${classpath}', classpathStr)
                    classpathInjected = true
                }
                args.push(resolved)
            } else if (typeof jvmArg === 'object' && jvmArg.rules != null) {
                // Evaluate rules. OS rules count one notch toward checksum when
                // they match; feature rules (we expose none) count zero. The arg
                // is emitted only when EVERY rule was satisfied — keeps the
                // unconditional + OS-gated cases simple while ignoring features.
                let checksum = 0
                for (const rule of jvmArg.rules) {
                    if (rule.os != null) {
                        const osMatches =
                            rule.os.name === getMojangOS() &&
                            (rule.os.version == null || new RegExp(rule.os.version).test(_fpOs.release)) &&
                            (rule.os.arch == null || rule.os.arch === (process.arch === 'x64' ? 'x86_64' : process.arch))
                        if ((rule.action === 'allow' && osMatches) ||
                            (rule.action === 'disallow' && !osMatches)) {
                            checksum++
                        }
                    } else if (rule.features != null) {
                        // No features supported in FreePlay; rule does not pass.
                    } else if (rule.action === 'allow') {
                        checksum++   // unconditional allow
                    }
                }
                if (checksum === jvmArg.rules.length) {
                    const values = Array.isArray(jvmArg.value) ? jvmArg.value : [jvmArg.value]
                    for (const v of values) {
                        if (typeof v !== 'string') continue
                        let resolved = jvmSub(v)
                        if (resolved.includes('${classpath}')) {
                            resolved = resolved.replaceAll('${classpath}', classpathStr)
                            classpathInjected = true
                        }
                        args.push(resolved)
                    }
                }
            }
        }
    } else {
        args.push(`-Djava.library.path=${nativesDir}`)
    }

    // Always initialise javaConfig for 'freeplay' before reading it.
    // Previously getJavaExecutable() threw when the key was missing, silently
    // falling back to the 2G default and ignoring the player's saved setting.
    //
    // Pick the correct Java major to *suggest* based on the MC version the
    // profile targets. Detection in fpFindJavaExecutable picks the actual JVM;
    // this is what we show in the Settings UI as the recommended download.
    let suggestedMajor = 8
    if      (fpMcVersionAtLeast('1.20.5', profile.mcVersion)) suggestedMajor = 21
    else if (fpMcVersionAtLeast('1.17',   profile.mcVersion)) suggestedMajor = 17
    ConfigManager.ensureJavaConfig('freeplay', { suggestedMajor, supported: [8, 11, 17, 21] }, null)
    const maxRAM     = ConfigManager.getMaxRAM('freeplay')      // safe — returns '2G' if missing
    // ensureJavaConfig was called just above, so getJVMOptions is safe to call directly.
    // The old ternary `ConfigManager.getJVMOptions ? ... : []` was dead code —
    // the function reference is always truthy. Call it directly with a try/catch instead.
    let jvmOptions = []
    try { jvmOptions = ConfigManager.getJVMOptions('freeplay') || [] } catch(_) {}

    // Derive Xms from Xmx: 25% of max, capped between 512M and 1G.
    // Avoids constant GC while ramping up, without wasting RAM upfront.
    const _parseRam = s => {
        if (!s) return 2 * 1024 ** 3
        const n = parseFloat(s)
        if (s.toUpperCase().endsWith('G')) return n * 1024 ** 3
        if (s.toUpperCase().endsWith('M')) return n * 1024 ** 2
        return n
    }
    const maxBytes = _parseRam(maxRAM)
    const xmsBytes = Math.max(512 * 1024 ** 2, Math.min(1024 ** 3, Math.floor(maxBytes / 4)))
    const xmsStr = xmsBytes >= 1024 ** 3 ? '1G' : `${Math.floor(xmsBytes / (1024 ** 2))}M`

    args.push(`-Xmx${maxRAM}`)
    args.push(`-Xms${xmsStr}`)
    // Apply configured JVM flags (GC type, metaspace cap, etc.)
    if (jvmOptions.length > 0) args.push(...jvmOptions)
    args.push('-Dminecraft.launcher.brand=GummerCraft')
    args.push(`-Dminecraft.launcher.version=${_appVersion}`)

    if (!isModern) {
        // Legacy path always needs explicit -cp
        args.push('-cp', classpathStr)
    } else if (!classpathInjected) {
        // Some Fabric/NeoForge JSONs provide partial arguments.jvm without ${classpath}.
        // Without this fallback, the JVM starts with an empty classpath → ClassNotFoundException.
        fpLogger.warn('${classpath} not found in arguments.jvm — injecting -cp manually')
        args.push('-cp', classpathStr)
    }

    args.push(versionData.mainClass)

   

    const gameArgs = fpBuildGameArgs(versionData, profile, account, assetsDir, assetIndex, nativesDir, classpathStr)
    args.push(...gameArgs)

    return args
}

function fpLibCompatible(lib) {
    if (!lib.rules) return true
    let allowed = false
    for (const rule of lib.rules) {
        if (rule.action === 'allow') {
            if (!rule.os) {
                allowed = true
            } else if (rule.os.name === getMojangOS()) {
                allowed = true
            }
        } else if (rule.action === 'disallow') {
            if (!rule.os) {
                allowed = false
            } else if (rule.os.name === getMojangOS()) {
                allowed = false
            }
        }
    }
    return allowed
}

function fpBuildGameArgs(versionData, profile, account, assetsDir, assetIndex, nativesDir, classpath) {
    const args = []
    const isOffline = account.type === 'offline'

    if (versionData.arguments && versionData.arguments.game) {
        for (const arg of versionData.arguments.game) {
            if (typeof arg === 'string') {
                args.push(fpReplaceArgVars(arg, profile, account, assetsDir, assetIndex, nativesDir, classpath))
            } else if (typeof arg === 'object' && arg.rules != null) {
                let checksum = 0
                for (const rule of arg.rules) {
                    if (rule.os != null) {
                        if (rule.os.name === getMojangOS()
							&& (rule.os.version == null || new RegExp(rule.os.version).test(_fpOs.release))) {
                            if (rule.action === 'allow') checksum++
                        } else {
                            if (rule.action === 'disallow') checksum++
                        }
                    } else if (rule.features != null) {
                        if (rule.features.has_custom_resolution != null && rule.features.has_custom_resolution === true) {
                            if (ConfigManager.getFullscreen()) {
                                arg.value = ['--fullscreen', 'true']
                            }
                            checksum++
                        }
                    }
                }
                if (checksum === arg.rules.length) {
                    if (typeof arg.value === 'string') {
                        args.push(fpReplaceArgVars(arg.value, profile, account, assetsDir, assetIndex, nativesDir, classpath))
                    } else if (Array.isArray(arg.value)) {
                        for (const v of arg.value) {
                            args.push(fpReplaceArgVars(v, profile, account, assetsDir, assetIndex, nativesDir, classpath))
                        }
                    }
                }
            }
        }
    } else if (versionData.minecraftArguments) {
        const legacyArgs = versionData.minecraftArguments.split(' ')
        for (const a of legacyArgs) {
            args.push(fpReplaceArgVars(a, profile, account, assetsDir, assetIndex, nativesDir, classpath))
        }
    }

    if (!ConfigManager.getFullscreen()) {
        args.push('--width', String(ConfigManager.getGameWidth()))
        args.push('--height', String(ConfigManager.getGameHeight()))
    }

    return args
}

function fpReplaceArgVars(arg, profile, account, assetsDir, assetIndex, nativesDir, classpath) {
    const _appVer   = require('@electron/remote').app.getVersion()
    const isOffline = account.type === 'offline'

    // Build a deterministic UUID for offline accounts (Minecraft refuses to
    // launch with the "offline:<name>" pseudo-id format).
    let authUuid = account.uuid
    if (isOffline && authUuid && authUuid.startsWith('offline:')) {
        const md5 = crypto.createHash('md5').update('OfflinePlayer:' + account.displayName).digest()
        md5[6] = (md5[6] & 0x0f) | 0x30
        md5[8] = (md5[8] & 0x3f) | 0x80
        authUuid = [
            md5.slice(0, 4).toString('hex'),
            md5.slice(4, 6).toString('hex'),
            md5.slice(6, 8).toString('hex'),
            md5.slice(8, 10).toString('hex'),
            md5.slice(10, 16).toString('hex')
        ].join('-')
    }

    // All placeholders Mojang's manifests can emit. MUST cover everything in
    // the active version range (1.7 → 1.21+) — any unresolved ${...} leaves
    // an orphaned flag like `--clientId ${clientid}` which crashes Minecraft's
    // argument parser before the window even opens.
    //
    // Key additions over the previous version:
    //   - clientid / auth_xuid / user_properties (Minecraft 1.19+ Microsoft auth)
    //   - auth_session / user_properties_map (legacy 1.7–1.12 Yggdrasil)
    //   - classpath_separator / library_directory (some Fabric/NeoForge JSONs)
    //   - profile_name / quickPlayPath / quickPlay* (1.20 QuickPlay)
    //   - replaceAll instead of replace (placeholders can repeat in one arg)
    const sep = process.platform === 'win32' ? ';' : ':'
    const libsDir = require('path').join(ConfigManager.getCommonDirectory(), 'libraries')

    const subs = {
        // Identity / auth
        auth_player_name:    account.displayName,
        auth_uuid:           authUuid || '',
        auth_access_token:   isOffline ? '0' : (account.accessToken || '0'),
        auth_session:        isOffline ? '0' : (account.accessToken || '0'),   // legacy
        user_type:           account.type === 'microsoft' ? 'msa' : (isOffline ? 'legacy' : 'mojang'),
        user_properties:     '{}',
        user_properties_map: '{}',
        clientid:            'GummerCraft',
        auth_xuid:           account.xuid || account.uuid || '',
        profile_name:        'GummerCraft',
        // Paths
        version_name:        profile.mcVersion,
        version_type:        'release',
        game_directory:      profile.dir,
        game_assets:         assetsDir,                   // very old (pre-1.7) compat
        assets_root:         assetsDir,
        assets_index_name:   assetIndex,
        natives_directory:   nativesDir || '',
        library_directory:   libsDir,
        // Classpath
        classpath:           classpath || '',
        classpath_separator: sep,
        // Resolution
        resolution_width:    String(ConfigManager.getGameWidth()),
        resolution_height:   String(ConfigManager.getGameHeight()),
        // Launcher branding
        launcher_name:       'GummerCraft',
        launcher_version:    _appVer,
        // 1.20+ QuickPlay (we don't use them, but must blank them out so the
        // flags don't get orphaned). Manifest gates these behind rules so they
        // usually never reach here; defensive empty default just in case.
        quickPlayPath:           '',
        quickPlaySingleplayer:   '',
        quickPlayMultiplayer:    '',
        quickPlayRealms:         ''
    }

    let result = arg
    for (const [key, value] of Object.entries(subs)) {
        // replaceAll: a single arg can contain the same placeholder twice
        // (rare, but happens in Quilt JSONs). String.prototype.replace only
        // replaces the first occurrence.
        if (result.includes('${' + key + '}')) {
            result = result.replaceAll('${' + key + '}', value)
        }
    }

    // Diagnostic: any unresolved placeholder makes Minecraft crash. Log it
    // so we can spot new fields Mojang adds in future versions.
    const unresolved = result.match(/\$\{[a-zA-Z_]+\}/)
    if (unresolved) {
        fpLogger.warn(`FreePlay: unresolved placeholder ${unresolved[0]} in arg "${arg}"`)
    }
    return result
}

function getMojangOS() {
    switch (process.platform) {
        case 'win32': return 'windows'
        case 'darwin': return 'osx'
        default: return 'linux'
    }
}

// --- Ініціалізація ---

function initFreePlay() {
    // Loader selector
    const loaderSelect = document.getElementById('fpLoaderSelect')
    if (loaderSelect) {
        loaderSelect.addEventListener('change', () => {
            fpState.type = loaderSelect.value
            onMcVersionChanged()
        })
    }

    // Loader version selector
    const loaderVersionSelect = document.getElementById('fpLoaderVersionSelect')
    if (loaderVersionSelect) {
        loaderVersionSelect.addEventListener('change', () => {
            fpState.loaderVersion = loaderVersionSelect.value
            refreshPlayButton()
        })
    }

    // Snapshot toggle
    const snapshotToggle = document.getElementById('fpSnapshotToggle')
    if (snapshotToggle) {
        snapshotToggle.addEventListener('change', () => fpLoadMcVersions())
    }

    // Search filter
    const searchInput = document.getElementById('fpVersionSearch')
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            fpRenderVersionList(fpAllVersions, searchInput.value)
        })
    }

    // Play button
    const playBtn = document.getElementById('fpPlayButton')
    if (playBtn) {
        playBtn.onclick = fpOnPlayClick
    }

    fpLoadMcVersions()
    fpRenderProfilesList()
}

// Lazy init: ініціалізувати тільки при першому відкритті вкладки.
// На повторні відкриття — оновити список профілів І перезавантажити список
// версій (через cache layer, тож якщо кеш свіжий — миттєво з диска;
// якщо застарів — оновиться у фоні з Mojang/Forge/Fabric/etc).
let fpInitialized = false
const fpNavBtn = document.getElementById('settingsNavFreePlay')
if (fpNavBtn) {
    fpNavBtn.addEventListener('click', () => {
        if (!fpInitialized) {
            fpInitialized = true
            initFreePlay()
        } else {
            fpRenderProfilesList()
            // Refresh version list silently — _isCacheValid in VersionManager
            // means this is a no-op unless TTL expired or the cache file is missing.
            fpLoadMcVersions().catch(e => fpLogger.warn('Version refresh failed:', e.message))
        }
    })
}

/**
 * Встановити вибрану версію з головного меню (викликається з landing.js).
 * @param {string} type  'vanilla' | 'forge' | 'fabric' | 'neoforge' | 'quilt'
 * @param {string} version  MC version string
 */
async function fpSetSelectedVersion(type, version, loaderVersion = null) {
    fpState.type = type
    fpState.mcVersion = version

    const loaderSelect = document.getElementById('fpLoaderSelect')
    if (loaderSelect) loaderSelect.value = type

    if (loaderVersion) {
        // Caller provided the loader version directly (e.g. from Quick Bar)
        fpState.loaderVersion = loaderVersion
    } else if (type !== 'vanilla') {
        // Bug 16 fix: load loader versions so fpState.loaderVersion is set before play
        await onMcVersionChanged()
    } else {
        fpState.loaderVersion = null
    }

    fpOnPlayClick()
}

// Кнопка "Відкрити папку Free Play" у вкладці налаштувань
const fpOpenDirBtn = document.getElementById('fpOpenDirBtn')
if (fpOpenDirBtn) {
    fpOpenDirBtn.addEventListener('click', () => {
        const shell = require('@electron/remote').shell
        const dir = getFreePlayDir()
        require('fs-extra').ensureDirSync(dir)
        shell.openPath(dir)
    })
}
