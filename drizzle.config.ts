import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit config for the relational schema (WP1). Generates SQL
 * migrations into `migrations/`, applied with the `d1:migrate:local`
 * script in `package.json`.
 */
export default defineConfig({
  dialect: "sqlite",
  driver: "d1-http",
  schema: "./src/db/schema/index.ts",
  out: "./migrations",
  verbose: true,
  strict: true,
});
