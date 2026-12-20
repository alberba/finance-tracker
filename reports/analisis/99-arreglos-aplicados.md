# Arreglos aplicados tras la auditoría

Fecha: 2026-11-17. Rama: `fix/auditoria-hallazgos`, creada desde `c066124c` (`origin/epic/neon-de-garaje`). No se ha hecho push.

## Qué se ha corregido

| Commit | Cambio | Verificación |
|---|---|---|
| `5ea21e39` | **Bitvavo + wipe/reset:** se elimina la conexión y sus previews antes de borrar las cuentas; `bitvavo_connections` entra en `isReferenced` para que borrar una cuenta desde sync devuelva `RejectedCommandError`. | Tests de `state-lifecycle` (reset con Bitvavo y borrado rechazado). |
| `d39dfb53` | **`/api/changes`:** `ORDER BY revision`; `since`/`cursor` debe ser entero. **`userSettings`:** el change log guarda la fila resultante (con `version`), no el patch. | Tests de `changes` (orden y 1.5 → 400) y `settings-version` (payload con versión + proyección). |
| `8842b506` | **Smoke de PR:** se ejecutan `bitvavo.spec.ts` y `movement-commands.spec.ts` con la config de sync-v2, que usa el runtime Worker correcto. | `pnpm test:e2e:sync-v2 --grep @smoke`: **3/3**. |
| `f406796d` | **Docs:** versiones de auth, informe de rendimiento y runbook D1 marcados como históricos, ocho secciones migradas, `NeonPopover` retirado de la guía, `local:up` vs producción, `pnpm check`. | `pnpm check`, `pnpm lint`. |
| `82a096d8` | **`DesignToggle`:** el test ya no confunde la cookie vacía `finance-design=` con un valor escrito. | Test de componente. |
| `477d1716` | **`.gitignore`:** `.pnpm-store/` (store local de pnpm, 2,2 GB). | — |
| `7ea79fe5` | **`vue-tsc`:** `pnpm check` typechequea los 241 SFC Vue; se corrigen los 8 errores que destapó. | `pnpm check` (0 errores). |
| `b82a67a3` | **Cobertura con sentido:** incluye `src/neon` (TS), `src/db`, `src/pages/api` y `middleware`; excluye la presentación; umbrales 80/72/78/82; CI ejecuta `test:coverage` y publica el resumen. | `pnpm test:coverage` (80,48/72,38/78,72/82,32). |
| `dcfbcf37` | **Recurrentes (F9):** el ancla de `startDate` se conserva al cruzar meses/años (31/01 → 28/02 → 31/03; 29/02 → 28/02 → 29/02 en bisiesto); una regla editada no genera ocurrencias antes de su nuevo inicio; el pronóstico de suscripciones usa el día del próximo cobro. | Tests de 31/01, 29/02, 2028, edición de inicio y pronóstico. |
| `e4a268f8` | **TWR (F6):** `getContributionEntriesFromSnapshots` prefiere el `portfolioValue` pre-flujo guardado en vez del total del snapshot; un mes plano deja de mostrar −4,17 %. | Test de aporte + mes plano. |
| `9f5338eb` | **Activo por instrumento (F2):** `matchesInvestmentAsset` prioriza `instrumentId`/`investmentAssetId`; la categoría queda como respaldo legacy. Se propaga a valoración, capital por activo, detalle y view-models. | Test de movimiento vinculado con categoría distinta. |

## Verificación ejecutada

```text
pnpm gate           → 252 ficheros, 2372 tests, 0 fallos
pnpm check          → astro check (0 errores) + vue-tsc (0 errores)
pnpm test:coverage  → 80,52 % líneas / 72,48 % ramas / 78,76 % funciones / 82,36 % statements
pnpm build          → OK (Cloudflare/Worker; solo warning de chunks >500 kB)
pnpm test:e2e:sync-v2 --grep @smoke → 3/3
```

La suite E2E necesitó `HOME=/tmp/e2e-home` por la sandbox de este entorno (wrangler no podía escribir en `~/Library/Preferences/.wrangler`); no es un fallo del repo. En CI no hace falta.

## Lo que queda abierto (no se ha tocado)

- Subir los umbrales de cobertura con tests de comportamiento (no con casos de relleno).
- Deploy con backup, tag por SHA y rollback.
- Protección de `main`, CodeQL #1/#2 y actions por SHA.
- Bugs de dominio restantes: inversión a coste, FX fijo 1, precio unitario en céntimos, Stock Events duplicado y splits/dividendos. Recurrentes, TWR y atribución por instrumento ya están corregidos.
- Merge de la épica (#454) y PR #494.
- Retirada del diseño viejo (#453).
- `functional-durations.json` y presupuesto de CI.

Los informes completos están en `reports/analisis/`; este fichero solo resume la primera tanda de arreglos.
