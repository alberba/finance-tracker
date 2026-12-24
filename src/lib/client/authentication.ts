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

import { isKnownAccessError } from './access-errors'

export const authentication = createAuthClient({ plugins: [emailOTPClient(), passkeyClient()] })

export function openFinanzas(): void {
  window.location.assign('/')
}

export async function requireAuthenticationResult(result: {
  error?: { message?: string; reference?: string } | null
}): Promise<void> {
  if (result.error) {
    throw new Error(result.error.message ?? 'No se pudo completar el acceso.', {
      cause: result.error.reference,
    })
  }
}

/** Closing the browser's dialog or letting it time out: the browser does not tell them apart. */
const PASSKEY_DISMISSED = ['ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', 'ERROR_CEREMONY_ABORTED']

/** The one answer of our own server among Better Auth's: its text is already in Spanish. */
const UNAVAILABLE = 503

const UNSUPPORTED_DEVICE = 'Este dispositivo no admite passkeys.'
const PASSKEY_REFUSALS: Record<string, string> = {
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: 'Este dispositivo ya tiene una passkey tuya.',
  ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT: UNSUPPORTED_DEVICE,
  ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT: UNSUPPORTED_DEVICE,
  ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG: UNSUPPORTED_DEVICE,
}

/**
 * The result of a passkey operation: false when the user left the browser's dialog, which is no
 * failure. What the browser refuses is told by its code, because its text is in English and varies;
 * what Better Auth refuses and has no translation, with a sentence for them all.
 */
export async function requirePasskeyResult(result: {
  error?: { code?: string; message?: string; reference?: string; status?: number } | null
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
  const { error } = result
  if (error && error.status !== UNAVAILABLE && !isKnownAccessError(error.message ?? '')) {
    throw new Error('No se pudo completar la operación. Inténtalo de nuevo.', {
      cause: error.reference,
    })
  }
  await requireAuthenticationResult(result)
  return true
}
