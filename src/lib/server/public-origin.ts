import type { RuntimeEnv } from './runtime-env'

/**
 * The origin people open the app at, from `BETTER_AUTH_URL`. Never take it from the request:
 * without `security.allowedDomains`, Astro ignores the proxy's Host and protocol, and every
 * request URL says `http://localhost:<port>`.
 */
export function publicOrigin(env: RuntimeEnv | undefined): string | undefined {
  try {
    return env?.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : undefined
  } catch {
    return undefined
  }
}
