/**
 * Post-build script: packages app.asar as a lightweight update artifact.
 *
 * Run automatically via `postdist` npm hook after `npm run dist`.
 *
 * What it does:
 *   1. Copies dist/win-unpacked/resources/app.asar → dist/app-{version}.asar
 *   2. Computes SHA512 for integrity verification
 *   3. Appends asarUpdate section to dist/latest.yml so the launcher knows
 *      a small code-only update is available (~8 MB vs ~164 MB full installer)
 *
 * The launcher (index.js forceUpdate handler) checks asarUpdate.electronVersion.
 * If it matches the running Electron version → ASAR swap (tiny download).
 * If it differs → full installer download (Electron runtime also changed).
 */

'use strict'

const fs     = require('fs')
const path   = require('path')
const crypto = require('crypto')

const ROOT = path.join(__dirname, '..')
const pkg  = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const version         = pkg.version
const electronVersion = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version }
    catch(_) { return require('process').versions.electron || 'unknown' }
})()

const asarSrc  = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar')
const asarDest = path.join(ROOT, 'dist', `app-${version}.asar`)
const latestYml = path.join(ROOT, 'dist', 'latest.yml')

if (!fs.existsSync(asarSrc)) {
    console.error('[pack-asar] app.asar not found at:', asarSrc)
    console.error('[pack-asar] Run `npm run dist` first.')
    process.exit(1)
}

// ── Copy app.asar ─────────────────────────────────────────────────────────────
fs.copyFileSync(asarSrc, asarDest)
const asarSize   = fs.statSync(asarDest).size
const asarSha512 = crypto.createHash('sha512').update(fs.readFileSync(asarDest)).digest('base64')

// ── Append asarUpdate section to latest.yml ───────────────────────────────────
if (!fs.existsSync(latestYml)) {
    console.warn('[pack-asar] latest.yml not found — skipping YAML update')
} else {
    let yml = fs.readFileSync(latestYml, 'utf8').trimEnd()
    // Remove any existing asarUpdate block (idempotent)
    yml = yml.replace(/\n\nasarUpdate:[\s\S]*$/, '')
    yml += `\n\n# ASAR-only update (code changes only, no Electron runtime update needed)\nasarUpdate:\n`
    yml += `  url: app-${version}.asar\n`
    yml += `  sha512: ${asarSha512}\n`
    yml += `  size: ${asarSize}\n`
    yml += `  electronVersion: ${electronVersion}\n`
    fs.writeFileSync(latestYml, yml + '\n')
}

const sizeMB = (asarSize / 1024 / 1024).toFixed(1)
console.log(`[pack-asar] ✓ app-${version}.asar  ${sizeMB} MB  (electron ${electronVersion})`)
console.log(`[pack-asar] ✓ latest.yml updated with asarUpdate section`)
console.log(`[pack-asar] Upload to server: app-${version}.asar + latest.yml`)
