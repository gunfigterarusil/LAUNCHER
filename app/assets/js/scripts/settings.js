// Requirements
const os     = require('os')
const semver = require('semver')

const DropinModUtil  = require('./assets/js/dropinmodutil')
const { MSFT_OPCODE, MSFT_REPLY_TYPE, MSFT_ERROR } = require('./assets/js/ipcconstants')
const fsExtra = require('fs-extra')
const pathMod = require('path')

// Import helios-core/java if not already available from landing.js global scope
if(typeof validateSelectedJvm === 'undefined') {
    const _javaImports = require('helios-core/java')
    Object.assign(window, {
        validateSelectedJvm: _javaImports.validateSelectedJvm,
        ensureJavaDirIsRoot: _javaImports.ensureJavaDirIsRoot,
        javaExecFromRoot: _javaImports.javaExecFromRoot,
        discoverBestJvmInstallation: _javaImports.discoverBestJvmInstallation,
        latestOpenJDK: _javaImports.latestOpenJDK,
        extractJdk: _javaImports.extractJdk
    })
}

// Fallback for isDisplayableError (declared in landing.js from helios-core/common)
if(typeof isDisplayableError === 'undefined') {
const _commonImports = require('helios-core/common')
window.isDisplayableError = _commonImports.isDisplayableError
window.RestResponseStatus = _commonImports.RestResponseStatus
window.validateLocalFile = _commonImports.validateLocalFile
}

const settingsState = {
    invalid: new Set()
}

function bindSettingsSelect(){
    for(let ele of document.getElementsByClassName('settingsSelectContainer')) {
        const selectedDiv = ele.getElementsByClassName('settingsSelectSelected')[0]

        selectedDiv.onclick = (e) => {
            e.stopPropagation()
            closeSettingsSelect(e.target)
            e.target.nextElementSibling.toggleAttribute('hidden')
            e.target.classList.toggle('select-arrow-active')
        }
    }
}

function closeSettingsSelect(el){
    for(let ele of document.getElementsByClassName('settingsSelectContainer')) {
        const selectedDiv = ele.getElementsByClassName('settingsSelectSelected')[0]
        const optionsDiv = ele.getElementsByClassName('settingsSelectOptions')[0]

        if(!(selectedDiv === el)) {
            selectedDiv.classList.remove('select-arrow-active')
            optionsDiv.setAttribute('hidden', '')
        }
    }
}

/* If the user clicks anywhere outside the select box,
then close all select boxes: */
document.addEventListener('click', closeSettingsSelect)

bindSettingsSelect()


function bindFileSelectors(){
    for(let ele of document.getElementsByClassName('settingsFileSelButton')){
        
        ele.onclick = async e => {
            const isJavaExecSel = ele.id === 'settingsJavaExecSel'
            const directoryDialog = ele.hasAttribute('dialogDirectory') && ele.getAttribute('dialogDirectory') == 'true'
            const properties = directoryDialog ? ['openDirectory', 'createDirectory'] : ['openFile']

            const options = {
                properties
            }

            if(ele.hasAttribute('dialogTitle')) {
                options.title = ele.getAttribute('dialogTitle')
            }

            if(isJavaExecSel && process.platform === 'win32') {
                options.filters = [
                    { name: Lang.queryJS('settings.fileSelectors.executables'), extensions: ['exe'] },
                    { name: Lang.queryJS('settings.fileSelectors.allFiles'), extensions: ['*'] }
                ]
            }

            const res = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), options)
            if(!res.canceled) {
                ele.previousElementSibling.value = res.filePaths[0]
                if(isJavaExecSel) {
                    await populateJavaExecDetails(ele.previousElementSibling.value)
                }
            }
        }
    }
}

bindFileSelectors()


/**
 * General Settings Functions
 */

/**
  * Bind value validators to the settings UI elements. These will
  * validate against the criteria defined in the ConfigManager (if
  * any). If the value is invalid, the UI will reflect this and saving
  * will be disabled until the value is corrected. This is an automated
  * process. More complex UI may need to be bound separately.
  */
function initSettingsValidators(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v, index, arr) => {
        const vFn = ConfigManager['validate' + v.getAttribute('cValue')]
        if(typeof vFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    v.addEventListener('keyup', (e) => {
                        const v = e.target
                        if(!vFn(v.value)){
                            settingsState.invalid.add(v.id)
                            v.setAttribute('error', '')
                            settingsSaveDisabled(true)
                        } else {
                            if(v.hasAttribute('error')){
                                v.removeAttribute('error')
                                settingsState.invalid.delete(v.id)
                                if(settingsState.invalid.size === 0){
                                    settingsSaveDisabled(false)
                                }
                            }
                        }
                    })
                }
            }
        }

    })
}

/**
 * Load configuration values onto the UI. This is an automated process.
 */
async function initSettingsValues(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')

    for(const v of sEls) {
        const cVal = v.getAttribute('cValue')
        const serverDependent = v.hasAttribute('serverDependent') // Means the first argument is the server id.
        const gFn = ConfigManager['get' + cVal]
        const gFnOpts = []
        if(serverDependent) {
            gFnOpts.push(ConfigManager.getSelectedServer())
        }
        if(typeof gFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    // Special Conditions
                    if(cVal === 'JavaExecutable'){
                        v.value = gFn.apply(null, gFnOpts)
                        await populateJavaExecDetails(v.value)
                    } else if (cVal === 'DataDirectory'){
                        v.value = gFn.apply(null, gFnOpts)
                    } else if(cVal === 'JVMOptions'){
                        v.value = gFn.apply(null, gFnOpts).join(' ')
                    } else {
                        v.value = gFn.apply(null, gFnOpts)
                    }
                } else if(v.type === 'checkbox'){
                    v.checked = gFn.apply(null, gFnOpts)
                }
            } else if(v.tagName === 'DIV'){
                if(v.classList.contains('rangeSlider')){
                    // Special Conditions
                    if(cVal === 'MinRAM' || cVal === 'MaxRAM'){
                        let val = gFn.apply(null, gFnOpts)
                        // Convert stored string ('4G', '2048M') → GB number
                        let gbVal
                        if(typeof val === 'string' && val.toUpperCase().endsWith('M')){
                            gbVal = Number(val.slice(0, -1)) / 1024
                        } else {
                            gbVal = Number.parseFloat(val)
                        }
                        if(isNaN(gbVal)) gbVal = 2

                        // Clamp only to physical RAM (no free-RAM limit — user decides how much to use)
                        // absMin prevents negative/zero values; absMax prevents values > total installed
                        const absMax = ConfigManager.getAbsoluteMaxRAM()
                        const absMin = ConfigManager.getAbsoluteMinRAM()
                        gbVal = Math.min(Math.max(gbVal, absMin), absMax)

                        v.setAttribute('value', gbVal)
                    } else {
                        v.setAttribute('value', Number.parseFloat(gFn.apply(null, gFnOpts)))
                    }
                }
            }
        }
    }

}

/**
 * Save the settings values.
 */
function saveSettingsValues(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v, index, arr) => {
        const cVal = v.getAttribute('cValue')
        const serverDependent = v.hasAttribute('serverDependent') // Means the first argument is the server id.
        const sFn = ConfigManager['set' + cVal]
        const sFnOpts = []
        if(serverDependent) {
            sFnOpts.push(ConfigManager.getSelectedServer())
        }
        if(typeof sFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    // Special Conditions
                    if(cVal === 'JVMOptions'){
                        if(!v.value.trim()) {
                            sFnOpts.push([])
                            sFn.apply(null, sFnOpts)
                        } else {
                            sFnOpts.push(v.value.trim().split(/\s+/))
                            sFn.apply(null, sFnOpts)
                        }
                    } else {
                        sFnOpts.push(v.value)
                        sFn.apply(null, sFnOpts)
                    }
                } else if(v.type === 'checkbox'){
                    sFnOpts.push(v.checked)
                    sFn.apply(null, sFnOpts)
                    // Special Conditions
                    if(cVal === 'AllowPrerelease'){
                        changeAllowPrerelease(v.checked)
                    }
                }
            } else if(v.tagName === 'DIV'){
                if(v.classList.contains('rangeSlider')){
                    // Special Conditions
                    if(cVal === 'MinRAM' || cVal === 'MaxRAM'){
                        let val = Number(v.getAttribute('value'))
                        // MinRAM tracks MaxRAM (Xms = Xmx for simplicity)
                        if(cVal === 'MinRAM'){
                            val = Number(settingsMaxRAMRange.getAttribute('value'))
                        }
                        // Clamp to physical RAM ceiling — prevents saving "500G" on a 16G machine
                        const absMax = ConfigManager.getAbsoluteMaxRAM(
                            v.hasAttribute('serverDependent')
                                ? (() => {
                                    try {
                                        return DistroAPI.getDistributionSync?.()
                                            ?.getServerById(ConfigManager.getSelectedServer())
                                            ?.rawServer?.javaOptions?.ram
                                    } catch(_) { return undefined }
                                })()
                                : undefined
                        )
                        if (val > absMax) val = absMax
                        if (val < 0.5)    val = 0.5   // minimum 512 MB

                        if(val%1 > 0){
                            val = Math.round(val*1024) + 'M'
                        } else {
                            val = val + 'G'
                        }

                        sFnOpts.push(val)
                        sFn.apply(null, sFnOpts)
                    } else {
                        sFnOpts.push(v.getAttribute('value'))
                        sFn.apply(null, sFnOpts)
                    }
                }
            }
        }
    })
}

let selectedSettingsTab = 'settingsTabAccount'

/**
 * Modify the settings container UI when the scroll threshold reaches
 * a certain poin.
 * 
 * @param {UIEvent} e The scroll event.
 */
function settingsTabScrollListener(e){
    if(e.target.scrollTop > Number.parseFloat(getComputedStyle(e.target.firstElementChild).marginTop)){
        document.getElementById('settingsContainer').setAttribute('scrolled', '')
    } else {
        document.getElementById('settingsContainer').removeAttribute('scrolled')
    }
}

/**
 * Bind functionality for the settings navigation items.
 */
function setupSettingsTabs(){
    Array.from(document.getElementsByClassName('settingsNavItem')).map((val) => {
        if(val.hasAttribute('rSc')){
            val.onclick = () => {
                settingsNavItemListener(val)
            }
        }
    })
}

/**
 * Settings nav item onclick lisener. Function is exposed so that
 * other UI elements can quickly toggle to a certain tab from other views.
 * 
 * @param {Element} ele The nav item which has been clicked.
 * @param {boolean} fade Optional. True to fade transition.
 */
function settingsNavItemListener(ele, fade = true){
    if(ele.hasAttribute('selected')){
        return
    }
    const navItems = document.getElementsByClassName('settingsNavItem')
    for(let i=0; i<navItems.length; i++){
        if(navItems[i].hasAttribute('selected')){
            navItems[i].removeAttribute('selected')
        }
    }
    ele.setAttribute('selected', '')
    let prevTab = selectedSettingsTab
    selectedSettingsTab = ele.getAttribute('rSc')

    // Stop RAM status refresh when leaving the Java tab
    if (prevTab === 'settingsTabJava') stopMemoryStatusRefresh()

    document.getElementById(prevTab).onscroll = null
    document.getElementById(selectedSettingsTab).onscroll = settingsTabScrollListener

    if(fade){
        $(`#${prevTab}`).fadeOut(250, () => {
            $(`#${selectedSettingsTab}`).fadeIn({
                duration: 250,
                start: () => {
                    settingsTabScrollListener({
                        target: document.getElementById(selectedSettingsTab)
                    })
                }
            })
        })
    } else {
        $(`#${prevTab}`).hide(0, () => {
            $(`#${selectedSettingsTab}`).show({
                duration: 0,
                start: () => {
                    settingsTabScrollListener({
                        target: document.getElementById(selectedSettingsTab)
                    })
                }
            })
        })
    }
}

const settingsNavDone = document.getElementById('settingsNavDone')

/**
 * Set if the settings save (done) button is disabled.
 * 
 * @param {boolean} v True to disable, false to enable.
 */
function settingsSaveDisabled(v){
    if(settingsNavDone) settingsNavDone.disabled = v
}

function fullSettingsSave() {
    saveSettingsValues()
    saveModConfiguration()
    ConfigManager.save()
    saveDropinModConfiguration()
    saveShaderpackSettings()
}

/* Closes the settings view and saves all data. */
if(settingsNavDone) {
    settingsNavDone.onclick = () => {
        fullSettingsSave()
        switchView(getCurrentView(), VIEWS.landing)
    }
}

/**
 * Account Management Tab
 */

const msftLoginLogger = LoggerUtil.getLogger('Microsoft Login')
const msftLogoutLogger = LoggerUtil.getLogger('Microsoft Logout')

// Bind the add mojang account button.
const _addMojangBtn = document.getElementById('settingsAddMojangAccount')
if(_addMojangBtn) {
    _addMojangBtn.onclick = (e) => {
        switchView(getCurrentView(), VIEWS.login, 500, 500, () => {
            loginViewOnCancel = VIEWS.settings
            loginViewOnSuccess = VIEWS.settings
            loginViewCancelEnabled(true)
        })
    }
}

// Bind the add microsoft account button.
const _addMsftBtn = document.getElementById('settingsAddMicrosoftAccount')
if(_addMsftBtn) {
    _addMsftBtn.onclick = (e) => {
        switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
            ipcRenderer.send(MSFT_OPCODE.OPEN_LOGIN, VIEWS.settings, VIEWS.settings)
        })
    }
}

