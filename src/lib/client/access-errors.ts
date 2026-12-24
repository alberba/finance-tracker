/**
 * Better Auth answers in English. The login and «Acceso y seguridad» show its
 * common refusals in Spanish; anything else is already Spanish and passes
 * through as it came.
 */
const SPANISH: Record<string, string> = {
  'Invalid email or password': 'El correo o la contraseña no son correctos.',
  'Invalid password': 'La contraseña no es correcta.',
  'Invalid OTP': 'El código no es correcto. Revisa el último que te enviamos.',
  'OTP expired': 'El código ha caducado. Pide otro.',
  'Too many requests. Please try again later.': 'Demasiados intentos. Espera un momento.',
  'Too many attempts': 'Demasiados intentos. Pide un código nuevo.',
  'Password too short': 'La contraseña es demasiado corta.',
  Unauthorized: 'Tu sesión venció. Vuelve a entrar o recarga la página.',
  'Session is not fresh': 'Por seguridad, cierra sesión y vuelve a entrar.',
  'Challenge not found': 'La petición ha caducado. Inténtalo de nuevo.',
  'Passkey not found': 'Esa passkey ya no está registrada.',
  'Authentication failed': 'No se pudo comprobar la passkey. Inténtalo de nuevo.',
  'Failed to verify registration': 'No se pudo comprobar la passkey. Inténtalo de nuevo.',
  'You are not allowed to register this passkey': 'Tu sesión ha cambiado. Recarga la página.',
  'User not found': 'No hay ninguna cuenta con ese correo.',
  'User already exists.': 'Ya hay una cuenta con ese correo.',
  'User already exists. Use another email.': 'Ya hay una cuenta con ese correo.',
}

/** `fetch` found no network: its own text is in English and changes with the browser. */
export const NO_CONNECTION = 'Sin conexión. Inténtalo de nuevo.'

export function isKnownAccessError(message: string): boolean {
  return Object.hasOwn(SPANISH, message)
}

export function accessErrorText(message: string): string {
  return SPANISH[message] ?? message
}
