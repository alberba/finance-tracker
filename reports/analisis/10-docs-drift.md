# Auditoría de documentación y drift

Fecha: 2026-11-17. Snapshot: `c066124c` (2026-11-11), árbol limpio salvo `reports/` y snapshots no versionados. Alcance: 38 Markdown en `docs/` (39 entradas con `.DS_Store`) y seis documentos de raíz, 6.733 líneas en `docs/`. Revisión estática con `rg`, lectura y comprobación de enlaces/rutas; sin tests, builds ni instalaciones.

## Veredicto

La documentación no está abandonada: tests, CI y frontend coinciden en general con el código, y no hay enlaces locales rotos en README/AGENTS/docs. El problema es de **gobierno**: solo `CODING_STANDARDS.md` declara precedencia explícita; el resto compite sin dueño, fecha de revisión ni índice. Hay drift factual en versiones, comandos, fuentes y estados de migración, sobre todo en históricos que aún parecen normativos.

- 13 hallazgos: 1 crítica, 8 altas, 3 medias y 1 baja.
- 0 enlaces locales rotos; las rutas muertas están en documentos históricos.
- No hay ADRs superados sin marca: ADR 0005 está bien marcada. El problema son detalles obsoletos en ADRs vigentes (0004, 0006, 0009).

## Qué documento manda en qué

| Tema | Fuente que debería mandar | Estado real |
|---|---|---|
| Reglas de código y revisión | `CODING_STANDARDS.md` | Única con precedencia declarada (`AGENTS.md:22-23`) |
| Diseño nuevo / antiguo | `DESIGN.md` / `design-language.md` | Separación por árbol clara (ADR 0010), pero DESIGN mezcla presente y futuro |
| Capas, navegación y secciones | `docs/architecture/frontend.md` | Actualizado y alineado con `src/config/section-design.ts` |
| Sync v2 campo a campo | `docs/architecture/sync-v2.md` | Correcto y verificable |
| Estrategia y comandos de test | `docs/testing.md`, `docs/playwright.md` | Correctos; duplicados en README y CONTRIBUTING |
| Ejecución, login y despliegue | `docs/operations/self-hosting.md`, `authentication.md` | Self-hosting correcto; authentication con versiones viejas |
| Vocabulario | `GLOSSARY.md` | Bueno, salvo la frase sobre D1 |
| Proceso y PRs | `CONTRIBUTING.md` | Correcto; duplica setup y CI |

## Hallazgos de drift

### H1 — README presenta como producción una imagen que no lo es
**Evidencia:** `README.md:39` dice que la imagen de `local:up` es la misma que corre en producción. `compose.dev.yaml:3-5` construye el target `development` (`Dockerfile:12-17`); producción usa el stage final (`Dockerfile:29-40`). `README.md:76-116` mantiene además 40 líneas de Cloudflare retirado.
**Severidad:** Alta. **Impacto:** un operador puede validar la imagen equivocada o seguir pasos muertos. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** aclarar qué target usa cada comando y mover el detalle Cloudflare al histórico.

### H2 — La guía de autenticación fija versiones que ya no están
**Evidencia:** `docs/operations/authentication.md:3-8` afirma Better Auth 1.7.7, passkey 1.7.7, Resend 6.32.1, `@better-auth/utils` 0.4.2 y Drizzle 0.45.3. El lock y `package.json:98-108` tienen 1.7.18, 1.7.18, 6.37.0, 0.5.1 y 0.45.4.
**Severidad:** Alta. **Impacto:** la guía de seguridad/upgrade parte de una base falsa. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** actualizar y enlazar al lockfile.

### H3 — El documento de Bitvavo contradice ADR 0006 y el código
**Evidencia:** `docs/architecture/bitvavo.md:47-52` dice `effect` 4.0.0, “solo en `src/lib/server/bitvavo/`”, frontera Promise y Zod/Drizzle intactos. `package.json:103` fija 4.1.2; 54 ficheros de `src/` importan `effect`; ADR 0006 adopta Effect de punta a punta.
**Severidad:** Alta. **Impacto:** un agente puede reintroducir la frontera Promise que el ADR prohíbe. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** marcarlo como piloto histórico y conservar solo lo específico de Bitvavo.