// Bind reply for Microsoft Login.
ipcRenderer.on(MSFT_OPCODE.REPLY_LOGIN, (_, ...arguments_) => {
    if (arguments_[0] === MSFT_REPLY_TYPE.ERROR) {

        const viewOnClose = arguments_[2]
        console.log(arguments_)
        switchView(getCurrentView(), viewOnClose, 500, 500, () => {

            if(arguments_[1] === MSFT_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLoginLogger.info('Login cancelled by user.')
                return
            }

            // Unexpected error.
            setOverlayContent(
                Lang.queryJS('settings.msftLogin.errorTitle'),
                Lang.queryJS('settings.msftLogin.errorMessage'),
                Lang.queryJS('settings.msftLogin.okButton')
            )
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === MSFT_REPLY_TYPE.SUCCESS) {
        const queryMap = arguments_[1]
        const viewOnClose = arguments_[2]

        // Error from request to Microsoft.
        if (Object.prototype.hasOwnProperty.call(queryMap, 'error')) {
            switchView(getCurrentView(), viewOnClose, 500, 500, () => {
                // TODO Dont know what these errors are. Just show them I guess.
                // This is probably if you messed up the app registration with Azure.      
                let error = queryMap.error // Error might be 'access_denied' ?
                let errorDesc = queryMap.error_description
                console.log('Error getting authCode, is Azure application registered correctly?')
                console.log(error)
                console.log(errorDesc)
                console.log('Full query map: ', queryMap)
                setOverlayContent(
                    error,
                    errorDesc,
                    Lang.queryJS('settings.msftLogin.okButton')
                )
                setOverlayHandler(() => {
                    toggleOverlay(false)
                })
                toggleOverlay(true)

            })
        } else {

            msftLoginLogger.info('Acquired authCode, proceeding with authentication.')

            const authCode = queryMap.code
            AuthManager.addMicrosoftAccount(authCode).then(async (value) => {

                setSelectedAccount(value.uuid)

                // 🔥 ВІДРАЗУ В МЕНЮ
                switchView(getCurrentView(), VIEWS.landing, 400, 400, async () => {
                    await prepareSettings(true)
                })
            })
                .catch((displayableError) => {

                    let actualDisplayableError
                    if(isDisplayableError(displayableError)) {
                        msftLoginLogger.error('Error while logging in.', displayableError)
                        actualDisplayableError = displayableError
                    } else {
                        // Uh oh.
                        msftLoginLogger.error('Unhandled error during login.', displayableError)
                        actualDisplayableError = Lang.queryJS('login.error.unknown')
                    }

                    switchView(getCurrentView(), viewOnClose, 500, 500, () => {
                        setOverlayContent(actualDisplayableError.title, actualDisplayableError.desc, Lang.queryJS('login.tryAgain'))
                        setOverlayHandler(() => {
                            toggleOverlay(false)
                        })
                        toggleOverlay(true)
                    })
                })
        }
    }
})

/**
 * Bind functionality for the account selection buttons. If another account
 * is selected, the UI of the previously selected account will be updated.
 */
function bindAuthAccountSelect(){
    Array.from(document.getElementsByClassName('settingsAuthAccountSelect')).map((val) => {
        val.onclick = (e) => {
            if(val.hasAttribute('selected')){
                return
            }
            const selectBtns = document.getElementsByClassName('settingsAuthAccountSelect')
            for(let i=0; i<selectBtns.length; i++){
                if(selectBtns[i].hasAttribute('selected')){
                    selectBtns[i].removeAttribute('selected')
                    selectBtns[i].innerHTML = Lang.queryJS('settings.authAccountSelect.selectButton')
                    selectBtns[i].disabled = false
                }
            }
            val.setAttribute('selected', '')
            val.innerHTML = Lang.queryJS('settings.authAccountSelect.selectedButton')
            val.disabled = true
            setSelectedAccount(val.closest('.settingsAuthAccount').getAttribute('uuid'))
        }
    })
}

/**
 * Bind functionality for the log out button. If the logged out account was
 * the selected account, another account will be selected and the UI will
 * be updated accordingly.
 */
function bindAuthAccountLogOut(){
    Array.from(document.getElementsByClassName('settingsAuthAccountLogOut')).forEach((val) => {
        val.onclick = () => {

            const uuid = val.getAttribute('uuid') || val.closest('.settingsAuthAccount')?.getAttribute('uuid')

            if(!uuid) {
                console.error('UUID не знайдено')
                return
            }

            const isLastAccount = Object.keys(ConfigManager.getAuthAccounts()).length === 1

            if(isLastAccount){
                setOverlayContent(
                    Lang.queryJS('settings.authAccountLogout.lastAccountWarningTitle'),
                    Lang.queryJS('settings.authAccountLogout.lastAccountWarningMessage'),
                    Lang.queryJS('settings.authAccountLogout.confirmButton'),
                    Lang.queryJS('settings.authAccountLogout.cancelButton')
                )
                setOverlayHandler(() => {
                    executeLogOut(uuid, true)
                    toggleOverlay(false)
                })
                setDismissHandler(() => toggleOverlay(false))
                toggleOverlay(true, true)
            } else {
                executeLogOut(uuid, false)
            }
        }
    })
}
async function executeLogOut(uuid, isLast) {
    try {

        const acc = ConfigManager.getAuthAccount(uuid)

        if(!acc){
            console.error('Акаунт не знайдено:', uuid)
            return
        }

        // =========================
        // MICROSOFT
        // =========================
        if(acc.type === 'microsoft'){
            switchView(getCurrentView(), VIEWS.waiting, 300, 300, () => {
                ipcRenderer.send(MSFT_OPCODE.OPEN_LOGOUT, uuid, isLast)
            })
            return
        }

        // =========================
        // MOJANG / OFFLINE
        // =========================
        if(acc.type === 'mojang'){
            await AuthManager.removeMojangAccount(uuid)
        }

        // offline — просто видаляємо

        ConfigManager.removeAuthAccount(uuid)
        ConfigManager.save()

        // =========================
        // ПІСЛЯ LOGOUT
        // =========================
        if (isLast) {
            switchView(getCurrentView(), VIEWS.loginOptions, 400, 400, async () => {
                await prepareSettings(true)
            })
        } else {
            const remaining = ConfigManager.getAuthAccounts()
            const nextUuid = Object.keys(remaining)[0]

            if (nextUuid) {
                setSelectedAccount(nextUuid)
            }

            switchView(getCurrentView(), VIEWS.landing, 300, 300, async () => {
                await prepareSettings()
            })
        }

    } catch (err) {
        console.error('Logout error:', err)
        await prepareSettings()
    }
}

let msAccDomElementCache
/**
 * Process a log out.
 * 
 * @param {Element} val The log out button element.
 * @param {boolean} isLastAccount If this logout is on the last added account.
 */
function processLogOut(val, isLastAccount){
    const parent = val.closest('.settingsAuthAccount')
    const uuid = parent.getAttribute('uuid')
    const prevSelAcc = ConfigManager.getSelectedAccount()
    const targetAcc = ConfigManager.getAuthAccount(uuid)
    if(targetAcc.type === 'microsoft') {
        msAccDomElementCache = parent
        switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
            ipcRenderer.send(MSFT_OPCODE.OPEN_LOGOUT, uuid, isLastAccount)
        })
    } else {
        AuthManager.removeMojangAccount(uuid).then(() => {
            if(!isLastAccount && uuid === prevSelAcc.uuid){
                const selAcc = ConfigManager.getSelectedAccount()
                refreshAuthAccountSelected(selAcc.uuid)
                updateSelectedAccount(selAcc)
                validateSelectedAccount()
            }
            if(isLastAccount) {
                loginOptionsCancelEnabled(false)
                loginOptionsViewOnLoginSuccess = VIEWS.settings
                loginOptionsViewOnLoginCancel = VIEWS.loginOptions
                switchView(getCurrentView(), VIEWS.loginOptions)
            }
        })
        $(parent).fadeOut(250, () => {
            parent.remove()
        })
    }
}

// Bind reply for Microsoft Logout.
ipcRenderer.on(MSFT_OPCODE.REPLY_LOGOUT, (_, ...arguments_) => {
    if (arguments_[0] === MSFT_REPLY_TYPE.ERROR) {
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {

            if(arguments_.length > 1 && arguments_[1] === MSFT_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLogoutLogger.info('Logout cancelled by user.')
                return
            }

            // Unexpected error.
            setOverlayContent(
                Lang.queryJS('settings.msftLogout.errorTitle'),
                Lang.queryJS('settings.msftLogout.errorMessage'),
                Lang.queryJS('settings.msftLogout.okButton')
            )
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === MSFT_REPLY_TYPE.SUCCESS) {

        const uuid = arguments_[1]
        const isLastAccount = arguments_[2]

        ConfigManager.removeAuthAccount(uuid)
        ConfigManager.save()

        if (isLastAccount) {
            switchView(getCurrentView(), VIEWS.loginOptions, 400, 400, async () => {
                await prepareSettings(true)
            })
        } else {
            const remaining = ConfigManager.getAuthAccounts()
            const nextUuid = Object.keys(remaining)[0]

            if (nextUuid) {
                setSelectedAccount(nextUuid)
            }

            switchView(getCurrentView(), VIEWS.landing, 300, 300, async () => {
                await prepareSettings()
            })
        }
    }
})

/**
 * Refreshes the status of the selected account on the auth account
 * elements.
 * 
 * @param {string} uuid The UUID of the new selected account.
 */
function refreshAuthAccountSelected(uuid){
    Array.from(document.getElementsByClassName('settingsAuthAccount')).map((val) => {
        const selBtn = val.getElementsByClassName('settingsAuthAccountSelect')[0]
        if(uuid === val.getAttribute('uuid')){
            selBtn.setAttribute('selected', '')
            selBtn.disabled = true
            selBtn.innerHTML = Lang.queryJS('settings.authAccountSelect.selectedButton')
        } else {
            if(selBtn.hasAttribute('selected')){
                selBtn.removeAttribute('selected')
            }
            selBtn.disabled = false
            selBtn.innerHTML = Lang.queryJS('settings.authAccountSelect.selectButton')
        }
    })
}

const settingsCurrentMicrosoftAccounts = document.getElementById('settingsCurrentMicrosoftAccounts')
const settingsCurrentMojangAccounts = document.getElementById('settingsCurrentMojangAccounts')

/**
 * Escape a string for safe insertion into HTML text content or attribute values.
 * Prevents XSS from user-supplied strings (e.g. offline account usernames).
 * @param {string} str
 * @returns {string}
 */
function _escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * Add auth account elements for each one stored in the authentication database.
 */
function populateAuthAccounts(){

    const microsoftAccounts = ConfigManager.getMicrosoftAccounts()
    const mojangAccounts = ConfigManager.getMojangAccounts()
    const selectedAcc = ConfigManager.getSelectedAccount()
    const selectedUUID = selectedAcc ? selectedAcc.uuid : null

    // очищаємо списки
    settingsCurrentMicrosoftAccounts.innerHTML = ''
    settingsCurrentMojangAccounts.innerHTML = ''

    // =========================
    // MICROSOFT
    // =========================
    Object.keys(microsoftAccounts).forEach(uuid => {
        const acc = microsoftAccounts[uuid]

        const isSelected = uuid === selectedUUID

        const safeUsername = _escHtml(acc.username)
        const html = `
        <div class="settingsAuthAccount" uuid="${uuid}">
            <div class="settingsAuthAccountLeft">
                <img src="https://mc-heads.net/avatar/${encodeURIComponent(acc.username)}/40">
            </div>
            <div class="settingsAuthAccountRight">
                <div class="settingsAuthAccountDetails">
                    <div class="settingsAuthAccountName">${safeUsername}</div>
                    <div class="settingsAuthAccountType">Microsoft</div>
                </div>
                <div class="settingsAuthAccountActions">
                    <button class="settingsAuthAccountSelect" ${isSelected ? 'disabled' : ''}>
                        ${isSelected ? 'Обрано' : 'Обрати'}
                    </button>
                    <button class="settingsAuthAccountLogOut" uuid="${uuid}">
                        Вийти
                    </button>
                </div>
            </div>
        </div>
        `

        settingsCurrentMicrosoftAccounts.innerHTML += html
    })

    // =========================
    // MOJANG / OFFLINE
    // =========================
    Object.keys(mojangAccounts).forEach(uuid => {
        const acc = mojangAccounts[uuid]

        const isSelected = uuid === selectedUUID
        const isOffline = acc.type === 'offline'

        const safeUsername = _escHtml(acc.username)
        const html = `
        <div class="settingsAuthAccount" uuid="${uuid}">
            <div class="settingsAuthAccountLeft">
                <img src="https://mc-heads.net/avatar/${encodeURIComponent(acc.username)}/40">
            </div>
            <div class="settingsAuthAccountRight">
                <div class="settingsAuthAccountDetails">
                    <div class="settingsAuthAccountName">${safeUsername}</div>
                    <div class="settingsAuthAccountType">
                        ${isOffline ? 'Offline' : 'Mojang'}
                    </div>
                </div>
                <div class="settingsAuthAccountActions">
                    <button class="settingsAuthAccountSelect" ${isSelected ? 'disabled' : ''}>
                        ${isSelected ? 'Обрано' : 'Обрати'}
                    </button>
                    <button class="settingsAuthAccountLogOut" uuid="${uuid}">
                        Видалити
                    </button>
                </div>
            </div>
        </div>
        `

        settingsCurrentMojangAccounts.innerHTML += html
    })

    // =========================
    // КНОПКА ДОДАТИ АККАУНТ
    // =========================
    const addAccountHtml = `
    <div class="settingsAuthAccount">
        <div class="settingsAuthAccountRight">
            <div class="settingsAuthAccountActions" style="justify-content:center;">
                <button id="addAccountBtn" class="settingsAuthAccountSelect">
                    ➕ Додати акаунт
                </button>
            </div>
        </div>
    </div>
    `

    settingsCurrentMicrosoftAccounts.innerHTML += addAccountHtml

    // =========================
    // BIND SELECT
    // =========================
    Array.from(document.getElementsByClassName('settingsAuthAccountSelect')).forEach((btn) => {
        btn.onclick = (e) => {
            const parent = btn.closest('.settingsAuthAccount')
            if(!parent) return

            const uuid = parent.getAttribute('uuid')
            if(!uuid) return

            setSelectedAccount(uuid)

            // 🔥 одразу оновлюємо UI
            prepareSettings()
        }
    })

    // =========================
    // КНОПКА ДОДАТИ
    // =========================
    setTimeout(() => {
        const btn = document.getElementById('addAccountBtn')
        if(btn){
            btn.onclick = () => {
                switchView(getCurrentView(), VIEWS.loginOptions, 400, 400)
            }
        }
    }, 0)
}

/**
 * Prepare the accounts tab for display.
 */
function prepareAccountsTab() {
    populateAuthAccounts()
    bindAuthAccountSelect()
    bindAuthAccountLogOut()
}

/**
 * Minecraft Tab
 */

/**
  * Disable decimals, negative signs, and scientific notation.
  */
const _settingsGameWidth = document.getElementById('settingsGameWidth')
if(_settingsGameWidth) {
    _settingsGameWidth.addEventListener('keydown', (e) => {
        if(/^[-.eE]$/.test(e.key)){
            e.preventDefault()
        }
    })
}
const _settingsGameHeight = document.getElementById('settingsGameHeight')
if(_settingsGameHeight) {
    _settingsGameHeight.addEventListener('keydown', (e) => {
        if(/^[-.eE]$/.test(e.key)){
            e.preventDefault()
        }
    })
}

/**
 * Mods Tab
 */

const settingsModsContainer = document.getElementById('settingsModsContainer')

/**
 * Resolve and update the mods on the UI.
 */
async function resolveModsForUI(){
    const serv = ConfigManager.getSelectedServer()

    const distro = await DistroAPI.getDistribution()
    const servConf = ConfigManager.getModConfiguration(serv)

    // servConf is null before the first launch (no mod config saved yet)
    const modStr = parseModulesForUI(distro.getServerById(serv).modules, false, servConf ? servConf.mods : {})

    document.getElementById('settingsReqModsContent').innerHTML = modStr.reqMods
    document.getElementById('settingsOptModsContent').innerHTML = modStr.optMods
}

/**
 * Recursively build the mod UI elements.
 * 
 * @param {Object[]} mdls An array of modules to parse.
 * @param {boolean} submodules Whether or not we are parsing submodules.
 * @param {Object} servConf The server configuration object for this module level.
 */
function parseModulesForUI(mdls, submodules, servConf){

    let reqMods = ''
    let optMods = ''

    for(const mdl of mdls){

        if(mdl.rawModule.type === Type.ForgeMod || mdl.rawModule.type === Type.LiteMod || mdl.rawModule.type === Type.LiteLoader || mdl.rawModule.type === Type.FabricMod){

            if(mdl.getRequired().value){

                reqMods += `<div id="${mdl.getVersionlessMavenIdentifier()}" class="settingsBaseMod settings${submodules ? 'Sub' : ''}Mod" enabled>
                    <div class="settingsModContent">
                        <div class="settingsModMainWrapper">
                            <div class="settingsModStatus"></div>
                            <div class="settingsModDetails">
                                <span class="settingsModName">${mdl.rawModule.name}</span>
                                <span class="settingsModVersion">v${mdl.mavenComponents.version}</span>
                            </div>
                        </div>
                        <label class="toggleSwitch" reqmod>
                            <input type="checkbox" checked>
                            <span class="toggleSwitchSlider"></span>
                        </label>
                    </div>
                    ${mdl.subModules.length > 0 ? `<div class="settingsSubModContainer">
                        ${Object.values(parseModulesForUI(mdl.subModules, true, servConf[mdl.getVersionlessMavenIdentifier()])).join('')}
                    </div>` : ''}
                </div>`

            } else {

                const conf = servConf[mdl.getVersionlessMavenIdentifier()]
                const val = typeof conf === 'object' ? conf.value : conf

                optMods += `<div id="${mdl.getVersionlessMavenIdentifier()}" class="settingsBaseMod settings${submodules ? 'Sub' : ''}Mod" ${val ? 'enabled' : ''}>
                    <div class="settingsModContent">
                        <div class="settingsModMainWrapper">
                            <div class="settingsModStatus"></div>
                            <div class="settingsModDetails">
                                <span class="settingsModName">${mdl.rawModule.name}</span>
                                <span class="settingsModVersion">v${mdl.mavenComponents.version}</span>
                            </div>
                        </div>
                        <label class="toggleSwitch">
                            <input type="checkbox" formod="${mdl.getVersionlessMavenIdentifier()}" ${val ? 'checked' : ''}>
                            <span class="toggleSwitchSlider"></span>
                        </label>
                    </div>
                    ${mdl.subModules.length > 0 ? `<div class="settingsSubModContainer">
                        ${Object.values(parseModulesForUI(mdl.subModules, true, conf.mods)).join('')}
                    </div>` : ''}
                </div>`

            }
        }
    }

    return {
        reqMods,
        optMods
    }

}

/**
 * Bind functionality to mod config toggle switches. Switching the value
 * will also switch the status color on the left of the mod UI.
 */
function bindModsToggleSwitch(){
    const sEls = settingsModsContainer.querySelectorAll('[formod]')
    Array.from(sEls).map((v, index, arr) => {
        v.onchange = () => {
            if(v.checked) {
                document.getElementById(v.getAttribute('formod')).setAttribute('enabled', '')
            } else {
                document.getElementById(v.getAttribute('formod')).removeAttribute('enabled')
            }
        }
    })
}


/**
 * Save the mod configuration based on the UI values.
 */
function saveModConfiguration(){
    const serv = ConfigManager.getSelectedServer()
    const modConf = ConfigManager.getModConfiguration(serv)
    modConf.mods = _saveModConfiguration(modConf.mods)
    ConfigManager.setModConfiguration(serv, modConf)
}

/**
 * Recursively save mod config with submods.
 * 
 * @param {Object} modConf Mod config object to save.
 */
function _saveModConfiguration(modConf){
    for(let m of Object.entries(modConf)){
        const tSwitch = settingsModsContainer.querySelectorAll(`[formod='${m[0]}']`)
        if(!tSwitch[0].hasAttribute('dropin')){
            if(typeof m[1] === 'boolean'){
                modConf[m[0]] = tSwitch[0].checked
            } else {
                if(m[1] != null){
                    if(tSwitch.length > 0){
                        modConf[m[0]].value = tSwitch[0].checked
                    }
                    modConf[m[0]].mods = _saveModConfiguration(modConf[m[0]].mods)
                }
            }
        }
    }
    return modConf
}

// Drop-in mod elements.

let CACHE_SETTINGS_MODS_DIR
let CACHE_DROPIN_MODS

/**
 * Resolve any located drop-in mods for this server and
 * populate the results onto the UI.
 */
async function resolveDropinModsForUI(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    CACHE_SETTINGS_MODS_DIR = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id, 'mods')
    CACHE_DROPIN_MODS = DropinModUtil.scanForDropinMods(CACHE_SETTINGS_MODS_DIR, serv.rawServer.minecraftVersion)

    let dropinMods = ''

    for(dropin of CACHE_DROPIN_MODS){
        dropinMods += `<div id="${dropin.fullName}" class="settingsBaseMod settingsDropinMod" ${!dropin.disabled ? 'enabled' : ''}>
                    <div class="settingsModContent">
                        <div class="settingsModMainWrapper">
                            <div class="settingsModStatus"></div>
                            <div class="settingsModDetails">
                                <span class="settingsModName">${dropin.name}</span>
                                <div class="settingsDropinRemoveWrapper">
                                    <button class="settingsDropinRemoveButton" remmod="${dropin.fullName}">${Lang.queryJS('settings.dropinMods.removeButton')}</button>
                                </div>
                            </div>
                        </div>
                        <label class="toggleSwitch">
                            <input type="checkbox" formod="${dropin.fullName}" dropin ${!dropin.disabled ? 'checked' : ''}>
                            <span class="toggleSwitchSlider"></span>
                        </label>
                    </div>
                </div>`
    }

    document.getElementById('settingsDropinModsContent').innerHTML = dropinMods
}

