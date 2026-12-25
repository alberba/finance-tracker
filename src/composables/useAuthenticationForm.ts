import { useAuthenticationAction } from './useAuthenticationAction'
import { computed, shallowRef, watch } from 'vue'
type AuthenticationModule = typeof import('../lib/client/authentication')
let authPromise: Promise<AuthenticationModule> | null = null
function loadAuth(): Promise<AuthenticationModule> {
  authPromise ??= import('../lib/client/authentication').catch((cause: unknown) => {
    authPromise = null
    throw cause
  })
  return authPromise
}
function warmAuth(): void {
  if (typeof window === 'undefined') return
  const load = () => void loadAuth()
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(load)
  else window.setTimeout(load, 1500)
}
warmAuth()
export type AccessMode = 'code' | 'password' | 'register' | 'verify' | 'recover'
const CHOOSE_PASSWORD =
  'Correo verificado. No hemos podido confirmar que el acceso anterior a esta cuenta lo pusiste tú, así que ya no vale. Pide un código y elige una contraseña nueva.'
/** `account-creator.ts` adds it to the verification answers; Better Auth's types do not know it. */
function passwordRevoked(data: object | null): boolean {
  return data !== null && 'passwordRevoked' in data
}
export function useAuthenticationForm(
  options: {
    verifyEmail?: string
    choosePasswordEmail?: string
    initialError?: string
    initialReference?: string
  } = {},
) {
  const mode = shallowRef<AccessMode>(
    options.verifyEmail ? 'verify' : options.choosePasswordEmail ? 'recover' : 'password',
  )
  const email = shallowRef(options.verifyEmail ?? options.choosePasswordEmail ?? '')
  const password = shallowRef('')
  const otp = shallowRef('')
  const sent = shallowRef(false)
  const { busy, message, error, reference, run } = useAuthenticationAction()
  error.value = options.initialError ?? ''
  if (options.choosePasswordEmail) message.value = CHOOSE_PASSWORD
  reference.value = options.initialReference ?? ''
  const needsCode = computed(() => ['code', 'verify', 'recover'].includes(mode.value))
  const needsPassword = computed(() => ['password', 'register', 'recover'].includes(mode.value))
  watch(
    email,
    () => {
      sent.value = false
      otp.value = ''
      message.value = ''
      error.value = ''
    },
    { flush: 'sync' },
  )
  function changeMode(value: AccessMode) {
    mode.value = value
    sent.value = false
    otp.value = ''
    message.value = ''
    error.value = ''
  }
  function choosePassword() {
    changeMode('recover')
    message.value = CHOOSE_PASSWORD
  }
  function sendCode() {
    const recipient = email.value
    const requestedMode = mode.value
    return run(async () => {
      const { authentication, requireAuthenticationResult } = await loadAuth()
      await requireAuthenticationResult(
        await authentication.emailOtp.sendVerificationOtp({
          email: recipient,
          type:
            mode.value === 'recover'
              ? 'forget-password'
              : mode.value === 'verify'
                ? 'email-verification'
                : 'sign-in',
        }),
      )
      if (email.value !== recipient || mode.value !== requestedMode) return
      sent.value = true
      message.value = 'Revisa tu correo. El código caduca en 10 minutos.'
    })
  }
  function submit() {
    if (needsCode.value && (!sent.value || !/^[0-9]{6}$/.test(otp.value))) return
    return run(async () => {
      const { authentication, requireAuthenticationResult, openFinanzas } = await loadAuth()
      if (mode.value === 'register') {
        await requireAuthenticationResult(
          await authentication.signUp.email({
            email: email.value,
            password: password.value,
            name: email.value.split('@')[0],
            callbackURL: '/',
          }),
        )
        changeMode('verify')
        password.value = ''
        message.value = 'Verifica tu correo con el enlace recibido o solicita un código.'
        return
      }
      if (mode.value === 'recover') {
        // Rare path: keep the Effect-backed request out of the login bundle.
        const [{ authenticationRequest }, { runClientHttp }] = await Promise.all([
          import('../lib/client/authentication-request'),
          import('../lib/client/runtime'),
        ])
        await runClientHttp(
          authenticationRequest('/api/recover-access', {
            email: email.value,
            otp: otp.value,
            password: password.value,
          }),
        )
      } else if (mode.value === 'verify') {
        const result = await authentication.emailOtp.verifyEmail({
          email: email.value,
          otp: otp.value,
        })
        await requireAuthenticationResult(result)
        if (passwordRevoked(result.data)) return choosePassword()
        const session = await authentication.getSession()
        if (!session.data?.user.emailVerified) {
          changeMode('code')
          message.value = 'Correo verificado. Solicita un código para entrar.'
          return
        }
      } else if (mode.value === 'password') {
        const result = await authentication.signIn.email({
          email: email.value,
          password: password.value,
        })
        if (result.error?.code === 'EMAIL_NOT_VERIFIED') {
          changeMode('verify')
          password.value = ''
          return
        }
        await requireAuthenticationResult(result)
      } else {
        const result = await authentication.signIn.emailOtp({ email: email.value, otp: otp.value })
        await requireAuthenticationResult(result)
        if (passwordRevoked(result.data)) return choosePassword()
      }
      openFinanzas()
    })
  }
  function social(provider: 'google' | 'github') {
    return run(async () => {
      const { authentication, requireAuthenticationResult } = await loadAuth()
      await requireAuthenticationResult(
        await authentication.signIn.social({
          provider,
          callbackURL: '/',
          errorCallbackURL: '/login',
        }),
      )
    })
  }
  function passkey() {
    return run(async () => {
      const { authentication, requirePasskeyResult, openFinanzas } = await loadAuth()
      if (await requirePasskeyResult(await authentication.signIn.passkey())) openFinanzas()
      else message.value = 'No se ha usado ninguna passkey.'
    })
  }
  return {
    mode,
    email,
    password,
    otp,
    sent,
    busy,
    message,
    error,
    reference,
    needsCode,
    needsPassword,
    changeMode,
    sendCode,
    submit,
    social,
    passkey,
  }
}