### H4 — El runbook de remediación usa un script inexistente
**Evidencia:** `docs/migration/remediacion-v2-runbook.md:53,109` ejecuta `pnpm d1:migrate:remote:v2`; `package.json:9` solo define `d1:migrate:local:v2`. El estado de `:11` (base en `0001`, cinco migraciones pendientes) no corresponde a las 21 migraciones actuales. El documento habla de una rama y un merge ya ocurridos.
**Severidad:** Crítica. **Impacto:** el procedimiento de recuperación no se puede ejecutar tal cual. **Esfuerzo:** S/M. **Confianza:** Alta.
**Recomendación:** archivar; si queda algo, nuevo runbook contra los scripts actuales.

### H5 — Onboarding archivado sigue diciendo “en curso”
**Evidencia:** `docs/archive/onboarding-296.md:3` dice “documento en curso” y `:55` “Brief preparado”. La funcionalidad está implementada: `migrations-v2/0011_onboarding.sql:1`, `src/components/onboarding/WelcomeGuide.vue`, `tests/e2e/onboarding.spec.ts`.
**Severidad:** Alta. **Impacto:** un agente puede reimplementar una guía ya existente. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** banner histórico y enlace al código, o borrar el brief.

### H6 — El informe de rendimiento se lee como actual y no lo es
**Evidencia:** `docs/performance-report.md:3` es del 2026-08-08; `:18` mide el build Cloudflare, pero producción es Node + SQLite (`docs/operations/self-hosting.md:120-124`); `:84` habla de 95 tests. No tiene banner histórico.
**Severidad:** Alta. **Impacto:** conclusiones de rendimiento aplicadas a otro runtime. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** archivar como medición fechada o repetir sobre Node.

### H7 — ADR 0009 justifica el PDF con fuentes que la web nueva ya no usa
**Evidencia:** `docs/adr/0009-...:4-6` dice “las mismas familias que la web (Syne, DM Sans y DM Mono)”; la web nueva usa Unbounded/Manrope (`DESIGN.md:84,94`) y el PDF sigue con Syne (`src/domain/monthly-report/pdf-document.ts:23`).
**Severidad:** Alta. **Impacto:** decisión con rationale falso; el PDF se percibe como deuda no declarada. **Esfuerzo:** S/M. **Confianza:** Alta.
**Recomendación:** añadir nota de estado (“el informe conserva las fuentes v2 mientras dure la migración”) o migrar las fuentes; enmendar el ADR, no reescribirlo.

### H8 — ADR 0004 se contradice sobre `global.css`
**Evidencia:** `docs/adr/0004-...:20-21` dice que la hoja heredada desapareció y `global.css` es “la única hoja”; `:23-27` dice que es la entrada de tres hojas, incluida `legacy.css`. `src/styles/global.css:11-14` importa `common.css`, `legacy.css` y `neon.css`.
**Severidad:** Media. **Impacto:** la ADR que gobierna estilos no permite saber el estado vigente. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** marcar el párrafo de la 2.0.0 como histórico y dejar una única frase de estado actual.

### H9 — DESIGN.md describe como presentes dos capacidades que no existen
**Evidencia:** `DESIGN.md:5` anuncia “cuatro temas seleccionables”; `src/lib/client/theme.ts:8-9` y `src/composables/useThemePreference.ts:13-33` solo ofrecen claro, oscuro y sistema. `src/neon/styles/neon.css:5-8` dice que el selector de temas llegará en otro ticket. `DESIGN.md:723` define `--spacing: 2px`, token ausente de `neon.css`.
**Severidad:** Alta. **Impacto:** quien copie el Quick Start obtiene tokens y una UI distintos. **Esfuerzo:** S/M. **Confianza:** Alta.
**Recomendación:** separar estado y objetivo; añadir un test que compare el `@theme` del Quick Start con `neon.css`.

