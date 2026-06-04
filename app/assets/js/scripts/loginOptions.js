'use strict'

const loginOptionsCancelContainer = document.getElementById('loginOptionCancelContainer')
const loginOptionMicrosoft = document.getElementById('loginOptionMicrosoft')
const loginOptionMojang = document.getElementById('loginOptionMojang')
const loginOptionsCancelButton = document.getElementById('loginOptionCancelButton')
const loginOptionOffline = document.getElementById('loginOptionOffline')
const loginOptionOfflineForm = document.getElementById('loginOptionOfflineForm')
const loginOptionOfflineUsername = document.getElementById('loginOptionOfflineUsername')
const loginOptionOfflineSubmit = document.getElementById('loginOptionOfflineSubmit')
const loginOptionOfflineError = document.getElementById('loginOptionOfflineError')

let loginOptionsCancellable = false

let loginOptionsViewOnLoginSuccess
let loginOptionsViewOnLoginCancel
let loginOptionsViewOnCancel
let loginOptionsViewCancelHandler

function loginOptionsCancelEnabled(val){
    if(val){
        $(loginOptionsCancelContainer).show()
    } else {
        $(loginOptionsCancelContainer).hide()
    }
}

if(loginOptionMicrosoft) {
    loginOptionMicrosoft.onclick = (e) => {
        switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
            ipcRenderer.send(
                MSFT_OPCODE.OPEN_LOGIN,
                loginOptionsViewOnLoginSuccess,
                loginOptionsViewOnLoginCancel
            )
        })
    }
}

if(loginOptionMojang) {
    loginOptionMojang.onclick = (e) => {
        switchView(getCurrentView(), VIEWS.login, 500, 500, () => {
            loginViewOnSuccess = loginOptionsViewOnLoginSuccess
            loginViewOnCancel = loginOptionsViewOnLoginCancel
            loginViewCancelEnabled(true)
        })
    }
}

// Offline login
if(loginOptionOffline) {
    loginOptionOffline.onclick = () => {
        if(!loginOptionOfflineForm) return
        loginOptionOfflineForm.style.display = loginOptionOfflineForm.style.display === 'none' ? 'block' : 'none'
        if(loginOptionOfflineForm.style.display === 'block' && loginOptionOfflineUsername) {
            loginOptionOfflineUsername.focus()
        }
    }
}

const offlineNickRe = /^[a-zA-Z0-9_]{3,16}$/

if(loginOptionOfflineUsername) {
    loginOptionOfflineUsername.addEventListener('input', () => {
        const valid = offlineNickRe.test(loginOptionOfflineUsername.value.trim())
        if(loginOptionOfflineSubmit) loginOptionOfflineSubmit.disabled = !valid
        if(loginOptionOfflineError) {
            loginOptionOfflineError.style.display = loginOptionOfflineUsername.value.length > 0 && !valid ? 'block' : 'none'
        }
    })

    loginOptionOfflineUsername.addEventListener('keydown', (e) => {
        if(e.key === 'Enter' && loginOptionOfflineSubmit && !loginOptionOfflineSubmit.disabled) {
            loginOptionOfflineSubmit.click()
        }
    })
}

if(loginOptionOfflineSubmit) {
  loginOptionOfflineSubmit.onclick = async () => {
    if(!loginOptionOfflineUsername) return
    const username = loginOptionOfflineUsername.value.trim()
    if(!username) return
    loginOptionOfflineSubmit.disabled = true
    try {
      const authAcc = AuthManager.addOfflineAccount(username)
      ConfigManager.save()
      if(typeof updateSelectedAccount === 'function') updateSelectedAccount(authAcc)
      loginOptionOfflineUsername.value = ''
      if(loginOptionOfflineForm) loginOptionOfflineForm.style.display = 'none'
      loginOptionOfflineSubmit.disabled = false
      const targetView = loginOptionsViewOnLoginSuccess || VIEWS.landing
      switchView(getCurrentView(), targetView, 500, 500, () => {
        loginOptionsViewOnLoginSuccess = null
        loginOptionsViewOnLoginCancel = null
      })
    } catch(err) {
      console.error('Offline login error:', err)
      loginOptionOfflineSubmit.disabled = false
    }
  }
}

if(loginOptionsCancelButton) {
    loginOptionsCancelButton.onclick = (e) => {
        switchView(getCurrentView(), loginOptionsViewOnCancel, 500, 500, () => {
            if(typeof loginUsername !== 'undefined') loginUsername.value = ''
            if(typeof loginPassword !== 'undefined') loginPassword.value = ''
            if(loginOptionsViewCancelHandler != null){
                loginOptionsViewCancelHandler()
                loginOptionsViewCancelHandler = null
            }
        })
    }
}
