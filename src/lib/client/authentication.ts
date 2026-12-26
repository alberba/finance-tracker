/**
 * Better Auth's browser client and the small helpers around it.
 *
 * Deliberately free of Effect: the login page is the first thing an anonymous
 * visitor hydrates, so it imports only this module and loads the
 * Effect-backed `authenticationRequest` on demand for the recover-access form.
 */

import { createAuthClient } from 'better-auth/client'
import { emailOTPClient } from 'better-auth/client/plugins'
import { passkeyClient } from '@better-auth/passkey/client'

import { DEMO_REQUEST_HEADER, isDemoMode } from '../../scripts/demo-mode'
import { isKnownAccessError } from './access-errors'

export const authentication = createAuthClient({
  plugins: [emailOTPClient(), passkeyClient()],
  fetchOptions: isDemoMode() ? { headers: { [DEMO_REQUEST_HEADER]: '1' } } : {},
})

export function openFinanzas(): void {
  window.location.assign('/')
}

interface AuthenticationFailure {
  code?: string
  message?: string
  reference?: string
  /** Our own server wrote the message, which is already in Spanish. */
  own?: boolean
}

/** Throws what was refused: Better Auth's answers with no translation, with a sentence for them all. */
export async function requireAuthenticationResult(result: {
  error?: AuthenticationFailure | null
}): Promise<void> {
  if (!result.error) return
  const { message = '', own, reference } = result.error
  throw new Error(
    own || isKnownAccessError(message)
      ? message
      : 'No se pudo completar la operación. Inténtalo de nuevo.',
    { cause: reference },
  )
}

/** Closing the browser's dialog or letting it time out: the browser does not tell them apart. */
const PASSKEY_DISMISSED = ['ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', 'ERROR_CEREMONY_ABORTED']

const UNSUPPORTED_DEVICE = 'Este dispositivo no admite passkeys.'
const PASSKEY_REFUSALS: Record<string, string> = {
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: 'Este dispositivo ya tiene una passkey tuya.',
  ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT: UNSUPPORTED_DEVICE,
  ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT: UNSUPPORTED_DEVICE,
  ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG: UNSUPPORTED_DEVICE,
}

/**
 * The result of a passkey operation: false when the user left the browser's dialog, which is no
 * failure. What the browser refuses is told by its code, because its text is in English and varies.
 */
export async function requirePasskeyResult(result: {
  error?: AuthenticationFailure | null
}): Promise<boolean> {
  const code = result.error?.code ?? ''
  if (PASSKEY_DISMISSED.includes(code)) return false
  if (/^(ERROR_|UNKNOWN_ERROR$|AUTH_CANCELLED$)/.test(code)) {
    throw new Error(
      window.PublicKeyCredential
        ? (PASSKEY_REFUSALS[code] ?? 'No se pudo comprobar la passkey. Inténtalo de nuevo.')
        : 'Este navegador no admite passkeys.',
    )
  }
  await requireAuthenticationResult(result)
  return true
}