/**
 * Bind the remove button for each loaded drop-in mod.
 */
function bindDropinModsRemoveButton(){
    const sEls = settingsModsContainer.querySelectorAll('[remmod]')
    Array.from(sEls).map((v, index, arr) => {
        v.onclick = async () => {
            const fullName = v.getAttribute('remmod')
            const res = await DropinModUtil.deleteDropinMod(CACHE_SETTINGS_MODS_DIR, fullName)
            if(res){
                document.getElementById(fullName).remove()
            } else {
                setOverlayContent(
                    Lang.queryJS('settings.dropinMods.deleteFailedTitle', { fullName }),
                    Lang.queryJS('settings.dropinMods.deleteFailedMessage'),
                    Lang.queryJS('settings.dropinMods.okButton')
                )
                setOverlayHandler(null)
                toggleOverlay(true)
            }
        }
    })
}

/**
 * Bind functionality to the file system button for the selected
 * server configuration.
 */
function bindDropinModFileSystemButton(){
    const fsBtn = document.getElementById('settingsDropinFileSystemButton')
    if(!fsBtn) return
    fsBtn.onclick = () => {
        DropinModUtil.validateDir(CACHE_SETTINGS_MODS_DIR)
        shell.openPath(CACHE_SETTINGS_MODS_DIR)
    }
    fsBtn.ondragenter = e => {
        e.dataTransfer.dropEffect = 'move'
        fsBtn.setAttribute('drag', '')
        e.preventDefault()
    }
    fsBtn.ondragover = e => {
        e.preventDefault()
    }
    fsBtn.ondragleave = e => {
        fsBtn.removeAttribute('drag')
    }

    fsBtn.ondrop = async e => {
        fsBtn.removeAttribute('drag')
        e.preventDefault()

        DropinModUtil.addDropinMods(e.dataTransfer.files, CACHE_SETTINGS_MODS_DIR)
        await reloadDropinMods()
    }
}

/**
 * Save drop-in mod states. Enabling and disabling is just a matter
 * of adding/removing the .disabled extension.
 */
function saveDropinModConfiguration(){
    for(dropin of CACHE_DROPIN_MODS){
        const dropinUI = document.getElementById(dropin.fullName)
        if(dropinUI != null){
            const dropinUIEnabled = dropinUI.hasAttribute('enabled')
            if(DropinModUtil.isDropinModEnabled(dropin.fullName) != dropinUIEnabled){
                DropinModUtil.toggleDropinMod(CACHE_SETTINGS_MODS_DIR, dropin.fullName, dropinUIEnabled).catch(err => {
                    if(!isOverlayVisible()){
                        setOverlayContent(
                            Lang.queryJS('settings.dropinMods.failedToggleTitle'),
                            err.message,
                            Lang.queryJS('settings.dropinMods.okButton')
                        )
                        setOverlayHandler(null)
                        toggleOverlay(true)
                    }
                })
            }
        }
    }
}

// Refresh the drop-in mods when F5 is pressed.
// Only active on the mods tab.
document.addEventListener('keydown', async (e) => {
    if(getCurrentView() === VIEWS.settings && selectedSettingsTab === 'settingsTabMods'){
        if(e.key === 'F5'){
            await reloadDropinMods()
            saveShaderpackSettings()
            await resolveShaderpacksForUI()
        }
    }
})

async function reloadDropinMods(){
    await resolveDropinModsForUI()
    bindDropinModsRemoveButton()
    bindDropinModFileSystemButton()
    bindModsToggleSwitch()
}

// Shaderpack

let CACHE_SETTINGS_INSTANCE_DIR
let CACHE_SHADERPACKS
let CACHE_SELECTED_SHADERPACK

/**
 * Load shaderpack information.
 */
async function resolveShaderpacksForUI(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    CACHE_SETTINGS_INSTANCE_DIR = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)
    CACHE_SHADERPACKS = DropinModUtil.scanForShaderpacks(CACHE_SETTINGS_INSTANCE_DIR)
    CACHE_SELECTED_SHADERPACK = DropinModUtil.getEnabledShaderpack(CACHE_SETTINGS_INSTANCE_DIR)

    setShadersOptions(CACHE_SHADERPACKS, CACHE_SELECTED_SHADERPACK)
}

function setShadersOptions(arr, selected){
    const cont = document.getElementById('settingsShadersOptions')
    cont.innerHTML = ''
    for(let opt of arr) {
        const d = document.createElement('DIV')
        d.innerHTML = opt.name
        d.setAttribute('value', opt.fullName)
        if(opt.fullName === selected) {
            d.setAttribute('selected', '')
            document.getElementById('settingsShadersSelected').innerHTML = opt.name
        }
        d.addEventListener('click', function(e) {
            this.parentNode.previousElementSibling.innerHTML = this.innerHTML
            for(let sib of this.parentNode.children){
                sib.removeAttribute('selected')
            }
            this.setAttribute('selected', '')
            closeSettingsSelect()
        })
        cont.appendChild(d)
    }
}

function saveShaderpackSettings(){
    let sel = 'OFF'
    for(let opt of document.getElementById('settingsShadersOptions').childNodes){
        if(opt.hasAttribute('selected')){
            sel = opt.getAttribute('value')
        }
    }
    DropinModUtil.setEnabledShaderpack(CACHE_SETTINGS_INSTANCE_DIR, sel)
}

function bindShaderpackButton() {
    const spBtn = document.getElementById('settingsShaderpackButton')
    if(!spBtn) return
    spBtn.onclick = () => {
        const p = path.join(CACHE_SETTINGS_INSTANCE_DIR, 'shaderpacks')
        DropinModUtil.validateDir(p)
        shell.openPath(p)
    }
    spBtn.ondragenter = e => {
        e.dataTransfer.dropEffect = 'move'
        spBtn.setAttribute('drag', '')
        e.preventDefault()
    }
    spBtn.ondragover = e => {
        e.preventDefault()
    }
    spBtn.ondragleave = e => {
        spBtn.removeAttribute('drag')
    }

    spBtn.ondrop = async e => {
        spBtn.removeAttribute('drag')
        e.preventDefault()

        DropinModUtil.addShaderpacks(e.dataTransfer.files, CACHE_SETTINGS_INSTANCE_DIR)
        saveShaderpackSettings()
        await resolveShaderpacksForUI()
    }
}

// Server status bar functions.

/**
 * Load the currently selected server information onto the mods tab.
 */
