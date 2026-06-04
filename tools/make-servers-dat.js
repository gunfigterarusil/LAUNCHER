#!/usr/bin/env node
/**
 * make-servers-dat.js — generate a ready-to-ship Minecraft servers.dat.
 *
 * This is meant to be run ONCE by the server admin when setting up the
 * client distribution. The resulting servers.dat file is then uploaded to
 * the update server and referenced from distribution.json as a Type: File
 * module — see tools/README-servers-dat.md for the full recipe.
 *
 * Why pre-generate instead of writing it at launch time?
 *   - One source of truth (the file on the update server).
 *   - Helios-core handles download, MD5 verification, and retry for free.
 *   - If a player deletes the entry from in-game UI, the next launch's
 *     fullRepair sees the missing/changed file and restores it.
 *   - No NBT serializer running in the launcher → one less place for bugs.
 *
 * Usage:
 *   node tools/make-servers-dat.js "<display name>" "<host>:<port>" [output]
 *
 *   "<output>" defaults to ./servers.dat in the current directory.
 *
 * Examples:
 *   node tools/make-servers-dat.js "GummerCraft" "play.gummercraft.fun:25565"
 *   node tools/make-servers-dat.js "GummerCraft MCCS" "149.202.83.15:25566" out/mccs.dat
 *
 * After generating the file, compute its MD5 (printed automatically) and
 * paste it into the corresponding distribution.json module entry.
 */

'use strict'

const fs     = require('fs')
const path   = require('path')
const crypto = require('crypto')

// ─── NBT writer (matches the format Minecraft expects for servers.dat) ──────
const TAG = { END: 0, BYTE: 1, STRING: 8, LIST: 9, COMPOUND: 10 }

function encString(name, value) {
    const nameBuf  = Buffer.from(name,  'utf8')
    const valueBuf = Buffer.from(value, 'utf8')
    const out = Buffer.alloc(1 + 2 + nameBuf.length + 2 + valueBuf.length)
    let o = 0
    out[o++] = TAG.STRING
    out.writeUInt16BE(nameBuf.length, o);  o += 2; nameBuf.copy(out, o);  o += nameBuf.length
    out.writeUInt16BE(valueBuf.length, o); o += 2; valueBuf.copy(out, o)
    return out
}

function encByte(name, value) {
    const nameBuf = Buffer.from(name, 'utf8')
    const out = Buffer.alloc(1 + 2 + nameBuf.length + 1)
    let o = 0
    out[o++] = TAG.BYTE
    out.writeUInt16BE(nameBuf.length, o); o += 2; nameBuf.copy(out, o); o += nameBuf.length
    out[o] = value & 0xff
    return out
}

function encServerEntry(name, ip) {
    return Buffer.concat([
        encString('name', name),
        encString('ip',   ip),
        // acceptTextures: 1 = "always accept" — silences the server resource-pack
        // prompt that some 1.16+ servers send. If you'd rather players be asked,
        // change this to 0 ("prompt") or omit the field entirely.
        encByte('acceptTextures', 1),
        Buffer.from([TAG.END])
    ])
}

function buildServersDat(servers) {
    // Root compound (unnamed) → TAG_List "servers" of TAG_Compound → entries → END
    const listName = Buffer.from('servers', 'utf8')
    const listHeader = Buffer.alloc(1 + 2 + listName.length + 1 + 4)
    let o = 0
    listHeader[o++] = TAG.LIST
    listHeader.writeUInt16BE(listName.length, o); o += 2; listName.copy(listHeader, o); o += listName.length
    listHeader[o++] = TAG.COMPOUND
    listHeader.writeInt32BE(servers.length, o)

    return Buffer.concat([
        Buffer.from([TAG.COMPOUND, 0x00, 0x00]),          // root compound, no name
        listHeader,
        ...servers.map(s => encServerEntry(s.name, s.ip)),
        Buffer.from([TAG.END])                             // close root
    ])
}

// ─── CLI ──────────────────────────────────────────────────────────────────────
const [,, displayName, address, outputArg] = process.argv

if (!displayName || !address) {
    console.error('Usage: node make-servers-dat.js "<display name>" "<host>:<port>" [output]')
    console.error('Example: node make-servers-dat.js "GummerCraft" "play.gummercraft.fun:25565"')
    process.exit(1)
}

const outPath = outputArg
    ? path.resolve(outputArg)
    : path.resolve(process.cwd(), 'servers.dat')

// Allow comma-separated multiple servers: "Main:host1:port1,PvP:host2:port2"
// (rarely needed, but useful when a single client connects to a hub + minigames.)
const servers = displayName.includes(',') && address.includes(',')
    ? displayName.split(',').map((n, i) => ({
          name: n.trim(),
          ip:   address.split(',')[i].trim()
      }))
    : [{ name: displayName, ip: address }]

const buf = buildServersDat(servers)
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, buf)

const md5  = crypto.createHash('md5').update(buf).digest('hex')
const size = buf.length

console.log(`✓ Wrote ${size} bytes to ${outPath}`)
console.log(``)
console.log(`Add this to distribution.json (under the server's "modules" array):`)
console.log(``)
console.log(JSON.stringify({
    id:   'gummercraft.client:servers-dat:1',   // bump the trailing :N when you rebuild
    name: 'Server List',
    type: 'File',
    artifact: {
        size,
        MD5:  md5,
        url:  'http://149.202.83.15:8089/files/servers.dat',   // ← upload the file here
        path: 'servers.dat'
    }
}, null, 2))
