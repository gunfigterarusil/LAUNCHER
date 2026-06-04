/**
 * Мінімальний читач/записувач servers.dat (Minecraft NBT формат).
 * Підтримує лише операції потрібні для додавання серверів.
 */

const fs = require('fs-extra')

// ─── NBT типи ────────────────────────────────────────────────────────────────
const TAG = { END:0, BYTE:1, SHORT:2, INT:3, LONG:4, FLOAT:5, DOUBLE:6,
              BYTE_ARRAY:7, STRING:8, LIST:9, COMPOUND:10, INT_ARRAY:11, LONG_ARRAY:12 }

// ─── Читання ─────────────────────────────────────────────────────────────────

function readString(buf, offset) {
    const len = buf.readUInt16BE(offset)
    const str = buf.slice(offset + 2, offset + 2 + len).toString('utf8')
    return { value: str, next: offset + 2 + len }
}

/**
 * Пропускає значення тегу заданого типу (без читання імені).
 * Повертає offset після значення.
 */
function skipValue(buf, offset, type) {
    switch (type) {
        case TAG.BYTE:       return offset + 1
        case TAG.SHORT:      return offset + 2
        case TAG.INT:        return offset + 4
        case TAG.LONG:       return offset + 8
        case TAG.FLOAT:      return offset + 4
        case TAG.DOUBLE:     return offset + 8
        case TAG.BYTE_ARRAY: return offset + 4 + buf.readInt32BE(offset)
        case TAG.STRING: {
            const len = buf.readUInt16BE(offset)
            return offset + 2 + len
        }
        case TAG.LIST: {
            const elemType = buf[offset]
            const count = buf.readInt32BE(offset + 1)
            let pos = offset + 5
            for (let i = 0; i < count; i++) pos = skipValue(buf, pos, elemType)
            return pos
        }
        case TAG.COMPOUND: {
            let pos = offset
            while (pos < buf.length) {
                const t = buf[pos++]
                if (t === TAG.END) break
                const nl = buf.readUInt16BE(pos); pos += 2 + nl
                pos = skipValue(buf, pos, t)
            }
            return pos
        }
        case TAG.INT_ARRAY:  return offset + 4 + buf.readInt32BE(offset) * 4
        case TAG.LONG_ARRAY: return offset + 4 + buf.readInt32BE(offset) * 8
        default: throw new Error(`Unknown NBT type: ${type}`)
    }
}

/**
 * Читає список серверів з servers.dat.
 * Повертає масив об'єктів {name, ip}.
 */
function parseServersDat(buf) {
    // Структура: TAG_Compound(0A) + name_len(00 00) + [tags] + TAG_END(00)
    let offset = 3 // skip root compound header

    while (offset < buf.length) {
        const type = buf[offset++]
        if (type === TAG.END) break
        const { value: name, next } = readString(buf, offset)
        offset = next

        if (type === TAG.LIST && name === 'servers') {
            const elemType = buf[offset]
            const count = buf.readInt32BE(offset + 1)
            offset += 5
            const servers = []
            for (let i = 0; i < count; i++) {
                const server = {}
                while (offset < buf.length) {
                    const t = buf[offset++]
                    if (t === TAG.END) break
                    const { value: k, next: n } = readString(buf, offset)
                    offset = n
                    if (t === TAG.STRING) {
                        const { value: v, next: n2 } = readString(buf, offset)
                        server[k] = v
                        offset = n2
                    } else if (t === TAG.BYTE) {
                        server[k] = buf[offset++]
                    } else {
                        offset = skipValue(buf, offset, t)
                    }
                }
                servers.push(server)
            }
            return servers
        } else {
            offset = skipValue(buf, offset, type)
        }
    }
    return []
}

// ─── Запис ───────────────────────────────────────────────────────────────────

function encodeString(name, value) {
    const nameBuf  = Buffer.from(name, 'utf8')
    const valueBuf = Buffer.from(value, 'utf8')
    const out = Buffer.allocUnsafe(1 + 2 + nameBuf.length + 2 + valueBuf.length)
    let o = 0
    out[o++] = TAG.STRING
    out.writeUInt16BE(nameBuf.length, o); o += 2
    nameBuf.copy(out, o); o += nameBuf.length
    out.writeUInt16BE(valueBuf.length, o); o += 2
    valueBuf.copy(out, o)
    return out
}

function encodeServerEntry(name, ip) {
    return Buffer.concat([
        encodeString('name', name),
        encodeString('ip', ip),
        Buffer.from([TAG.END])
    ])
}

/**
 * Записує servers.dat з переданим списком серверів.
 * @param {{name:string, ip:string}[]} servers
 */
function writeServersDat(servers) {
    const listName = Buffer.from('servers', 'utf8')

    // TAG_List header
    const listHeader = Buffer.allocUnsafe(1 + 2 + listName.length + 1 + 4)
    let o = 0
    listHeader[o++] = TAG.LIST
    listHeader.writeUInt16BE(listName.length, o); o += 2
    listName.copy(listHeader, o); o += listName.length
    listHeader[o++] = TAG.COMPOUND
    listHeader.writeInt32BE(servers.length, o)

    return Buffer.concat([
        Buffer.from([TAG.COMPOUND, 0x00, 0x00]), // root compound, empty name
        listHeader,
        ...servers.map(s => encodeServerEntry(s.name, s.ip)),
        Buffer.from([TAG.END]) // end root compound
    ])
}

// ─── Публічний API ────────────────────────────────────────────────────────────

/**
 * Переконується що сервер є у servers.dat.
 * Якщо файл не існує — створює його.
 * Якщо існує але сервера немає — додає без видалення існуючих.
 * @param {string} filePath  Шлях до servers.dat
 * @param {string} name      Назва сервера (відображається в списку)
 * @param {string} ip        Адреса: "host:port"
 * @returns {boolean} true якщо були зроблені зміни
 */
function ensureServer(filePath, name, ip) {
    let servers = []

    if (fs.existsSync(filePath)) {
        try {
            const existing = parseServersDat(fs.readFileSync(filePath))
            // Перевіряємо чи сервер вже є
            if (existing.some(s => s.ip === ip)) return false
            servers = existing
        } catch(err) {
            // Пошкоджений файл — починаємо з нуля
            console.warn('[ServersDat] Cannot parse existing servers.dat:', err.message)
        }
    }

    // Додаємо наш сервер першим у списку
    servers.unshift({ name, ip })
    fs.writeFileSync(filePath, writeServersDat(servers))
    return true
}

module.exports = { ensureServer, parseServersDat, writeServersDat }
