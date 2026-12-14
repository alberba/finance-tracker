/// <reference types="vite-svg-loader" />

import type { AuthPrincipal } from './lib/server/auth/principal'

declare global {
  interface ImportMeta {
    readonly env: ImportMetaEnv
  }

  namespace App {
    interface Locals {
      /** Test-only configuration injection; production reads `process.env`. */
      runtimeEnv?: import('./lib/server/runtime-env').RuntimeEnv
      /** Populated by `src/middleware.ts` after the session is authenticated. */
      principal?: AuthPrincipal
    }
  }
}

export {}
