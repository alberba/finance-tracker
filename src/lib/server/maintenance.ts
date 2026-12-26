/** Maintenance switch: while `MAINTENANCE_MODE` is "true" every request but the healthcheck gets a 503. */

import type { RuntimeEnv } from './runtime-env'
import { statusResponse } from './status-page'

const RETRY_AFTER_SECONDS = '3600'

export function isMaintenanceMode(env: RuntimeEnv | undefined): boolean {
  return env?.MAINTENANCE_MODE === 'true'
}

/** 503 for the whole app; API callers get JSON so a queued sync keeps retrying. */
export function maintenanceResponse(request: Request): Response {
  return statusResponse(request, {
    status: 503,
    error: 'La aplicación está en mantenimiento.',
    title: 'En mantenimiento',
    message:
      'Estamos actualizando la aplicación. Tus datos están a salvo; vuelve a intentarlo más tarde.',
    headers: { 'Retry-After': RETRY_AFTER_SECONDS },
  })
}
