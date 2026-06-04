const fs   = require('fs-extra')
const path = require('path')

let _stream  = null
let _logPath = null

function _ts() {
    return new Date().toISOString().replace('T', ' ').slice(0, 23)
}

function _write(line) {
    if (_stream) _stream.write(line + '\n')
}

/**
 * Ініціалізує логер. Викликати один раз після ConfigManager.load().
 * @param {string} launcherDir  Директорія для логів (передаємо data directory)
 */
function init(launcherDir) {
    if (_stream) return
    // Logs go into {dataDirectory}/logs/ so users find them alongside game files
    const logsDir = path.join(launcherDir, 'logs')
    fs.ensureDirSync(logsDir)
    _logPath = path.join(logsDir, 'launcher.log')

    // Зберігаємо попередній лог як launcher.log.bak
    if (fs.existsSync(_logPath)) {
        fs.copySync(_logPath, _logPath + '.bak', { overwrite: true })
    }

    _stream = fs.createWriteStream(_logPath, { flags: 'w' })
    _write(`${'='.repeat(60)}`)
    _write(`  GummerCraft Launcher  started ${_ts()}`)
    _write(`${'='.repeat(60)}`)
}

function getLogPath() { return _logPath }

function info(scope, ...args)  { _write(`[${_ts()}] [INFO ] [${scope}] ${args.join(' ')}`) }
function warn(scope, ...args)  { _write(`[${_ts()}] [WARN ] [${scope}] ${args.join(' ')}`) }
function error(scope, ...args) { _write(`[${_ts()}] [ERROR] [${scope}] ${args.join(' ')}`) }

/**
 * Логує рядок виводу гри (stdout або stderr).
 * @param {'out'|'err'} stream
 * @param {Buffer|string} data
 */
function game(stream, data) {
    const tag = stream === 'err' ? 'GAME/ERR' : 'GAME/OUT'
    data.toString().split('\n').forEach(line => {
        const l = line.trim()
        if (l) _write(`[${_ts()}] [${tag}] ${l}`)
    })
}

/** Логує початок запуску клієнта */
function launchStart(serverId, javaExe, ram) {
    _write('')
    _write(`--- Launch: ${serverId}  java=${javaExe}  ram=${ram} ---`)
}

/** Логує завершення процесу гри */
function launchEnd(serverId, code, elapsed) {
    _write(`--- Exit:  ${serverId}  code=${code}  elapsed=${elapsed}ms ---`)
    _write('')
}

module.exports = { init, getLogPath, info, warn, error, game, launchStart, launchEnd }