### H10 — No hay índice ni mapa de autoridad; el coste de contexto es alto
**Evidencia:** no existe `docs/README.md` ni `docs/adr/README.md`; README no enlaza `CODING_STANDARDS.md`, `CONTRIBUTING.md`, `GLOSSARY.md` ni las ADRs. Los 38 Markdown suman 6.733 líneas; el recorrido que dibuja `AGENTS.md:5-26` suma ~2.055 líneas (incluido DESIGN, 736). `DESIGN.md` pesa 48 KB y `docs/design/issue-340-mis-reportes.md` 1.027 líneas.
**Severidad:** Alta. **Impacto:** cada agente decide qué leer; el contexto obligatorio desplaza al código. **Esfuerzo:** M. **Confianza:** Alta.
**Recomendación:** añadir `docs/README.md` (tema → fuente → estado → dueño → revisión) y `docs/adr/README.md` con estado/supera a; enlazarlos desde README y AGENTS.

### H11 — README duplica cuatro documentos y ya ha derivado
**Evidencia:** `README.md:199-305` (107 líneas) repite el flujo de reportes de `docs/context/tabs/reportes.md` y de `.github/`; `:158-197` repite comandos de `docs/testing.md` y `docs/playwright.md`; `:42-58` repite setup de `CONTRIBUTING.md:11-23` y `self-hosting.md:1-28`. `README.md:122` usa `pnpm astro check`, pero el script canónico es `pnpm check` (`package.json:19`), y no menciona `pnpm test:all`.
**Severidad:** Media. **Impacto:** cuatro copias que envejecen a distinta velocidad. **Esfuerzo:** M. **Confianza:** Alta.
**Recomendación:** README de producto (qué es, arranque, enlaces); mover reportes a context/reportes, comandos a testing/playwright y setup a CONTRIBUTING.

### H12 — `docs/design/issue-340` es un plan histórico de 1.027 líneas con metadatos falsos
**Evidencia:** `docs/design/issue-340-mis-reportes.md:12-13` dice “no hay código de producción” y “siguiente paso: implementar”, pero `/reportes` está implementado (`src/components/reports/ReportsPage.vue`, `src/pages/reportes.astro`, `tests/e2e/reports.spec.ts`). El banner histórico (`:3-5`) convive con esos metadatos y con rutas inexistentes (`:883`).
**Severidad:** Media. **Impacto:** 1.027 líneas de coste y una fuente que parece plan vivo. **Esfuerzo:** S/M. **Confianza:** Alta.
**Recomendación:** archivar; conservar las decisiones de producto en `docs/context/tabs/reportes.md` y borrar el plan de implementación.

### H13 — Terminología y artefactos de plantilla
**Evidencia:** `GLOSSARY.md:3` sitúa D1 “en el destino Cloudflare”, cuando D1 solo queda para desarrollo/tests y producción es SQLite (`self-hosting.md:120-124`). `docs/agents/*` está en inglés dentro de un repo en español; `docs/agents/triage-labels.md:15` conserva “Edit the right-hand column”. Ninguno tiene dueño ni “última revisión”.
**Severidad:** Baja. **Impacto:** ruido y pérdida de confianza. **Esfuerzo:** S. **Confianza:** Alta.
**Recomendación:** corregir la frase, adaptar `docs/agents/` y añadir frontmatter mínimo (`status`, `owner`, `reviewed`).

## Duplicación y jerarquía

La duplicación es intencional pero no está gestionada: setup/login en README, CONTRIBUTING y self-hosting; tests/CI en README, CONTRIBUTING, CODING_STANDARDS, testing y playwright; estilos en CODING_STANDARDS, ADRs 0004/0010, design-language y DESIGN; reportes web en README, context/reportes, issue-340 y `.github/`.

La jerarquía solo funciona para código. Para diseño hay una regla binaria clara, pero DESIGN mezcla estado y objetivo. En operaciones, README/self-hosting/CONTRIBUTING se solapan sin precedencia.

