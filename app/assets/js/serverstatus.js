/**
 * Server status wrapper.
 *
 * Historically this file implemented the **legacy** Server List Ping protocol
 * (0xFE 0x01, deprecated by Mojang in 1.7 from 2013). Many modern hosts —
 * Aternos, Apex Hosting, BungeeCord with legacy ping disabled — reject those
 * packets and the server falsely appeared offline.
 *
 * The current code in landing.js already uses helios-core's modern impl
 * (`getServerStatus` from helios-core/mojang) directly, so this module is
 * mostly historical. We keep it as a thin compat wrapper:
 *   - signature `getStatus(address, port)` is preserved
 *   - return shape (online, version, motd, onlinePlayers, maxPlayers) preserved
 *   - underlying request now uses the same modern protocol the rest of the
 *     launcher uses, via helios-core's `getServerStatus`
 *
 * Any external code still calling `require('./serverstatus').getStatus(...)`
 * therefore upgrades to modern protocol without any other change.
 */

'use strict'

const { getServerStatus } = require('helios-core/mojang')

// Default protocol id for the handshake packet. 47 = Minecraft 1.8 — high
// enough to be understood by every server >= 1.7, low enough that bleeding-edge
// servers still respond with status (the server uses this only to format its
// version string in the response).
const DEFAULT_PROTOCOL = 47

/**
 * Retrieves the status of a Minecraft server using the modern (1.7+) protocol.
 *
 * @param {string} address The server hostname.
 * @param {number} [port=25565] The server port.
 * @returns {Promise<{ online: boolean, version?: string, motd?: string, onlinePlayers?: number, maxPlayers?: number }>}
 */
exports.getStatus = async function(address, port = 25565) {
    if (port == null || port === '') port = 25565
    if (typeof port === 'string') port = parseInt(port, 10)

    try {
        const result = await getServerStatus(DEFAULT_PROTOCOL, address, port)

        // Description may arrive as a plain string OR as a "chat component" tree
        // ({ text, extra: [...] }) — flatten to a single string for the UI.
        let motd = ''
        if (typeof result.description === 'string') {
            motd = result.description
        } else if (result.description && typeof result.description === 'object') {
            motd = result.description.text || ''
            if (Array.isArray(result.description.extra)) {
                for (const part of result.description.extra) {
                    if (typeof part === 'string') motd += part
                    else if (part && typeof part.text === 'string') motd += part.text
                }
            }
        }

        return {
            online:        true,
            version:       result.version?.name || '',
            motd,
            onlinePlayers: result.players?.online ?? 0,
            maxPlayers:    result.players?.max ?? 0
        }
    } catch (err) {
        // Match the old API: throw the error object up to the caller so they
        // can branch on err.code (ENOTFOUND, ECONNREFUSED, ETIMEDOUT, ...).
        throw err
    }
}
