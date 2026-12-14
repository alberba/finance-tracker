import { defineConfig } from 'drizzle-kit'

/**
 * Drizzle Kit config for the relational schema. Migrations in
 * `migrations/` are written by hand:
 * `0000_base.sql` holds the full schema — including the auth admission
 * trigger and the seed row that the Drizzle schema does not represent —
 * and each later change adds the next numbered file. Applied by
 * `scripts/local-init.mjs` (`db:migrate:local`, E2E and the Docker image).
 */
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema/index.ts',
  out: './migrations',
  verbose: true,
  strict: true,
})
