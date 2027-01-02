# AGENTS.md

## Context

- Issues: use `gh` with GitHub Issues; read an issue with
  `gh issue view N --json title,body,labels,comments` (`--comments` prints nothing); read [issue-tracker](docs/agents/issue-tracker.md) for
  operations and the issue-comments gotcha.
- Triage: read [triage-labels](docs/agents/triage-labels.md) for the canonical roles and labels.
- Domain exploration: read [domain](docs/agents/domain.md) for vocabulary and ADRs.
- Financial model: types in `src/domain/model.ts`, rules in `src/domain/<concept>/`; `src/lib/*.ts`
  holds only primitives (numbers, money, dates) and `src/scripts` only the shell.
- Sync changes: start at the entity registry (`src/lib/server/sync/entity-registry.ts`); read
  [sync](docs/architecture/sync.md) for the per-entity pattern and cross-tab concurrency.
- Adding/changing a movement type: what depends on it lives in `MOVEMENT_TYPES`
  (`src/domain/transactions/movement-types.ts`) and `Record<TransactionType, …>` tables;
  `bun run check` and `bun run lint` mark every site that still needs it.
- UI or `/design`: [DESIGN.md](DESIGN.md) is authoritative (tokens, themes, fonts, responsive,
  mobile). It exceeds one Read (~25k tokens): list its sections with `grep -n '^##' DESIGN.md`,
  read _Do's and Don'ts_ and the sections you touch, not the whole file. The UI lives in `src/neon/`; shared code (`domain`, `lib`, `stores`…) never imports it
  (`bun run lint` enforces it).
- Integrations, reconciliation or provenance: start at the provider contract
  (`src/lib/server/integrations/contract.ts`) and the engine (`src/lib/server/integrations/engine.ts`);
  read [integrations](docs/architecture/integrations.md).
- Bitvavo import or sync: read [bitvavo](docs/architecture/bitvavo.md) for the provider-specific
  adapter and accounting contract.
- Where am I, is this worktree's dev server up, how do I log in: `bun run dev:status` (read-only;
  the SessionStart hook prints it). Never start dev in the main checkout from a worktree session.
- See a UI change: `bun run shot <ruta…>` (1512 and 390 px, demo data, `--account` or `--empty` for a
  user with no data, dark theme, no entry animation; without a dev server it serves the build the E2E
  share; ask for every route in one call) writes
  PNGs to `.scratch/shots/`. For a sheet or dialog, open it with `--click "<button name>"` or
  repeatable `--step` (`click:<nombre>`, `drag:x1,y1>x2,y2`, `wait:<ms>`); for interaction evidence
  record `--video captures/x.webm`. To compare several, add `--sheet` and read only `hoja.png`. Before/after for a PR: recipe in
  [TESTING](docs/TESTING.md#ver-una-pantalla-en-local).
  Don't write ad-hoc Playwright scripts for screenshots.
- Prototype of an existing page: a variant over the real page, with the demo data, captured with `shot`
  at 1512 (it also takes a local `.html`).
- Browser preview tools (T3 `preview_*`, Claude Browser): run `bun run dev:status` first, because a
  server from an earlier turn is gone (`ERR_CONNECTION_REFUSED`, 6 times). Open your own tab: an
  old `tabId` may be closed or belong to another session. Reload with `preview_navigate`, not
  `location.reload()` inside `preview_evaluate` (the evaluation dies with the page). Target
  elements by role, label or `data-*`, not by a class that matches every row (strict mode).
- Run or log in locally (dev server, `dev:account`, `shot`, `db:query`, phone): read
  [dev-local](docs/operations/dev-local.md). Docker, SQLite and production on Oracle:
  [self-hosting](docs/operations/self-hosting.md); Better Auth:
  [authentication](docs/operations/authentication.md).
- Coding and review: [CODING_STANDARDS.md](CODING_STANDARDS.md) is authoritative, including the
  Standards axis of `/code-review`. Report conflicting narrative docs as drift.
- Tests (Vitest, Vue, Astro or Playwright): before writing, modifying or deleting one, read
  [TESTING_STANDARDS.md](TESTING_STANDARDS.md). It is authoritative for test rules; the narrative
  doc is `docs/playwright.md`.
- Functional UI changes (behavior, not only styles): add or update the E2E case in `tests/e2e`
  before finishing; see [CONTRIBUTING](CONTRIBUTING.md#pull-requests).
- Setup, branches, commits and PRs: read [CONTRIBUTING.md](CONTRIBUTING.md).
- Adding or changing E2E cases, running E2E, CI or browser failures: read
  [playwright](docs/playwright.md).

## Delegation

`/implement-spec` and other fan-outs ask for maximum concurrency; here that hit the API rate limit
and killed three implementers mid-ticket at once (#560, #561, #563). In this repo:

- At most 3 implementer subagents running at a time; queue the rest of the frontier.
- Each implementer commits after every green step and pushes its branch, so a resume after a
  rate limit starts from the last commit, not from scratch.
- Implementers run targeted tests only; the coordinator runs `gate` and the E2E, once, at the end.
  Each gate takes up to 1.9 GB and each E2E run 2 GB, and they add up across worktrees.
- `delegate_task` children run with `runtimeMode: "full-access"`.
- `html_preview` and `html_render` take a file `path` only in a full-access thread; in any other,
  pass the page as `html` from the first call, with remote fonts instead of embedded ones.

## Execution

Use `bun` (`bun install --frozen-lockfile`, `bun run <script>`, `bunx`); discover commands in `package.json`. Never `bun test`: it is Bun's own runner, not the `test` script.
During `/implement`, run typecheck and targeted tests often; the final verification is in
[TESTING_STANDARDS](TESTING_STANDARDS.md) › Ejecución.

- Targeted loop: `bunx vitest run <file>`, `bun run test:changed`, `bun run check:vue`; one E2E spec:
  `bun run test:e2e tests/e2e/<spec>.spec.ts --project=chromium --reporter=line` (~10 s; `*-mobile`
  specs use `--project=mobile-chrome`). After a failure add `--last-failed`, and run the whole spec
  once when it passes. In each round of changes, run only the specs of what you touched.
- Before the PR, once the user has approved the result: `bun run gate` and then `bun run test:e2e:final`
  (every case, and it lists the failures; `test:e2e` stops at the first one). Never two suites at once.
- Dev server: run by an agent, `bun run dev:worktree` returns once the server is up and leaves it in
  the background. No `&`, `nohup` or `until curl` loops; stop it with `bunx astro dev stop`. In T3 it
  dies when your turn ends: for the user, ask them to start it.
- Local data: `bun run db:query "<sql>"` (read-only). To reproduce with the user's real data, ask
  for a JSON export and load it with `bun run dev:account <email> <file>`.
- Waiting on CI: `watch_pull_request` when available, or `bun run ci:wait [pr]` in the background: it
  waits for the checks and prints the tail of each failed job's log. Never a foreground `sleep` or a
  `gh pr checks` loop (it exits 8 while checks are pending).