## Documentos: veredicto

| Documento | Veredicto | Motivo |
|---|---|---|
| `AGENTS.md` | Mantener | Conciso; añadir enlace al índice y a GLOSSARY/ADRs |
| `README.md` | Actualizar | H1, H11; quitar deploy Cloudflare y detalle de reportes |
| `CODING_STANDARDS.md` | Mantener | Fuente única de reglas; enlazar desde README |
| `DESIGN.md` | Actualizar | H9; separar presente/objetivo y validar tokens |
| `GLOSSARY.md` | Actualizar | H13; frase sobre D1 |
| `CONTRIBUTING.md` | Mantener | Correcto; enlazar comandos canónicos |
| ADRs 0001-0003, 0007-0008, 0010 | Mantener | Vigentes y acotadas |
| ADR 0004 | Actualizar | H8; nota histórica |
| ADR 0005 | Mantener | Correctamente marcada como reemplazada |
| ADR 0006 | Actualizar | Estado de zod/versión 4.1.2; H3 |
| ADR 0009 | Actualizar | H7; fuentes del PDF |
| `docs/architecture/frontend.md`, `sync-v2.md`, `design-language.md` | Mantener | Alineados; solo DESIGN tiene drift de diseño |
| `docs/architecture/bitvavo.md` | Actualizar | H3 |
| `docs/operations/self-hosting.md` | Mantener | Correcto; el título “local” se queda corto |
| `docs/operations/authentication.md` | Actualizar | H2 |
| `docs/testing.md` / `docs/playwright.md` | Mantener | Comandos y CI verificados |
| `docs/context/tabs/*`, `docs/agents/*` | Mantener | Contexto útil; adaptar idioma/plantilla (H13) |
| `docs/performance-report.md` | Archivar | H6 |
| `docs/archive/onboarding-296.md` | Archivar/borrar | H5 |
| `docs/archive/security-dependency-patches.md` | Mover a operations | Sigue activo (`pnpm-workspace.yaml:42-47`) |
| `docs/archive/cutover-runbook.md`, `d1-v2-persistence-audit.md`, `work-packages.md`, `estilos-tailwind-vs-css.md` | Mantener históricos | Banner correcto |
| `docs/migration/remediacion-v2-runbook.md` | Archivar | H4 |
| `docs/migration/retention-checklist.md` | Archivar como registro | Cerrado; no es guía viva |
| `docs/design/issue-340-mis-reportes.md` | Archivar/borrar plan | H12 |
| `docs/research/effect-ts-viabilidad.md` | Marcar superado | Su recomendación (solo servidor, sin zod) la sustituye ADR 0006 |
| `docs/research/pdf-*`, `bitvavo-*`, `investment-*`, `sync-*` | Mantener | Investigación fechada; no normativa |

## Plan de acción

1. **Corregir lo que induce a error (S):** H1-H5, H7 y H9; son frases o banners, no reescrituras.
2. **Archivar en bloque (S/M):** performance, onboarding, remediación, retention, issue-340 y el plan de reportes, con banner uniforme (“histórico; no ejecutar”) y fecha.
3. **Fusionar (M):** README → producto + enlaces; reportes → context/reportes; setup → CONTRIBUTING; comandos → testing/playwright; CI → playwright.
4. **Añadir (M):** `docs/README.md` y `docs/adr/README.md`; frontmatter `status/owner/reviewed`; `docs:check` que valide enlaces, rutas, scripts de `package.json` y tokens de DESIGN.
5. **Fuente única:** CODING_STANDARDS (código), DESIGN/design-language (diseño por árbol), frontend (capas), sync-v2 (campo a campo), testing/playwright (tests), self-hosting/authentication (operación), GLOSSARY (vocabulario), CONTRIBUTING (proceso).

Lo sano: enlaces, referencias de tests, CI y mapa de secciones al día; ADR 0005 bien marcada. El esfuerzo debe ir a gobernar el archivo.
