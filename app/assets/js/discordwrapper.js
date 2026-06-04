// Work in progress
const { LoggerUtil } = require('helios-core')

const logger = LoggerUtil.getLogger('DiscordWrapper')

const { Client } = require('discord-rpc-patch')

const Lang = require('./langloader')

let client
let activity

exports.initRPC = function(genSettings, servSettings, initialDetails = Lang.queryJS('discord.waiting')){
    client = new Client({ transport: 'ipc' })

    activity = {
        details: initialDetails,
        state: Lang.queryJS('discord.state', {shortId: servSettings.shortId}),
        largeImageKey: servSettings.largeImageKey,
        largeImageText: servSettings.largeImageText,
        smallImageKey: genSettings.smallImageKey,
        smallImageText: genSettings.smallImageText,
        startTimestamp: new Date().getTime(),
        instance: false
    }

    client.on('ready', () => {
        logger.info('Discord RPC Connected')
        client.setActivity(activity)
    })
    
    client.login({clientId: genSettings.clientId}).catch(error => {
        // Use optional chaining + empty-string fallback: some Discord IPC
        // rejections come back as a string or a plain object without `.message`,
        // and the old `error.message.includes(...)` blew up with a TypeError
        // — which itself triggered an unhandled rejection on every launch
        // without Discord installed.
        const msg = (error && error.message) || String(error || '')
        if(msg.includes('ENOENT')) {
            logger.info('Unable to initialize Discord Rich Presence, no client detected.')
        } else {
            logger.info('Unable to initialize Discord Rich Presence: ' + msg, error)
        }
    })
}

exports.updateDetails = function(details){
    if(!client || !activity) return
    try {
        activity.details = details
        const _p = client.setActivity(activity)
        if(_p && typeof _p.catch === 'function') _p.catch(e => {
            logger.warn('Error updating Discord activity (async):', e.message)
        })
    } catch(e) {
        logger.warn('Error updating Discord activity:', e.message)
    }
}

exports.shutdownRPC = function(){
    if(!client) return
    const _c = client
    client = null   // null immediately so updateDetails stops working
    activity = null
    try {
        // clearActivity/destroy return Promises — suppress rejections when socket is already closed
        if(_c.clearActivity) Promise.resolve(_c.clearActivity()).catch(() => {})
    } catch(e) {
        logger.warn('Error clearing Discord activity:', e.message)
    }
    try {
        if(_c.destroy) Promise.resolve(_c.destroy()).catch(() => {})
    } catch(e) {
        logger.warn('Error destroying Discord client:', e.message)
    }
}