async function loadSelectedServerOnModsTab(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    for(const el of document.getElementsByClassName('settingsSelServContent')) {
        el.innerHTML = `
            <img class="serverListingImg" src="${serv.rawServer.icon}"/>
            <div class="serverListingDetails">
                <span class="serverListingName">${serv.rawServer.name}</span>
                <span class="serverListingDescription">${serv.rawServer.description}</span>
                <div class="serverListingInfo">
                    <div class="serverListingVersion">${serv.rawServer.minecraftVersion}</div>
                    <div class="serverListingRevision">${serv.rawServer.version}</div>
                    ${serv.rawServer.mainServer ? `<div class="serverListingStarWrapper">
                        <svg id="Layer_1" viewBox="0 0 107.45 104.74" width="20px" height="20px">
                            <defs>
                                <style>.cls-1{fill:#fff;}.cls-2{fill:none;stroke:#fff;stroke-miterlimit:10;}</style>
                            </defs>
                            <path class="cls-1" d="M100.93,65.54C89,62,68.18,55.65,63.54,52.13c2.7-5.23,18.8-19.2,28-27.55C81.36,31.74,63.74,43.87,58.09,45.3c-2.41-5.37-3.61-26.52-4.37-39-.77,12.46-2,33.64-4.36,39-5.7-1.46-23.3-13.57-33.49-20.72,9.26,8.37,25.39,22.36,28,27.55C39.21,55.68,18.47,62,6.52,65.55c12.32-2,33.63-6.06,39.34-4.9-.16,5.87-8.41,26.16-13.11,37.69,6.1-10.89,16.52-30.16,21-33.9,4.5,3.79,14.93,23.09,21,34C70,86.84,61.73,66.48,61.59,60.65,67.36,59.49,88.64,63.52,100.93,65.54Z"/>
                            <circle class="cls-2" cx="53.73" cy="53.9" r="38"/>
                        </svg>
                        <span class="serverListingStarTooltip">${Lang.queryJS('settings.serverListing.mainServer')}</span>
                    </div>` : ''}
                </div>
            </div>
        `
    }
}

// Bind functionality to the server switch button.
Array.from(document.getElementsByClassName('settingsSwitchServerButton')).forEach(el => {
    el.addEventListener('click', async e => {
        e.target.blur()
        await toggleServerSelection(true)
    })
})

/**
 * Save mod configuration for the current selected server.
 */
function saveAllModConfigurations(){
    saveModConfiguration()
    ConfigManager.save()
    saveDropinModConfiguration()
}

/**
 * Function to refresh the current tab whenever the selected
 * server is changed.
 */
function animateSettingsTabRefresh(){
    $(`#${selectedSettingsTab}`).fadeOut(500, async () => {
        await prepareSettings()
        $(`#${selectedSettingsTab}`).fadeIn(500)
    })
}

/**
 * Prepare the Mods tab for display.
 */
async function prepareModsTab(first){
    await resolveModsForUI()
    await resolveDropinModsForUI()
    await resolveShaderpacksForUI()
    bindDropinModsRemoveButton()
    bindDropinModFileSystemButton()
    bindShaderpackButton()
    bindModsToggleSwitch()
    await loadSelectedServerOnModsTab()
}

/**
 * Java Tab
 */

// DOM Cache
const settingsMaxRAMRange     = document.getElementById('settingsMaxRAMRange')
const settingsMinRAMRange     = document.getElementById('settingsMinRAMRange')
const settingsMaxRAMLabel     = document.getElementById('settingsMaxRAMLabel')
const settingsMinRAMLabel     = document.getElementById('settingsMinRAMLabel')
const settingsMemoryTotal     = document.getElementById('settingsMemoryTotal')
const settingsMemoryAvail     = document.getElementById('settingsMemoryAvail')
const settingsJavaExecDetails = document.getElementById('settingsJavaExecDetails')
const settingsJavaReqDesc     = document.getElementById('settingsJavaReqDesc')
const settingsJvmOptsLink     = document.getElementById('settingsJvmOptsLink')

// Bind on change event for min memory container.
settingsMinRAMRange.onchange = (e) => {

    // Current range values
    const sMaxV = Number(settingsMaxRAMRange.getAttribute('value'))
    const sMinV = Number(settingsMinRAMRange.getAttribute('value'))

    // Get reference to range bar.
    const bar = e.target.getElementsByClassName('rangeSliderBar')[0]
    // Calculate effective total memory.
    const max = os.totalmem()/1073741824

    // Change range bar color based on the selected value.
    if(sMinV >= max/2){
        bar.style.background = '#e86060'
    } else if(sMinV >= max/4) {
        bar.style.background = '#e8e18b'
    } else {
        bar.style.background = null
    }

    // Increase maximum memory if the minimum exceeds its value.
    if(sMaxV < sMinV){
        const sliderMeta = calculateRangeSliderMeta(settingsMaxRAMRange)
        updateRangedSlider(settingsMaxRAMRange, sMinV,
            ((sMinV-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)
        settingsMaxRAMLabel.innerHTML = sMinV.toFixed(1) + 'G'
    }

    // Update label
    settingsMinRAMLabel.innerHTML = sMinV.toFixed(1) + 'G'
}

// Bind on change event for max memory container.
settingsMaxRAMRange.onchange = (e) => {
    // Current range values
    const sMaxV = Number(settingsMaxRAMRange.getAttribute('value'))
    const sMinV = Number(settingsMinRAMRange.getAttribute('value'))

    // Get reference to range bar.
    const bar = e.target.getElementsByClassName('rangeSliderBar')[0]
    // Calculate effective total memory.
    const max = os.totalmem()/1073741824

    // Change range bar color based on the selected value.
    if(sMaxV >= max/2){
        bar.style.background = '#e86060'
    } else if(sMaxV >= max/4) {
        bar.style.background = '#e8e18b'
    } else {
        bar.style.background = null
    }

    // Decrease the minimum memory if the maximum value is less.
    if(sMaxV < sMinV){
        const sliderMeta = calculateRangeSliderMeta(settingsMaxRAMRange)
        updateRangedSlider(settingsMinRAMRange, sMaxV,
            ((sMaxV-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)
        settingsMinRAMLabel.innerHTML = sMaxV.toFixed(1) + 'G'
    }
    settingsMaxRAMLabel.innerHTML = sMaxV.toFixed(1) + 'G'
}

/**
 * Calculate common values for a ranged slider.
 * 
 * @param {Element} v The range slider to calculate against. 
 * @returns {Object} An object with meta values for the provided ranged slider.
 */
function calculateRangeSliderMeta(v){
    const val = {
        max: Number(v.getAttribute('max')),
        min: Number(v.getAttribute('min')),
        step: Number(v.getAttribute('step')),
    }
    val.ticks = (val.max-val.min)/val.step
    val.inc = 100/val.ticks
    return val
}

/**
 * Binds functionality to the ranged sliders. They're more than
 * just divs now :').
 */
function bindRangeSlider(){
    Array.from(document.getElementsByClassName('rangeSlider')).map((v) => {

        // Reference the track (thumb).
        const track = v.getElementsByClassName('rangeSliderTrack')[0]

        // Set the initial slider value.
        const value = v.getAttribute('value')
        const sliderMeta = calculateRangeSliderMeta(v)

        updateRangedSlider(v, value, ((value-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)

        // The magic happens when we click on the track.
        track.onmousedown = (e) => {

            // Stop moving the track on mouse up.
            document.onmouseup = (e) => {
                document.onmousemove = null
                document.onmouseup = null
            }

            // Move slider according to the mouse position.
            document.onmousemove = (e) => {

                // Distance from the beginning of the bar in pixels.
                const diff = e.pageX - v.offsetLeft - track.offsetWidth/2
                
                // Don't move the track off the bar.
                if(diff >= 0 && diff <= v.offsetWidth-track.offsetWidth/2){

                    // Convert the difference to a percentage.
                    const perc = (diff/v.offsetWidth)*100
                    // Calculate the percentage of the closest notch.
                    const notch = Number(perc/sliderMeta.inc).toFixed(0)*sliderMeta.inc

                    // If we're close to that notch, stick to it.
                    if(Math.abs(perc-notch) < sliderMeta.inc/2){
                        updateRangedSlider(v, sliderMeta.min+(sliderMeta.step*(notch/sliderMeta.inc)), notch)
                    }
                }
            }
        }
    }) 
}

/**
 * Update a ranged slider's value and position.
 * 
 * @param {Element} element The ranged slider to update.
 * @param {string | number} value The new value for the ranged slider.
 * @param {number} notch The notch that the slider should now be at.
 */
function updateRangedSlider(element, value, notch){
    const oldVal = element.getAttribute('value')
    const bar = element.getElementsByClassName('rangeSliderBar')[0]
    const track = element.getElementsByClassName('rangeSliderTrack')[0]
    
    element.setAttribute('value', value)

    if(notch < 0){
        notch = 0
    } else if(notch > 100) {
        notch = 100
    }

    const event = new MouseEvent('change', {
        target: element,
        type: 'change',
        bubbles: false,
        cancelable: true
    })

    let cancelled = !element.dispatchEvent(event)

    if(!cancelled){
        track.style.left = notch + '%'
        bar.style.width = notch + '%'
    } else {
        element.setAttribute('value', oldVal)
    }
}

/**
 * Display total, free, and safe-max RAM in the Java settings panel.
 * Called once on tab open, then auto-refreshes every 5 seconds so the
 * user sees current values while deciding how much RAM to allocate.
 */
let _ramStatusInterval = null

function populateMemoryStatus(){
    const totalEl  = document.getElementById('settingsMemoryTotal')
    const freeEl   = document.getElementById('settingsMemoryAvail')
    const safeEl   = document.getElementById('settingsMemorySafeMax')
    const warnEl   = document.getElementById('settingsRAMWarning')

    const refresh = () => {
        const totalGB = ConfigManager.getTotalRAMGB()     // фізично встановлено
        const freeGB  = ConfigManager.getFreeRAMGB()      // вільно прямо зараз
        const safeGB  = ConfigManager.getSafeMaxRAM()     // рекомендований максимум (для попередження)
        const absMax  = ConfigManager.getAbsoluteMaxRAM() // абсолютний ліміт слайдера (= total)

        if (totalEl) totalEl.textContent = totalGB.toFixed(1) + ' GB'
        if (freeEl)  freeEl.textContent  = freeGB.toFixed(1)  + ' GB'
        if (safeEl)  safeEl.textContent  = safeGB + ' GB (рекомендовано)'

        // Colour-code the free RAM indicator
        if (freeEl) {
            freeEl.style.color =
                freeGB > 6 ? '#4caf50' :
                freeGB > 3 ? '#ffcc80' : '#ef5350'
        }

        // Warning banner — інформує гравця, але НЕ блокує вибір
        if (warnEl && settingsMaxRAMRange) {
            const selected = Number(settingsMaxRAMRange.getAttribute('value') || 0)
            const tooHigh  = selected > safeGB
            warnEl.style.display = tooHigh ? '' : 'none'
            if (tooHigh) {
                const over = (selected - freeGB).toFixed(1)
                warnEl.textContent = `⚠ Вибрано ${selected} GB, але зараз вільно лише ${freeGB.toFixed(1)} GB (перевищення ~${over} GB). ОС може піти у свопінг і Minecraft гальмуватиме.`
            }
        }

        // Slider max = вся фізична RAM — гравець може виставити скільки хоче
        if (settingsMaxRAMRange) {
            const currentMax = Number(settingsMaxRAMRange.getAttribute('max') || 0)
            if (currentMax !== absMax) {
                settingsMaxRAMRange.setAttribute('max', absMax)
            }
        }
    }

    refresh()

    // Auto-refresh every 5 seconds (free RAM changes as apps open/close)
    if (_ramStatusInterval) clearInterval(_ramStatusInterval)
    _ramStatusInterval = setInterval(refresh, 5000)
}

/**
 * Stop the RAM status auto-refresh (call when leaving the Java tab).
 */
function stopMemoryStatusRefresh(){
    if (_ramStatusInterval) {
        clearInterval(_ramStatusInterval)
        _ramStatusInterval = null
    }
}

/**
 * Validate the provided executable path and display the data on
 * the UI.
 * 
 * @param {string} execPath The executable path to populate against.
 */
async function populateJavaExecDetails(execPath){
    const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    const details = await validateSelectedJvm(ensureJavaDirIsRoot(execPath), server.effectiveJavaOptions.supported)

    if(details != null) {
        settingsJavaExecDetails.innerHTML = Lang.queryJS('settings.java.selectedJava', { version: details.semverStr, vendor: details.vendor })
    } else {
        settingsJavaExecDetails.innerHTML = Lang.queryJS('settings.java.invalidSelection')
    }
}

function populateJavaReqDesc(server) {
    settingsJavaReqDesc.innerHTML = Lang.queryJS('settings.java.requiresJava', { major: server.effectiveJavaOptions.suggestedMajor })
}

function populateJvmOptsLink(server) {
    const major = server.effectiveJavaOptions.suggestedMajor
    settingsJvmOptsLink.innerHTML = Lang.queryJS('settings.java.availableOptions', { major: major })
    if(major >= 12) {
        settingsJvmOptsLink.href = `https://docs.oracle.com/en/java/javase/${major}/docs/specs/man/java.html#extra-options-for-java`
    }
    else if(major >= 11) {
        settingsJvmOptsLink.href = 'https://docs.oracle.com/en/java/javase/11/tools/java.html#GUID-3B1CE181-CD30-4178-9602-230B800D4FAE'
    }
    else if(major >= 9) {
        settingsJvmOptsLink.href = `https://docs.oracle.com/javase/${major}/tools/java.htm`
    }
    else {
        settingsJvmOptsLink.href = `https://docs.oracle.com/javase/${major}/docs/technotes/tools/${process.platform === 'win32' ? 'windows' : 'unix'}/java.html`
    }
}

function bindMinMaxRam(server) {
    // Max = вся фізична RAM (гравець може виставити скільки завгодно)
    // Min = мінімум визначений сервером або системою
    const SETTINGS_MAX_MEMORY = ConfigManager.getAbsoluteMaxRAM()
    const SETTINGS_MIN_MEMORY = ConfigManager.getAbsoluteMinRAM(server.rawServer.javaOptions?.ram)

    settingsMaxRAMRange.setAttribute('max', SETTINGS_MAX_MEMORY)
    settingsMaxRAMRange.setAttribute('min', SETTINGS_MIN_MEMORY)
    settingsMinRAMRange.setAttribute('max', SETTINGS_MAX_MEMORY)
    settingsMinRAMRange.setAttribute('min', SETTINGS_MIN_MEMORY)
}

/**
 * Prepare the Java tab for display.
 */
async function prepareJavaTab(){
    const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    if (server) {
        // Ensure javaConfig exists for this server BEFORE reading RAM values.
        // Without this, getMaxRAM() crashes on first open (before any launch),
        // causing initSettingsValues() to abort and the slider to show the HTML default.
        ConfigManager.ensureJavaConfig(
            server.rawServer.id,
            server.effectiveJavaOptions,
            server.rawServer.javaOptions?.ram
        )
        // Auto-sanitize stored RAM values — passes them through setMaxRAM/setMinRAM
        // which clamp to physical RAM. Fixes pre-existing corrupt values (e.g. 505G).
        try {
            const sid = server.rawServer.id
            ConfigManager.setMaxRAM(sid, ConfigManager.getMaxRAM(sid))
            ConfigManager.setMinRAM(sid, ConfigManager.getMinRAM(sid))
            ConfigManager.save()
        } catch(_) {}
    }
    bindMinMaxRam(server)
    bindRangeSlider(server)
    populateMemoryStatus()
    populateJavaReqDesc(server)
    populateJvmOptsLink(server)
}

/**
 * About Tab
 */

const settingsTabAbout             = document.getElementById('settingsTabAbout')
const settingsAboutChangelogTitle  = settingsTabAbout?.getElementsByClassName('settingsChangelogTitle')[0]
const settingsAboutChangelogText   = settingsTabAbout?.getElementsByClassName('settingsChangelogText')[0]
const settingsAboutChangelogButton = settingsTabAbout?.getElementsByClassName('settingsChangelogButton')[0]

// Bind the devtools toggle button.
const _devToolsBtn = document.getElementById('settingsAboutDevToolsButton')
if(_devToolsBtn) {
    _devToolsBtn.onclick = (e) => {
        let window = remote.getCurrentWindow()
        window.toggleDevTools()
    }
}

/**
 * Return whether or not the provided version is a prerelease.
 * 
 * @param {string} version The semver version to test.
 * @returns {boolean} True if the version is a prerelease, otherwise false.
 */
function isPrerelease(version){
    const preRelComp = semver.prerelease(version)
    return preRelComp != null && preRelComp.length > 0
}

/**
 * Utility method to display version information on the
 * About and Update settings tabs.
 * 
 * @param {string} version The semver version to display.
 * @param {Element} valueElement The value element.
 * @param {Element} titleElement The title element.
 * @param {Element} checkElement The check mark element.
 */
function populateVersionInformation(version, valueElement, titleElement, checkElement){
    valueElement.innerHTML = version
    if(isPrerelease(version)){
        titleElement.innerHTML = Lang.queryJS('settings.about.preReleaseTitle')
        titleElement.style.color = '#ff886d'
        checkElement.style.background = '#ff886d'
    } else {
        titleElement.innerHTML = Lang.queryJS('settings.about.stableReleaseTitle')
        titleElement.style.color = null
        checkElement.style.background = null
    }
}

/**
 * Retrieve the version information and display it on the UI.
 */
function populateAboutVersionInformation(){
    populateVersionInformation(remote.app.getVersion(), document.getElementById('settingsAboutCurrentVersionValue'), document.getElementById('settingsAboutCurrentVersionTitle'), document.getElementById('settingsAboutCurrentVersionCheck'))
}

/**
 * Fetches the GitHub atom release feed and parses it for the release notes
 * of the current version. This value is displayed on the UI.
 */
function populateReleaseNotes(){
    $.ajax({
        url: 'https://github.com/dscalzi/HeliosLauncher/releases.atom',
        success: (data) => {
            const version = 'v' + remote.app.getVersion()
            const entries = $(data).find('entry')
            
            for(let i=0; i<entries.length; i++){
                const entry = $(entries[i])
                let id = entry.find('id').text()
                id = id.substring(id.lastIndexOf('/')+1)

                if(id === version){
                    settingsAboutChangelogTitle.innerHTML = entry.find('title').text()
                    settingsAboutChangelogText.innerHTML = entry.find('content').text()
                    settingsAboutChangelogButton.href = entry.find('link').attr('href')
                }
            }

        },
        timeout: 2500
    }).catch(err => {
        settingsAboutChangelogText.innerHTML = Lang.queryJS('settings.about.releaseNotesFailed')
    })
}

/**
 * Prepare account tab for display.
 */
function prepareAboutTab(){
    populateAboutVersionInformation()
    populateReleaseNotes()
}

/**
 * Update Tab
 */

const settingsTabUpdate            = document.getElementById('settingsTabUpdate')
const settingsUpdateTitle          = document.getElementById('settingsUpdateTitle')
const settingsUpdateVersionCheck   = document.getElementById('settingsUpdateVersionCheck')
const settingsUpdateVersionTitle   = document.getElementById('settingsUpdateVersionTitle')
const settingsUpdateVersionValue   = document.getElementById('settingsUpdateVersionValue')
const settingsUpdateChangelogTitle = settingsTabUpdate.getElementsByClassName('settingsChangelogTitle')[0]
const settingsUpdateChangelogText  = settingsTabUpdate.getElementsByClassName('settingsChangelogText')[0]
const settingsUpdateChangelogCont  = settingsTabUpdate.getElementsByClassName('settingsChangelogContainer')[0]
const settingsUpdateActionButton   = document.getElementById('settingsUpdateActionButton')

/**
 * Update the properties of the update action button.
 * 
 * @param {string} text The new button text.
 * @param {boolean} disabled Optional. Disable or enable the button
 * @param {function} handler Optional. New button event handler.
 */
function settingsUpdateButtonStatus(text, disabled = false, handler = null){
    settingsUpdateActionButton.innerHTML = text
    settingsUpdateActionButton.disabled = disabled
    if(handler != null){
        settingsUpdateActionButton.onclick = handler
    }
}

/**
 * Populate the update tab with relevant information.
 * 
 * @param {Object} data The update data.
 */
function populateSettingsUpdateInformation(data){
    if(data != null){
        settingsUpdateTitle.innerHTML = isPrerelease(data.version) ? Lang.queryJS('settings.updates.newPreReleaseTitle') : Lang.queryJS('settings.updates.newReleaseTitle')
        settingsUpdateChangelogCont.style.display = null
        settingsUpdateChangelogTitle.innerHTML = data.releaseName
        settingsUpdateChangelogText.innerHTML = data.releaseNotes
        populateVersionInformation(data.version, settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
        
        if(process.platform === 'darwin'){
            settingsUpdateButtonStatus(Lang.queryJS('settings.updates.downloadButton'), false, () => {
                shell.openExternal(data.darwindownload)
            })
        } else {
            settingsUpdateButtonStatus(Lang.queryJS('settings.updates.downloadingButton'), true)
        }
    } else {
        settingsUpdateTitle.innerHTML = Lang.queryJS('settings.updates.latestVersionTitle')
        settingsUpdateChangelogCont.style.display = 'none'
        populateVersionInformation(remote.app.getVersion(), settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
        settingsUpdateButtonStatus(Lang.queryJS('settings.updates.checkForUpdatesButton'), false, () => {
            if(!isDev){
                ipcRenderer.send('autoUpdateAction', 'checkForUpdate')
                settingsUpdateButtonStatus(Lang.queryJS('settings.updates.checkingForUpdatesButton'), true)
            }
        })
    }
}

/**
 * Prepare the Update Source panel (developer section).
 * Called once from prepareUpdateTab().
 */
let _updSourceBound = false
function prepareUpdateSourceUI() {
    if (_updSourceBound) return
    _updSourceBound = true

    const providerTabs   = document.querySelectorAll('.updProviderTab')
    const groupGeneric   = document.getElementById('updGroupGeneric')
    const groupGithub    = document.getElementById('updGroupGithub')
    const groupGitlab    = document.getElementById('updGroupGitlab')
    const inpGenericUrl  = document.getElementById('updGenericUrl')
    const inpGhOwner     = document.getElementById('updGithubOwner')
    const inpGhRepo      = document.getElementById('updGithubRepo')
    const inpGlHost      = document.getElementById('updGitlabHost')
    const inpGlOwner     = document.getElementById('updGitlabOwner')
    const inpGlRepo      = document.getElementById('updGitlabRepo')
    const inpGlToken     = document.getElementById('updGitlabToken')
    const saveBtn        = document.getElementById('updSaveBtn')
    const saveStatus     = document.getElementById('updSaveStatus')

    if (!saveBtn) return   // EJS not yet rendered

    const groups = { generic: groupGeneric, github: groupGithub, gitlab: groupGitlab }

    // ── Load current values from config ──────────────────────────
    const currentProvider = ConfigManager.getUpdateProvider()
    if (inpGenericUrl) inpGenericUrl.value = ConfigManager.getUpdateGenericUrl()
    if (inpGhOwner)    inpGhOwner.value    = ConfigManager.getUpdateGithubOwner()
    if (inpGhRepo)     inpGhRepo.value     = ConfigManager.getUpdateGithubRepo()
    if (inpGlHost)     inpGlHost.value     = ConfigManager.getUpdateGitlabHost()
    if (inpGlOwner)    inpGlOwner.value    = ConfigManager.getUpdateGitlabOwner()
    if (inpGlRepo)     inpGlRepo.value     = ConfigManager.getUpdateGitlabRepo()
    if (inpGlToken)    inpGlToken.value    = ConfigManager.getUpdateGitlabToken()

    function switchProvider(provider) {
        providerTabs.forEach(t => t.classList.toggle('active', t.dataset.provider === provider))
        Object.entries(groups).forEach(([key, el]) => {
            if (el) el.style.display = key === provider ? '' : 'none'
        })
    }
    switchProvider(currentProvider)

    // ── Tab clicks ────────────────────────────────────────────────
    providerTabs.forEach(tab => {
        tab.addEventListener('click', () => switchProvider(tab.dataset.provider))
    })

    // ── Save & apply ──────────────────────────────────────────────
    saveBtn.addEventListener('click', () => {
        const activeTab = document.querySelector('.updProviderTab.active')
        if (!activeTab) return
        const provider = activeTab.dataset.provider

        // Persist to config
        ConfigManager.setUpdateProvider(provider)
        if (inpGenericUrl) ConfigManager.setUpdateGenericUrl(inpGenericUrl.value.trim())
        if (inpGhOwner)    ConfigManager.setUpdateGithubOwner(inpGhOwner.value.trim())
        if (inpGhRepo)     ConfigManager.setUpdateGithubRepo(inpGhRepo.value.trim())
        if (inpGlHost)     ConfigManager.setUpdateGitlabHost(inpGlHost.value.trim() || 'https://gitlab.com')
        if (inpGlOwner)    ConfigManager.setUpdateGitlabOwner(inpGlOwner.value.trim())
        if (inpGlRepo)     ConfigManager.setUpdateGitlabRepo(inpGlRepo.value.trim())
        if (inpGlToken)    ConfigManager.setUpdateGitlabToken(inpGlToken.value.trim())
        ConfigManager.save()

        // Hot-apply in the running session (no restart required)
        const feedConfig = ConfigManager.getUpdateFeedConfig()
        ipcRenderer.send('autoUpdateAction', 'setUpdateFeed', feedConfig)

        // Status feedback
        saveStatus.textContent = '✓ Збережено'
        saveStatus.style.color = '#43c628'
        setTimeout(() => { saveStatus.textContent = '' }, 2500)
    })
}

// ── Force (manual) update ────────────────────────────────────────────────────
;(function initForceUpdateUI() {
    const btn       = document.getElementById('forceUpdateBtn')
    const statusEl  = document.getElementById('forceUpdateStatus')
    const statusTxt = document.getElementById('forceUpdateStatusText')
    const progWrap  = document.getElementById('forceUpdateProgressBar')
    const progFill  = document.getElementById('forceUpdateProgressFill')
    const progLbl   = document.getElementById('forceUpdateProgressLabel')
    const curVerEl  = document.getElementById('forceUpdateCurrent')
    const latVerEl  = document.getElementById('forceUpdateLatest')

    if (!btn) return

    // Show current version immediately
    if (curVerEl) curVerEl.textContent = remote.app.getVersion()

    // Fetch latest.yml — show server version + update type (ASAR vs full installer)
    ;(async () => {
        try {
            const feedConfig = ConfigManager.getUpdateFeedConfig()
            const baseUrl = (feedConfig.url || 'http://149.202.83.15:8089/updates/').replace(/\/$/, '') + '/'
            const got = require('got')
            const res = await got(baseUrl + 'latest.yml', { timeout: { request: 8000 } })
            const body = res.body

            const verMatch = body.match(/^version:\s*(.+)$/m)
            if (!verMatch) return

            const serverVer = verMatch[1].trim().replace(/['"]/g, '')
            if (latVerEl) latVerEl.textContent = serverVer

            const semver = require('semver')
            const isNewer = semver.gt(serverVer, remote.app.getVersion())

            if (!isNewer) {
                if (btn) { btn.textContent = '✓ Версія актуальна'; btn.disabled = true }
                return
            }

            // Check if ASAR update is possible (same Electron version)
            const asarMatch   = body.match(/^asarUpdate:\s*\n((?:[ \t]+.+\n?)*)/m)
            const asarElMatch = asarMatch && asarMatch[1].match(/[ \t]+electronVersion:\s*(.+)/m)
            const asarSizeMatch = asarMatch && asarMatch[1].match(/[ \t]+size:\s*(\d+)/m)
            const serverElectron  = asarElMatch ? asarElMatch[1].trim() : null
            const currentElectron = window.process.versions.electron

            const hasAsarUpdate  = !!asarMatch
            const asarCompatible = hasAsarUpdate && serverElectron === currentElectron

            if (asarCompatible) {
                const asarMB = asarSizeMatch ? (parseInt(asarSizeMatch[1]) / 1024 / 1024).toFixed(0) : '~8'
                if (btn) {
                    latVerEl.style.color = '#4caf50'
                    btn.textContent = `⚡ Оновити до ${serverVer} (~${asarMB} МБ)`
                    btn.title = 'Точкове оновлення коду — набагато менший розмір ніж повна установка'
                }
            } else {
                // Full installer needed
                const reason = !hasAsarUpdate ? '' : ` (зміна Electron → ${serverElectron})`
                if (btn) {
                    latVerEl.style.color = '#ffcc80'
                    btn.textContent = `⬇ Оновити до ${serverVer}${reason}`
                    btn.title = 'Повне оновлення — завантаження інсталятора'
                }
            }
        } catch(e) {
            if (latVerEl) latVerEl.textContent = 'помилка з\'єднання'
        }
    })()

    // Listen for progress from main process.
    // Remove any previous listener first — the IIFE can run only once (module-level),
    // but defensive cleanup prevents duplicate handlers if the module ever reloads.
    ipcRenderer.removeAllListeners('forceUpdateProgress')
    ipcRenderer.on('forceUpdateProgress', (event, type, data) => {
        if (!statusEl) return
        statusEl.style.display = ''

        switch(type) {
            case 'updateType': {
                // Show the user what kind of update is happening
                const isAsar = data === 'asar'
                const typeMsg = isAsar
                    ? '⚡ Точкове оновлення коду (~8 МБ) — лаунчер перезапуститься'
                    : '📦 Повне оновлення (зміна Electron) — запуститься інсталятор'
                if (statusTxt) {
                    statusTxt.textContent = typeMsg
                    statusTxt.style.color = isAsar ? '#4caf50' : '#ffcc80'
                }
                break
            }
            case 'status':
                if (statusTxt) {
                    statusTxt.textContent = data
                    statusTxt.style.color = ''
                }
                break
            case 'version':
                break
            case 'progress': {
                if (progWrap) progWrap.style.display = ''
                if (progFill) progFill.style.width = data.pct + '%'
                if (progLbl)  progLbl.textContent   = `${data.mb} / ${data.mbTotal} МБ  (${data.pct}%)`
                if (statusTxt) statusTxt.textContent = 'Завантаження...'
                break
            }
            case 'done':
                if (statusTxt) {
                    statusTxt.textContent = `✓ Версія ${data} готова. Лаунчер закривається...`
                    statusTxt.style.color = '#4caf50'
                }
                if (progWrap) progWrap.style.display = 'none'
                if (btn) { btn.disabled = true; btn.textContent = 'Встановлення...' }
                break
            case 'error': {
                // Translate common electron-updater / HTTP errors into friendly UA messages
                // instead of dumping a raw stack trace into the UI.
                const raw = String(data || '')
                let friendly = raw
                if (/404|File Not Found|Cannot find channel/i.test(raw)) {
                    friendly = 'На сервері поки немає файлів цієї версії. Спробуйте пізніше або зверніться до адміністратора.'
                } else if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|getaddrinfo/i.test(raw)) {
                    friendly = 'Немає з\'єднання з сервером оновлень. Перевірте інтернет.'
                } else if (/sha512|integrity/i.test(raw)) {
                    friendly = 'Файл оновлення пошкоджено. Спробуйте ще раз.'
                } else if (raw.length > 200) {
                    // Truncate long stack traces — keep first line only
                    friendly = raw.split('\n')[0].slice(0, 200)
                }
                if (statusTxt) {
                    statusTxt.textContent = '✗ ' + friendly
                    statusTxt.style.color = '#ff6b6b'
                    statusTxt.title = raw   // full error available on hover
                }
                if (progWrap) progWrap.style.display = 'none'
                if (btn) { btn.disabled = false; btn.textContent = '⬇ Спробувати знову' }
                break
            }
        }
    })

    btn.addEventListener('click', () => {
        btn.disabled = true
        btn.textContent = 'Завантаження...'
        if (statusEl) statusEl.style.display = ''
        if (statusTxt) { statusTxt.textContent = 'Підготовка...'; statusTxt.style.color = '' }
        if (progWrap) progWrap.style.display = 'none'
        ipcRenderer.send('forceUpdate')
    })
})()
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Prepare update tab for display.
 *
 * @param {Object} data The update data.
 */
let _updaterInitialized = false
function prepareUpdateTab(data = null){
    populateSettingsUpdateInformation(data)
    // Show developer update-source panel only in dev mode
    const srcPanel = document.getElementById('settingsUpdateSourcePanel')
    if (srcPanel && isDev) srcPanel.style.display = ''
    prepareUpdateSourceUI()
    // Ініціалізуємо updater при першому відкритті налаштувань (не при запуску лаунчера)
    if(!isDev && !_updaterInitialized){
        _updaterInitialized = true
        ipcRenderer.send('autoUpdateAction', 'initAutoUpdater', {
            allowPrerelease: ConfigManager.getAllowPrerelease(),
            feed: ConfigManager.getUpdateFeedConfig()
        })
    }
}

// ── Skin system ──────────────────────────────────────────────────────────────
//
// Supported inputs for "Знайти":
//   • Minecraft username (1–16 chars)        → Mojang API → skin texture URL
//   • https://namemc.com/profile/{name}      → extract name → Mojang API
//   • https://namemc.com/skin/{hash}         → direct Crafatar URL
//   • https://mineskin.org/...               → resolve via mineskin API
//   • https://textures.minecraft.net/...     → direct URL (pass-through)
//   • Any other https?://.+\.png URL         → pass-through
//
// "📂 Файл": user picks a local .png → copied to userData/custom-skin.png
//            stored as sentinel value 'LOCAL' in config
//
// At launch (landing.js), 'LOCAL' is translated to http://127.0.0.1:{yggPort}/skin.
// The Yggdrasil server in index.js serves that file and proxies Mojang for other UUIDs.

;(function initSkinUI() {
    const _skinInput     = document.getElementById('settingsSkinInput')
    const _skinHidden    = document.getElementById('settingsSkinUrl')   // cValue="SkinUrl"
    const _skinResolve   = document.getElementById('settingsSkinResolveBtn')
    const _skinFile      = document.getElementById('settingsSkinFileBtn')
    const _skinPreviewRow    = document.getElementById('settingsSkinPreviewRow')
    const _skinFaceCanvas    = document.getElementById('settingsSkinFace')
    const _skinPreviewStatus = document.getElementById('settingsSkinPreviewStatus')

    if (!_skinInput) return   // not on this page

    // ── Preview renderer ──────────────────────────────────────────────────────
    function _renderFace(url) {
        if (!_skinFaceCanvas || !url) return
        if (url === 'LOCAL') {
            // Read from userData via remote
            try {
                const _remote  = require('@electron/remote')
                const _path    = require('path')
                const _fs      = require('fs-extra')
                // New location: {dataDirectory}/launcher/custom-skin.png
                const _skinFile = _path.join(ConfigManager.getLauncherStorageDirectory(), 'custom-skin.png')
                if (_fs.existsSync(_skinFile)) {
                    url = 'file://' + _skinFile.replace(/\\/g, '/')
                } else {
                    _setSkinStatus('✗ Локальний файл скіну не знайдено', true); return
                }
            } catch(e) { _setSkinStatus('✗ ' + e.message, true); return }
        }
        const img = new Image()
        img.crossOrigin = 'Anonymous'
        img.onload = () => {
            const ctx = _skinFaceCanvas.getContext('2d')
            ctx.clearRect(0, 0, 64, 64)
            ctx.imageSmoothingEnabled = false
            ctx.drawImage(img, 8, 8, 8, 8, 0, 0, 64, 64)   // face base layer
            ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 64, 64)  // hat/helmet overlay
            if (_skinPreviewRow) _skinPreviewRow.style.display = 'flex'
            _setSkinStatus('✓ Скін завантажено')
        }
        img.onerror = () => {
            if (_skinPreviewRow) _skinPreviewRow.style.display = 'flex'
            _setSkinStatus('✗ Не вдалося завантажити зображення', true)
            if (_skinFaceCanvas) _skinFaceCanvas.getContext('2d').clearRect(0, 0, 64, 64)
        }
        img.src = url
    }

    function _setSkinStatus(msg, isError = false) {
        if (!_skinPreviewStatus) return
        _skinPreviewStatus.textContent = msg
        _skinPreviewStatus.style.color = isError ? '#ff6b6b' : ''
    }

    // Save resolved URL to config and refresh preview.
    function _applySkinUrl(resolvedUrl, displayText) {
        if (_skinHidden)  _skinHidden.value  = resolvedUrl
        if (_skinInput && displayText !== undefined) _skinInput.value = displayText
        ConfigManager.setSkinUrl(resolvedUrl)
        ConfigManager.save()
        _renderFace(resolvedUrl)
    }

    // ── Mojang API helpers ────────────────────────────────────────────────────
    async function _resolveUsername(username) {
        const got = require('got')
        // Step 1 — UUID lookup
        const profileRes = await got(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`, {
            responseType: 'json', timeout: { request: 8000 }
        })
        const uuid = profileRes.body.id
        if (!uuid) throw new Error('Гравець не знайдений')

        // Step 2 — texture profile
        const textureRes = await got(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`, {
            responseType: 'json', timeout: { request: 8000 }
        })
        const prop = (textureRes.body.properties || []).find(p => p.name === 'textures')
        if (!prop) throw new Error('Профіль не має текстур (можливо, скін не встановлений)')
        const textures = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'))
        const skinUrl = textures.textures && textures.textures.SKIN && textures.textures.SKIN.url
        if (!skinUrl) throw new Error('Скін не знайдено у профілі Mojang')
        return skinUrl
    }

    // ── Main resolver ─────────────────────────────────────────────────────────
    async function _resolveSkinInput(raw) {
        raw = (raw || '').trim()
        if (!raw) throw new Error('Введіть нік або посилання')

        // Direct Minecraft texture URL — pass through
        if (raw.startsWith('https://textures.minecraft.net/')) return raw

        // NameMC profile page: https://namemc.com/profile/Username
        const namemcProfile = raw.match(/namemc\.com\/profile\/([a-zA-Z0-9_]{1,16})/i)
        if (namemcProfile) return _resolveUsername(namemcProfile[1])

        // NameMC skin page: https://namemc.com/skin/HASH — map to Crafatar
        const namemcSkin = raw.match(/namemc\.com\/skin\/([a-f0-9]+)/i)
        if (namemcSkin) return `https://crafatar.com/skins/${namemcSkin[1]}`

        // MineSkin URL: https://mineskin.org/skin/ID  or  /api/get/id/{id}
        const mineskinMatch = raw.match(/mineskin\.org\/(skin\/(\d+)|detail\/(\d+))/i)
        if (mineskinMatch) {
            const got  = require('got')
            const sid  = mineskinMatch[2] || mineskinMatch[3]
            const data = await got(`https://api.mineskin.org/get/id/${sid}`, {
                responseType: 'json', timeout: { request: 8000 }
            })
            const url = data.body?.data?.texture?.skin?.url
            if (!url) throw new Error('MineSkin не повернув URL скіну')
            return url
        }

        // Crafatar URL — pass through
        if (/crafatar\.com\/(skins|renders)\//i.test(raw)) return raw

        // Any direct URL ending with .png
        if (/^https?:\/\/.+\.png(\?.*)?$/i.test(raw)) return raw

        // Plain username (1–16 alphanumeric + underscore)
        if (/^[a-zA-Z0-9_]{1,16}$/.test(raw)) return _resolveUsername(raw)

        // Generic URL — try as direct link
        if (raw.startsWith('http')) return raw

        throw new Error('Не вдалося визначити тип введеного значення')
    }

    // ── "Знайти" button ───────────────────────────────────────────────────────
    if (_skinResolve) {
        _skinResolve.addEventListener('click', async () => {
            const raw = _skinInput ? _skinInput.value.trim() : ''
            if (!raw) { _setSkinStatus('✗ Введіть нік або посилання', true); return }

            _skinResolve.disabled = true
            _skinResolve.textContent = '...'
            _setSkinStatus('Пошук...')

            try {
                const resolvedUrl = await _resolveSkinInput(raw)
                _applySkinUrl(resolvedUrl, raw)   // keep original text, store resolved URL
            } catch(e) {
                _setSkinStatus('✗ ' + e.message, true)
            } finally {
                _skinResolve.disabled = false
                _skinResolve.textContent = 'Знайти'
            }
        })
    }

    // ── "📂 Файл" button ──────────────────────────────────────────────────────
    if (_skinFile) {
        _skinFile.addEventListener('click', async () => {
            const { dialog } = require('@electron/remote')
            const result = await dialog.showOpenDialog({
                title:       'Оберіть файл скіну (PNG 64×64 або 64×32)',
                filters:     [{ name: 'PNG Image', extensions: ['png'] }],
                properties:  ['openFile']
            })
            if (result.canceled || !result.filePaths.length) return

            const srcPath = result.filePaths[0]
            try {
                const _fs      = require('fs-extra')
                const _path    = require('path')
                // Save skin to {dataDirectory}/launcher/ — same place as all other launcher files
                const destDir  = ConfigManager.getLauncherStorageDirectory()
                _fs.ensureDirSync(destDir)
                const destPath = _path.join(destDir, 'custom-skin.png')

                _fs.copySync(srcPath, destPath)
                _applySkinUrl('LOCAL', _path.basename(srcPath))
                _setSkinStatus('✓ Файл завантажено')
            } catch(e) {
                _setSkinStatus('✗ Не вдалося скопіювати файл: ' + e.message, true)
            }
        })
    }

    // ── On page load: restore state ────────────────────────────────────────────
    // initSettingsValues() sets _skinHidden.value via the cValue system.
    // We read the saved URL from ConfigManager directly to avoid timing issues.
    function _restoreSkinState() {
        const savedUrl = ConfigManager.getSkinUrl()
        if (!savedUrl) return

        if (savedUrl === 'LOCAL') {
            if (_skinInput) {
                _skinInput.value       = ''
                _skinInput.placeholder = '📂 Локальний файл (custom-skin.png)'
            }
        } else if (_skinInput && !_skinInput.value) {
            _skinInput.value = savedUrl
        }
        // Sync the hidden field too (in case initSettingsValues hasn't run yet)
        if (_skinHidden) _skinHidden.value = savedUrl
        _renderFace(savedUrl)
    }

    // Fire after the cValue system finishes (it's sync for most fields, ~0ms).
    setTimeout(_restoreSkinState, 100)
})()
// ─────────────────────────────────────────────────────────────────────────────

// Keep the legacy global reference so any code that called renderSkinFacePreview() still works.
function renderSkinFacePreview(url) {
    const c = document.getElementById('settingsSkinFace')
    if (!c || !url) return
    const img = new Image()
    img.crossOrigin = 'Anonymous'
    img.onload = () => {
        const ctx = c.getContext('2d')
        ctx.clearRect(0, 0, 64, 64)
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(img, 8, 8, 8, 8, 0, 0, 64, 64)
        ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 64, 64)
    }
    img.src = url
}

/**
 * Settings preparation functions.
 */

// ── FreePlay RAM slider ───────────────────────────────────────────────────────
function prepareFreePlayRAMSlider() {
    const slider   = document.getElementById('settingsFPMaxRAMRange')
    const label    = document.getElementById('settingsFPMaxRAMText')
    const absMaxEl = document.getElementById('fpRamAbsMax')
    if (!slider) return

    // Ensure freeplay javaConfig exists so getMaxRAM doesn't crash
    ConfigManager.ensureJavaConfig('freeplay', { suggestedMajor: 17, supported: [17, 21] }, null)

    // Physical RAM limit for this machine (GB)
    const absMax = ConfigManager.getAbsoluteMaxRAM()
    const absMin = 1   // minimum 1 GB
    const step   = 0.5

    slider.setAttribute('max',  absMax)
    slider.setAttribute('min',  absMin)
    slider.setAttribute('step', step)

    if (absMaxEl) absMaxEl.textContent = absMax

    // Load saved value
    const savedRaw = ConfigManager.getMaxRAM('freeplay')   // e.g. '4G', '2048M'
    const savedGB  = savedRaw.toUpperCase().endsWith('M')
        ? parseFloat(savedRaw) / 1024
        : parseFloat(savedRaw)
    const clamped  = Math.min(Math.max(savedGB, absMin), absMax)
    slider.setAttribute('value', clamped)
    if (label) label.textContent = clamped % 1 === 0 ? clamped + ' GB' : clamped.toFixed(1) + ' GB'

    // Bind range slider (reuses the existing rangeSlider system)
    bindRangeSlider({ rawServer: { id: 'freeplay-slider-bind' } })

    // Listen for value changes and save immediately
    slider.addEventListener('change', () => {
        const val = Number(slider.getAttribute('value'))
        if (isNaN(val)) return
        const clamped2 = Math.min(Math.max(val, absMin), absMax)
        if (label) label.textContent = clamped2 % 1 === 0 ? clamped2 + ' GB' : clamped2.toFixed(1) + ' GB'

        // Format as G or M
        const ramStr = clamped2 % 1 === 0 ? clamped2 + 'G' : Math.round(clamped2 * 1024) + 'M'
        // setMaxRAM will clamp to absMax internally
        ConfigManager.setMaxRAM('freeplay', ramStr)
        ConfigManager.setMinRAM('freeplay', ramStr)
        ConfigManager.save()
    })
}
// ─────────────────────────────────────────────────────────────────────────────

/**
  * Prepare the entire settings UI.
  *
  * @param {boolean} first Whether or not it is the first load.
  */
async function prepareSettings(first = false) {

    // 🛡️ FIX: якщо акаунт не вибраний
    let authAcc = ConfigManager.getSelectedAccount()

    if (!authAcc) {
        const allAccs = ConfigManager.getAuthAccounts()
        const uuids = Object.keys(allAccs)

        if (uuids.length > 0) {
            setSelectedAccount(uuids[0])
        }
    }

    if(first){
        setupSettingsTabs()
        initSettingsValidators()
        prepareUpdateTab()
        initBackgroundPicker()
        initDirectoryPickers()
        initDataLocationPanel()
    } else {
        await prepareModsTab()
    }

    await initSettingsValues()
    prepareAccountsTab()
    await prepareJavaTab()
    prepareFreePlayRAMSlider()
    prepareAboutTab()

    // 🔥 ОБОВʼЯЗКОВО
    bindAuthAccountLogOut()
}
/**
 * Initialize the background picker in the Launcher settings tab.
 */
function initBackgroundPicker() {
    const bgGrid = document.getElementById('bgGrid')
    if (!bgGrid) return

    // Highlight current background
    function updateBgGridSelection() {
        const current = ConfigManager.getLauncherBackground ? ConfigManager.getLauncherBackground() : null
        bgGrid.querySelectorAll('.bgThumb').forEach(thumb => {
            const bg = thumb.getAttribute('data-bg')
            thumb.classList.toggle('bgSelected', bg === current)
        })
        const pathEl = document.getElementById('bgCurrentPath')
        if (pathEl && current && !current.startsWith('builtin:')) {
            pathEl.textContent = current
        } else if (pathEl) {
            pathEl.textContent = ''
        }
    }

    bgGrid.querySelectorAll('.bgThumb[data-bg]').forEach(thumb => {
        thumb.onclick = () => {
            const bg = thumb.getAttribute('data-bg')
            if (!bg || bg === 'custom') return
            ConfigManager.setLauncherBackground(bg)
            ConfigManager.save()
            applyBackground()
            updateBgGridSelection()
        }
    })

    const browseBtn = document.getElementById('bgBrowseBtn')
    if (browseBtn) {
        browseBtn.onclick = async () => {
            const { dialog } = require('@electron/remote')
            const result = await dialog.showOpenDialog({
                title: 'Оберіть зображення',
                filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
                properties: ['openFile']
            })
            if (!result.canceled && result.filePaths.length > 0) {
                const filePath = result.filePaths[0]
                ConfigManager.setLauncherBackground(filePath)
                ConfigManager.save()
                applyBackground()
                updateBgGridSelection()
                // Mark custom thumb as active
                const customThumb = document.getElementById('bgThumbCustom')
                if (customThumb) customThumb.setAttribute('data-bg', filePath)
                const pathEl = document.getElementById('bgCurrentPath')
                if (pathEl) pathEl.textContent = filePath
            }
        }
    }

    updateBgGridSelection()
}

// ── Data location panel ───────────────────────────────────────────────────────
function initDataLocationPanel() {
    const pathEl     = document.getElementById('dataLocationPath')
    const instances  = document.getElementById('dlocInstances')
    const freeplay   = document.getElementById('dlocFreeplay')
    const common     = document.getElementById('dlocCommon')
    const natives    = document.getElementById('dlocNatives')
    const logs       = document.getElementById('dlocLogs')
    const launcher   = document.getElementById('dlocLauncher')
    const openBtn    = document.getElementById('dataLocationOpenBtn')
    if (!pathEl) return

    const dataDir = ConfigManager.getDataDirectory()
    const pathMod = require('path')

    if (pathEl)   pathEl.textContent   = dataDir
    if (instances) instances.textContent = pathMod.join(dataDir, 'instances') + pathMod.sep
    if (freeplay)  freeplay.textContent  = pathMod.join(dataDir, 'freeplay')  + pathMod.sep
    if (common)    common.textContent    = pathMod.join(dataDir, 'common')    + pathMod.sep
    if (natives)   natives.textContent   = pathMod.join(dataDir, 'temp', 'natives') + pathMod.sep
    if (logs)      logs.textContent      = pathMod.join(dataDir, 'logs')      + pathMod.sep
    if (launcher)  launcher.textContent  = pathMod.join(dataDir, 'launcher')  + pathMod.sep

    if (openBtn) {
        openBtn.onclick = () => {
            const fsEx = require('fs-extra')
            fsEx.ensureDirSync(dataDir)
            require('@electron/remote').shell.openPath(dataDir)
        }
    }
}
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Initialize directory pickers for Free Play and server instance folders.
 */
function initDirectoryPickers() {
    const { dialog } = require('@electron/remote')

    // Free Play directory
    const fpDirInput = document.getElementById('settingsFreePlayDir')
    const fpDirBtn   = document.getElementById('settingsFreePlayDirBtn')
    if (fpDirInput && fpDirBtn) {
        // Load current value
        const currentFp = ConfigManager.getFreePlayDirectory ? ConfigManager.getFreePlayDirectory() : null
        fpDirInput.value = currentFp || ''
        fpDirInput.placeholder = 'За замовчуванням (' + require('path').join(ConfigManager.getDataDirectory(), 'freeplay') + ')'

        fpDirBtn.onclick = async () => {
            const res = await dialog.showOpenDialog({ title: 'Папка вільної гри', properties: ['openDirectory', 'createDirectory'] })
            if (!res.canceled && res.filePaths.length > 0) {
                fpDirInput.value = res.filePaths[0]
                if (ConfigManager.setFreePlayDirectory) ConfigManager.setFreePlayDirectory(res.filePaths[0])
                ConfigManager.save()
            }
        }
    }

    // Instance (server clients) directory
    const instDirInput = document.getElementById('settingsInstanceDir')
    const instDirBtn   = document.getElementById('settingsInstanceDirBtn')
    if (instDirInput && instDirBtn) {
        const currentInst = ConfigManager.getInstanceDirectory ? ConfigManager.getInstanceDirectory() : null
        instDirInput.value = currentInst || ''
        instDirInput.placeholder = 'За замовчуванням (' + require('path').join(ConfigManager.getDataDirectory(), 'instances') + ')'

        instDirBtn.onclick = async () => {
            const res = await dialog.showOpenDialog({ title: 'Папка клієнтів серверів', properties: ['openDirectory', 'createDirectory'] })
            if (!res.canceled && res.filePaths.length > 0) {
                instDirInput.value = res.filePaths[0]
                if (ConfigManager.setInstanceDirectory) ConfigManager.setInstanceDirectory(res.filePaths[0])
                ConfigManager.save()
            }
        }
    }
}

// Prepare the settings UI on startup.
//prepareSettings(true)

// ============================================================
// CurseForge Tab
// ============================================================
(function initCurseForge() {
    const cfApiKeyInput  = document.getElementById('settingsCFApiKey')
    const cfApiSaveBtn   = document.getElementById('settingsCFApiSave')
    const cfApiStatus    = document.getElementById('settingsCFApiStatus')
    const cfSearchInput  = document.getElementById('cfSearchInput')
    const cfSearchCat    = document.getElementById('cfSearchCategory')
    const cfSearchMcVer  = document.getElementById('cfSearchMcVersion')
    const cfSearchBtn    = document.getElementById('cfSearchBtn')
    const cfResultsGrid  = document.getElementById('cfResultsGrid')
    const cfResultsEmpty = document.getElementById('cfResultsEmpty')
    const cfResultsLoad  = document.getElementById('cfResultsLoading')
    const cfModOverlay   = document.getElementById('cfModOverlay')
    const cfOverlayClose = document.getElementById('cfModOverlayClose')
    const cfApiKeyLink   = document.getElementById('cfApiKeyLink')

    // Populate the MC version dropdown lazily on first focus — avoids hitting
    // Mojang's manifest on every Settings open. VersionManager has on-disk +
    // in-memory caching, so this is cheap on subsequent opens.
    let _cfVersionsLoaded = false
    async function _ensureCfVersionsLoaded() {
        if (_cfVersionsLoaded || !cfSearchMcVer) return
        _cfVersionsLoaded = true
        try {
            const VersionManager = require('./assets/js/versionmanager')
            const versions = await VersionManager.fetchVanillaVersions(false)
            const releases = versions.filter(v => v.type === 'release').slice(0, 50)
            for (const v of releases) {
                const opt = document.createElement('option')
                opt.value = v.id; opt.textContent = v.id
                cfSearchMcVer.appendChild(opt)
            }
        } catch (e) {
            console.warn('CF: failed to populate MC version dropdown:', e.message)
        }
    }
    if (cfSearchMcVer) cfSearchMcVer.addEventListener('mousedown', _ensureCfVersionsLoaded, { once: true })

    // ── Where to place a downloaded file, based on the mod's classId ──────────
    // CurseForge classIds (from /v1/categories?gameId=432):
    //   6     → Mod
    //   12    → Resource Pack (Texture Pack legacy)
    //   4471  → Modpack         (these go through cfmodpack.js importer)
    //   6552  → Shader / Shader Pack
    //   4546  → World / Map
    //   17    → World
    function _cfTargetDirForMod(mod, downloadCtx) {
        const pathMod = require('path')
        const classId = mod && mod.classId
        // downloadCtx: { type: 'server'|'freeplay'|'modpack-folder', target: <id or path> }
        // 'server' uses selected distribution server's instance dir.
        // 'freeplay' uses a chosen FreePlay profile directory (target = profile.dir).
        const dataDir     = ConfigManager.getDataDirectory()
        const instanceDir = ConfigManager.getInstanceDirectory()
        const serverId    = ConfigManager.getSelectedServer()
        const serverGameDir = serverId ? pathMod.join(instanceDir, serverId) : null

        // FreePlay profile dir if caller specified one
        const freePlayDir = (downloadCtx && downloadCtx.type === 'freeplay' && downloadCtx.target) || null
        const baseDir = freePlayDir || serverGameDir || pathMod.join(dataDir, 'minecraft-loose')

        switch (classId) {
            case 6:    return pathMod.join(baseDir, 'mods')           // Mod
            case 12:   return pathMod.join(baseDir, 'resourcepacks')  // Resource Pack
            case 6552: return pathMod.join(baseDir, 'shaderpacks')    // Shader
            case 4546:
            case 17:   return pathMod.join(baseDir, 'saves')          // World / Map
            case 4471: return pathMod.join(dataDir, 'curseforge-modpacks')   // Modpack zip
            default:
                // Unknown classId → conservative default: modpacks folder.
                // Logging the classId helps us add new categories as CF adds them.
                console.info('CF: unknown classId', classId, 'for', mod && mod.name)
                return pathMod.join(dataDir, 'curseforge-modpacks')
        }
    }

    // Short human label for the file row footer ("→ Mods", "→ Resource Pack", …).
    function _cfTargetKindForMod(mod) {
        switch (mod && mod.classId) {
            case 6:    return 'Mods'
            case 12:   return 'Resource Pack'
            case 6552: return 'Shader Pack'
            case 4546:
            case 17:   return 'World / Map'
            case 4471: return 'Modpack ZIP'
            default:   return 'CurseForge'
        }
    }

    // Stream download with progress callback. We avoid arrayBuffer() because it
    // buffered the whole file in memory before writing — fine for a 200KB JEI,
    // disastrous for a 500MB modpack ZIP (the renderer hangs for the whole
    // download). Using Node's https streaming via got keeps memory flat.
    function _cfDownloadWithProgress(url, destPath, expectedTotal, onProgress) {
        const got    = require('got')
        const fs     = require('fs-extra')
        const stream = require('stream')
        const { promisify } = require('util')
        const pipeline = promisify(stream.pipeline)

        return new Promise((resolve, reject) => {
            const ws = fs.createWriteStream(destPath)
            const dl = got.stream(url, {
                timeout: { request: 0 },      // no timeout — modpacks can take minutes
                retry:   { limit: 1 },
                headers: { 'User-Agent': 'GummerCraft-Launcher' }
            })

            let received = 0
            // 'downloadProgress' is emitted by got per chunk with { transferred, total, percent }.
            dl.on('downloadProgress', p => {
                received = p.transferred
                const total = p.total || expectedTotal || 0
                const pct = total > 0 ? Math.floor((received / total) * 100) : 0
                try { onProgress && onProgress(pct, received, total) } catch(_) {}
            })
            dl.on('error', err => reject(err))

            pipeline(dl, ws).then(resolve).catch(reject)
        })
    }

    // SHA1/MD5 verify. helios-core has validateLocalFile but importing it from
    // here drags a dependency chain we don't need; native crypto + 1 stream
    // does the job.
    function _cfVerifyHash(filePath, algo, expected) {
        return new Promise((resolve, reject) => {
            const crypto = require('crypto')
            const fs     = require('fs')
            const hash   = crypto.createHash(algo)
            const rs     = fs.createReadStream(filePath)
            rs.on('data', c => hash.update(c))
            rs.on('end',  () => resolve(hash.digest('hex').toLowerCase() === String(expected).toLowerCase()))
            rs.on('error', reject)
        })
    }

    // ── Modpack import flow ────────────────────────────────────────────────────
    // Wired up after a CF modpack ZIP (classId 4471) finishes downloading.
    // Opens the import overlay, drives cfmodpack.importModpack, handles the
    // API-locked-mods pause via a Promise that resolves on "Continue".

    const cfImportOverlay      = document.getElementById('cfImportOverlay')
    const cfImportClose        = document.getElementById('cfImportClose')
    const cfImportStatus       = document.getElementById('cfImportStatus')
    const cfImportProgressFill = document.getElementById('cfImportProgressFill')
    const cfImportTitle        = document.getElementById('cfImportTitle')
    const cfImportManualBlock  = document.getElementById('cfImportManualBlock')
    const cfImportManualList   = document.getElementById('cfImportManualList')
    const cfImportContinueBtn  = document.getElementById('cfImportContinueBtn')
    const cfImportOpenFolderBtn = document.getElementById('cfImportOpenModsFolderBtn')

    if (cfImportClose) cfImportClose.onclick = () => {
        if (cfImportOverlay) cfImportOverlay.style.display = 'none'
    }

    function _cfSetImportStatus(msg)     { if (cfImportStatus) cfImportStatus.textContent = msg }
    function _cfSetImportProgress(pct)   {
        if (cfImportProgressFill) cfImportProgressFill.style.width = Math.max(0, Math.min(100, pct)) + '%'
    }
    function _cfShowImportOverlay(title) {
        if (cfImportTitle)   cfImportTitle.textContent = title || 'Встановлення модпаку'
        if (cfImportOverlay) cfImportOverlay.style.display = 'flex'
        if (cfImportManualBlock) cfImportManualBlock.style.display = 'none'
        _cfSetImportProgress(0)
        _cfSetImportStatus('Підготовка...')
    }

    async function _cfStartModpackImport(zipPath, apiKey) {
        const CfModpack = require('./assets/js/cfmodpack')
        _cfShowImportOverlay('Встановлення модпаку')

        await CfModpack.importModpack(zipPath, {
            apiKey,
            onStatus:    _cfSetImportStatus,
            onProgress:  _cfSetImportProgress,
            onManualMods: (manualList, ctx) => {
                // Returns a Promise that resolves when the player clicks Continue.
                return new Promise((resolve, reject) => {
                    if (!cfImportManualBlock) {
                        // No UI hooked up — surface failure rather than silently skip.
                        return reject(new Error('cfImportManualBlock відсутній в DOM'))
                    }

                    cfImportTitle.textContent = `${ctx.modpackName}: ручне завантаження`
                    cfImportManualBlock.style.display = 'block'
                    cfImportManualList.innerHTML = ''

                    for (const m of manualList) {
                        const row = document.createElement('div')
                        row.className = 'cfManualItem'
                        const nameSpan = document.createElement('span')
                        nameSpan.className = 'cfManualName'
                        nameSpan.textContent = m.fileName
                        const badge = document.createElement('span')
                        badge.className = m.required ? 'cfManualReq' : 'cfManualOpt'
                        badge.textContent = m.required ? 'обов\'язково' : 'опціонально'
                        const openBtn = document.createElement('button')
                        openBtn.className = 'cfManualOpenBtn'
                        openBtn.textContent = '🌐 Відкрити'
                        openBtn.onclick = () => {
                            require('@electron/remote').shell.openExternal(m.pageUrl)
                            openBtn.classList.add('cfManualDone')
                            openBtn.textContent = '✓ Відкрито'
                        }
                        row.appendChild(nameSpan)
                        row.appendChild(badge)
                        row.appendChild(openBtn)
                        cfImportManualList.appendChild(row)
                    }

                    if (cfImportOpenFolderBtn) cfImportOpenFolderBtn.onclick = () => {
                        require('@electron/remote').shell.openPath(ctx.modsDir)
                    }
                    if (cfImportContinueBtn) cfImportContinueBtn.onclick = () => {
                        cfImportManualBlock.style.display = 'none'
                        cfImportTitle.textContent = 'Встановлення модпаку'
                        resolve()
                    }
                })
            }
        })

        // Refresh the FreePlay modpack quick-bar list (if it's visible) so the
        // newly imported pack shows up immediately without a launcher restart.
        // landing.js exposes fpQRefreshModpackBtn + fpQPopulateModpackMenu as
        // free functions on the renderer.
        try {
            if (typeof fpQRefreshModpackBtn === 'function') fpQRefreshModpackBtn()
            if (typeof fpQPopulateModpackMenu === 'function') fpQPopulateModpackMenu()
        } catch(_) {}
    }

    // Populate current key
    if(cfApiKeyInput) cfApiKeyInput.value = ConfigManager.getCurseForgeApiKey() || ''

    // Open API key page in browser
    if(cfApiKeyLink) cfApiKeyLink.onclick = () =>
        require('@electron/remote').shell.openExternal('https://www.curseforge.com/account/api-keys')

    // Save API key
    if(cfApiSaveBtn) cfApiSaveBtn.onclick = () => {
        const key = (cfApiKeyInput.value || '').trim()
        ConfigManager.setCurseForgeApiKey(key || null)
        ConfigManager.save()
        if(cfApiStatus) {
            cfApiStatus.textContent = key ? '✓ Збережено' : '✓ Очищено'
            cfApiStatus.style.color = '#43c628'
            setTimeout(() => { cfApiStatus.textContent = '' }, 2500)
        }
    }

    // Search modpacks
    async function cfDoSearch() {
        if(!cfResultsGrid) return
        const key = ConfigManager.getCurseForgeApiKey()
        if(!key) {
            if(cfResultsEmpty) { cfResultsEmpty.style.display = 'block'; cfResultsEmpty.textContent = '⚠ Спочатку збережіть API ключ.' }
            return
        }
        const query = (cfSearchInput ? cfSearchInput.value : '').trim()
        const cat   = cfSearchCat ? cfSearchCat.value : ''

        cfResultsGrid.innerHTML = ''
        if(cfResultsEmpty) cfResultsEmpty.style.display  = 'none'
        if(cfResultsLoad)  cfResultsLoad.style.display   = 'block'

        try {
            const params = new URLSearchParams({ gameId: '432', pageSize: '20', sortField: '2', sortOrder: 'desc' })
            if(query) params.set('searchFilter', query)
            if(cat)   params.set('classId', cat)

            const resp = await fetch(`https://api.curseforge.com/v1/mods/search?${params}`, {
                headers: { 'x-api-key': key, 'Accept': 'application/json' }
            })
            const json = await resp.json()

            if(cfResultsLoad) cfResultsLoad.style.display = 'none'

            if(!json.data || json.data.length === 0) {
                if(cfResultsEmpty) { cfResultsEmpty.style.display = 'block'; cfResultsEmpty.textContent = 'Нічого не знайдено.' }
                return
            }

            for(const mod of json.data) {
                const card = document.createElement('div')
                card.className = 'cfModCard'
                const logoUrl = mod.logo && mod.logo.thumbnailUrl ? mod.logo.thumbnailUrl : ''
                const author  = mod.authors && mod.authors[0] ? mod.authors[0].name : ''
                const dlCount = (mod.downloadCount || 0).toLocaleString()
                card.innerHTML = `
      <img class="cfModCardLogo" src="${logoUrl}" alt="">
      <div class="cfModCardInfo">
        <div class="cfModCardName">${mod.name}</div>
        <div class="cfModCardAuthor">${author}</div>
        <div class="cfModCardDownloads">⬇ ${dlCount}</div>
      </div>`
      card.querySelectorAll('.cfModCardLogo').forEach(img => {
        img.addEventListener('error', function() { this.style.display = 'none' })
      })
      card.onclick = () => cfOpenMod(mod, key)
                cfResultsGrid.appendChild(card)
            }
        } catch(e) {
            if(cfResultsLoad)  cfResultsLoad.style.display  = 'none'
            if(cfResultsEmpty) { cfResultsEmpty.style.display = 'block'; cfResultsEmpty.textContent = `Помилка: ${e.message}` }
        }
    }

    if(cfSearchBtn)   cfSearchBtn.onclick = cfDoSearch
    if(cfSearchInput) cfSearchInput.addEventListener('keydown', e => { if(e.key === 'Enter') cfDoSearch() })

    // Open mod details overlay
    async function cfOpenMod(mod, key) {
        const logoEl     = document.getElementById('cfModOverlayLogo')
        const nameEl     = document.getElementById('cfModOverlayName')
        const authorEl   = document.getElementById('cfModOverlayAuthor')
        const dlEl       = document.getElementById('cfModOverlayDownloads')
        const descEl     = document.getElementById('cfModOverlayDesc')
        const filesEl    = document.getElementById('cfModFilesList')

        if(logoEl)   logoEl.src           = (mod.logo && mod.logo.url) ? mod.logo.url : ''
        if(nameEl)   nameEl.textContent   = mod.name || ''
        if(authorEl) authorEl.textContent = `Автор: ${mod.authors && mod.authors[0] ? mod.authors[0].name : '?'}`
        if(dlEl)     dlEl.textContent     = `Завантажень: ${(mod.downloadCount || 0).toLocaleString()}`
        if(descEl)   descEl.textContent   = mod.summary || ''
        if(filesEl)  filesEl.innerHTML    = '<span style="color:rgba(255,255,255,0.4)">Завантаження файлів...</span>'

        if(cfModOverlay) cfModOverlay.style.display = 'flex'

        try {
            // Apply MC version filter if the user picked one. Without the filter
            // we used to show every file across all MC versions, which dumped
            // 1.20.x .jars alongside 1.21.x and let players pick the wrong one.
            const mcFilter = cfSearchMcVer && cfSearchMcVer.value ? `&gameVersion=${encodeURIComponent(cfSearchMcVer.value)}` : ''
            const resp = await fetch(`https://api.curseforge.com/v1/mods/${mod.id}/files?pageSize=20${mcFilter}`, {
                headers: { 'x-api-key': key, 'Accept': 'application/json' }
            })
            const json = await resp.json()

            if(!filesEl) return
            filesEl.innerHTML = ''

            if(!json.data || json.data.length === 0) {
                filesEl.innerHTML = '<span style="color:rgba(255,255,255,0.4)">Файлів не знайдено.</span>'
                return
            }

            for(const f of json.data) {
                const item = document.createElement('div')
                item.className = 'cfFileItem'
                const mcVer  = f.gameVersions ? f.gameVersions.join(', ') : ''

                // CF API field semantics:
                //   - downloadUrl: direct CDN url, OR null if the mod author disabled
                //     third-party API distribution. Then we can't fetch, we open
                //     the browser to the file page and let the player drop the
                //     .jar into the mods folder themselves.
                //   - hashes: array of { value, algo }. algo 1 = SHA1, 2 = MD5.
                const apiBlocked = !f.downloadUrl

                const targetDir = _cfTargetDirForMod(mod)
                const targetKind = _cfTargetKindForMod(mod)

                item.innerHTML = `
                    <span class="cfFileName">${f.fileName || ''}</span>
                    <span class="cfFileMeta">${mcVer}${apiBlocked ? ' • <em>тільки вручну</em>' : ''}</span>
                    <button class="cfFileDownBtn">${apiBlocked ? '🌐 Відкрити в браузері' : '⬇ Завантажити'}</button>
                    <div class="cfFileProgress" style="display:none;height:4px;background:#222;margin-top:4px;border-radius:2px;overflow:hidden">
                        <div class="cfFileProgressFill" style="width:0%;height:100%;background:#4caf50;transition:width 120ms"></div>
                    </div>
                    <div class="cfFileTarget" style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:2px">→ ${targetKind} (${targetDir.replace(/\\/g, '/').split('/').slice(-3).join('/')})</div>
                `
                item.querySelector('.cfFileDownBtn').onclick = async () => {
                    const btn = item.querySelector('.cfFileDownBtn')

                    // API-blocked file — open browser + folder, no download here.
                    if (apiBlocked) {
                        const { shell } = require('@electron/remote')
                        const fileUrl = `https://www.curseforge.com/minecraft/${mod.classId === 6 ? 'mc-mods' : 'modpacks'}/${mod.slug}/files/${f.id}`
                        try { fsExtra.ensureDirSync(targetDir) } catch(_) {}
                        shell.openExternal(fileUrl)
                        shell.openPath(targetDir)
                        btn.textContent = '✓ Відкрито'
                        setTimeout(() => { btn.textContent = '🌐 Відкрити в браузері' }, 3000)
                        return
                    }

                    const originalText = btn.textContent
                    const progressEl = item.querySelector('.cfFileProgress')
                    const progressFill = item.querySelector('.cfFileProgressFill')
                    btn.disabled = true
                    btn.textContent = '⬇ Завантаження...'
                    progressEl.style.display = 'block'

                    try { fsExtra.ensureDirSync(targetDir) } catch (err) {
                        btn.disabled = false
                        btn.textContent = originalText
                        progressEl.style.display = 'none'
                        alert(`Не вдалося створити директорію: ${err.message}`)
                        return
                    }

                    const filePath = pathMod.join(targetDir, f.fileName)

                    try {
                        await _cfDownloadWithProgress(f.downloadUrl, filePath, f.fileLength || 0, (pct, recv, total) => {
                            progressFill.style.width = pct + '%'
                            btn.textContent = `⬇ ${pct}% (${(recv/1024/1024).toFixed(1)} MB)`
                        })

                        // SHA1 verify if CF gave us a hash. Algo 1 = SHA1.
                        const sha1Hash = (f.hashes || []).find(h => h.algo === 1)
                        if (sha1Hash && sha1Hash.value) {
                            const ok = await _cfVerifyHash(filePath, 'sha1', sha1Hash.value)
                            if (!ok) {
                                try { fsExtra.removeSync(filePath) } catch(_) {}
                                throw new Error('Файл пошкоджено (SHA1 не збігається). Спробуйте ще раз.')
                            }
                        }

                        btn.textContent = '✓ Завантажено'
                        btn.style.color = '#5a5'
                        progressFill.style.width = '100%'

                        // If this was a Modpack ZIP (classId 4471), the file on disk
                        // is just a CurseForge package — useless without parsing
                        // manifest.json and downloading the listed mods. Auto-trigger
                        // the importer right here so the player doesn't have to
                        // hunt for a separate "Import" button.
                        if (mod.classId === 4471) {
                            try {
                                await _cfStartModpackImport(filePath, key)
                            } catch(importErr) {
                                console.error('CF modpack import failed:', importErr)
                                alert('Модпак завантажено, але встановлення не вдалося: ' + importErr.message)
                            }
                        }

                        setTimeout(() => {
                            btn.disabled = false
                            btn.textContent = originalText
                            btn.style.color = ''
                            progressEl.style.display = 'none'
                            progressFill.style.width = '0%'
                        }, 3000)
                    } catch (err) {
                        btn.disabled = false
                        btn.textContent = originalText
                        btn.style.color = ''
                        progressEl.style.display = 'none'
                        try { fsExtra.removeSync(filePath) } catch(_) {}
                        console.error('CF download error:', err)
                        alert(`Помилка завантаження: ${err.message}`)
                    }
                }
                filesEl.appendChild(item)
            }
        } catch(e) {
            if(filesEl) filesEl.innerHTML = `<span style="color:#e05a5a">Помилка: ${e.message}</span>`
        }
    }

    // Close overlay
    if(cfOverlayClose) cfOverlayClose.onclick = () => { if(cfModOverlay) cfModOverlay.style.display = 'none' }
    if(cfModOverlay)   cfModOverlay.addEventListener('click', e => {
        if(e.target === cfModOverlay) cfModOverlay.style.display = 'none'
    })
})()

