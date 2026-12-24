export interface RuntimeEnv {
  BETTER_AUTH_URL?: string
  BETTER_AUTH_SECRET?: string
  RESEND_API_KEY?: string
  RESEND_FROM?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  /** Loopback-only external mail server for the authentication E2E. */
  TEST_RESEND_URL?: string
  GITHUB_ISSUE_TOKEN?: string
  GITHUB_TOKEN?: string
  GITHUB_OWNER?: string
  GITHUB_REPO?: string
  /**
   * Login de la cuenta que publica las aclaraciones, para tokens de GitHub App
   * que no pueden llamar a `/user` (#340). Opcional.
   */
  GITHUB_BOT_LOGIN?: string
  SENTRY_DSN?: string
  MARKET_DATA_PROVIDER?: string
  COINGECKO_API_KEY?: string
  COINGECKO_API_PLAN?: string
  MARKET_QUOTE_STALE_MINUTES?: string
  MARKET_QUOTE_CACHE_SECONDS?: string
  /**
   * Test-only principal injection. The middleware additionally requires a
   * loopback `BETTER_AUTH_URL`, so a deployed flag cannot enable impersonation.
   */
  TEST_AUTH_ENABLED?: string
  /**
   * Vitest-only seam: a real `Db` over the test's SQLite, injected through
   * `locals` so route tests exercise production code without mocking
   * `src/db/client`. Production request code never populates it; the cast to
   * `Db` lives in `src/db/client.ts`.
   */
  db?: unknown
  /**
   * Base64-encoded AES-256 key used by
   * `src/lib/server/crypto/data-encryption.ts` to encrypt/decrypt
   * `integration_credentials.ciphertext`. Required in any environment that
   * writes or reads credentials through that repository.
   */
  DATA_ENCRYPTION_KEY?: string
  /**
   * Previous AES-256 key (base64), kept only long enough to decrypt rows
   * still encrypted under `DATA_ENCRYPTION_KEY_VERSION - 1` during a key
   * rotation window.
   */
  DATA_ENCRYPTION_KEY_PREVIOUS?: string
  /** Version number of `DATA_ENCRYPTION_KEY`. Defaults to `1` when unset. */
  DATA_ENCRYPTION_KEY_VERSION?: string
  /** Trusted client-IP header behind a self-hosted proxy; defaults to `cf-connecting-ip` (see `clientIpHeader`). */
  CLIENT_IP_HEADER?: string
  /** "true" answers every request with a 503 maintenance page (see `maintenance.ts`). */
  MAINTENANCE_MODE?: string
}

type LocalsWithTestRuntime = { runtimeEnv?: RuntimeEnv }

/**
 * The server's configuration: the process environment. `runtimeEnv` is an
 * explicit Vitest-only seam; production request code never populates it.
 */
export function getRuntimeEnv(locals?: App.Locals): RuntimeEnv {
  return (locals as LocalsWithTestRuntime | undefined)?.runtimeEnv ?? (process.env as RuntimeEnv)
}
