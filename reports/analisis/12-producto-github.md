# 12 · Producto y gestión en GitHub

Fecha: 2026-11-17. Repo `alberba/finance-tracker`. Solo lectura; nada ejecutado sobre GitHub.

## Veredicto

El proyecto **no está desbordado, pero sí en un pico de WIP con señales de pérdida de control**. La épica #419 va por ~60 % (20 de 30 sub-issues cerradas en 9 días) y el flujo de PRs es rápido (mediana 0,5 h), pero coinciden cuatro frentes: un PR de 13 307 líneas sin una sola revisión (#494, 5 días), 11 tickets de épica abiertos sin actividad desde el 11-11, 27 issues abiertas —5 sin criterios de aceptación—, y 108 ramas locales / 69 remotas de las que ~57 son restos de PRs ya fusionados. El riesgo dominante no es el volumen de backlog, sino **la integración final**: `origin/epic/neon-de-garaje` está 94 commits por delante y 12 por detrás de `main`, y el merge de prueba da **8 conflictos**.

## Métricas

| Métrica | Valor | Lectura |
|---|---|---|
| PRs fusionadas (consultadas) | 242 | — |
| Vida mediana / p90 de PR | 0,5 h / 44 h | Sano, pero casi todo son PRs de una sesión |
| PRs/semana | 41 (W44), 2 (W45), 36 (W46) | Flujo **a ráfagas**, no sostenido |
| Issues cerradas: mediana / p90 | 1,6 d / 16,7 d | Cola real de 44–59 d |
| Issues abiertas | 27 | 13 de #419 (11 + 453/454) |
| CI 30 d | 81 runs, 9 fallos (11 %), 2 cancelados | Aceptable |
| Browser regression | 1 fallo / 10 | Aceptable |
| Dependabot Updates | 8 fallos / 15 (53 %) | Ruido alto |
| Release / versión | 1 tag (`v2.0.0`, 09-10); `package.json` 2.0.0 | ~240 PRs sin release posterior |

## Backlog: temas, duplicados y calidad

**Grupos.** (1) Rediseño #419: #440, #444–#445, #447–#454. (2) Sync/recuperación: #488–#493, con AC verificables y grafo nativo correcto (#490←#489, #491←#490, #492←#490, #493←#492). (3) Bugs web: #330 (categoría/broker vacío, 28 d, `ready-for-agent`), #350 (reiniciar categoría, 24 d, triage). (4) Ideas/decisiones: #389, #480, #407, #270, #191, #264.

| Par | Diagnóstico | Sev. | Esf. | Conf. |
|---|---|---|---|---|
| #448 ↔ PR #485 | El PR dice `Closes #448` y se fusionó, pero #448 sigue abierta: GitHub no cierra contra rama no-default y se olvidó el cierre manual. **Bloquea #449**. | Alto | S | Alta |
| #445 ↔ #444 | Los temas se eligen “en Configuración” (escritorio y móvil), pero #445 solo bloquea por #443; #444 toca la misma página. Orden no garantizado. | Medio | S | Alta |
| #389 ↔ #480 | Ambas son retirada/traspaso de ahorro; #389 es pregunta sin AC y #480 feature con 5 decisiones abiertas. Deberían ser una decisión. | Medio | S | Media |
| #330 ↔ #350 | Misma zona (categorías), bug vs. comportamiento; no duplicados, pero #350 exige decisión de producto. | Bajo | S | Media |
| #264 ↔ #492/#493 | #264 concentra transiciones/avisos del aporte; #492/#493 la escritura recurrente. Solapamiento parcial en “avisos”. | Medio | M | Media |
| #191 ↔ #190 | `Blocked by #190`, cerrada el 04-10: bloqueo obsoleto que la mantiene 59 d aparcada. | Medio | S | Alta |

**Sin criterios de aceptación:** #264, #270, #330, #350, #389 y #480 (tiene “Terminado cuando” pero 5 decisiones abiertas); #407 depende de decisiones pendientes. Las 9 tickets de épica restantes y #487–#493 sí tienen AC accionables.

**Etiquetas:** ninguna issue abierta lleva prioridad (`P1`/`P2` solo 5 usos históricos) ni milestone (0). Conviven `bug`/`feature`/`enhancement` (abiertas) y `type:bug`/`type:enhancement` (cerradas). Ninguna sin etiqueta, pero #191 y #264 solo tienen `ready-for-agent`, sin tipo.

## PRs: el punto de riesgo

**#494 (feat #487), Alto, M, confianza alta.** 47 commits, 71 ficheros, **+13 307/−1 600**, CI verde, `MERGEABLE/CLEAN`, 4,7 días abierto, **0 reviews y 0 comentarios**. Cierra #487–#493 y toca `src/stores/sync.ts` y `src/scripts/shell.ts`. Concentra seis tickets de sync, el área de mayor riesgo del repo. Contra la épica genera **10 conflictos**, incluidos `sync.ts`, `tests/unit/live-market-recurring.test.ts` y los mismos 8 ficheros de proceso que el merge final. Recomendación: revisión dirigida (no línea a línea) de sync/outbox y los ficheros que chocan, y fusionar **antes** que la épica para resolver el conflicto una vez.

**#496–#501 (Dependabot), Medio, S.** 6 PRs; #497 falla “D1 migrations and PR build” y “PR smoke E2E” (grupo astro-vite-cloudflare, 9 updates); #501 falla Vitest (other-maintenance). #496 (security) verde hace 3,3 días. Dos PRs rotas en el grupo que más cambia el runtime: dividir el grupo o fijar orden de merge.

**#454 no es un PR: es una issue `ready-for-human`.** No existe ningún PR `epic/neon-de-garaje → main` (`gh pr list --head` vacío). El plan es correcto, pero su AC (“rama al día, checks verdes”) hoy es falso: 12 commits por detrás y 8 conflictos.

## Épica #419 y retirada

El plan de convivencia/retirada **está claro**: ADR 0010 define toggle, frontera, puntos de unión, CSS en tres partes y borrado mecánico; #453 tiene AC verificables; #454 cubre el merge único. Hay grafo nativo (`blocked_by`, 30 sub-issues). Dos defectos:

1. **#453 no está bloqueada por todo lo que debe.** Su `blocked_by` termina en #449: **faltan #450, #451 y #452**. Con el grafo actual, #453 aparecería desbloqueada con login, onboarding y detalle móvil de reportes sin hacer, y #454 podría dispararse antes. Alto/S/alta.
2. **Alcance sin issue:** #480 se declara `Parent #419` y pide una tarjeta en Patrimonio, pero **no es sub-issue de #419** ni figura en el orden de la épica. Es alcance nuevo en una épica de rediseño, con 5 decisiones abiertas y datos inexistentes. Alto impacto en el criterio de cierre.

**Orden ejecutable:** sí, salvo #448 (hecha pero abierta) y #445/#444. El resto es secuencial y correcto (#440←#439, #447←#446, #449←#448, #450←#449, #451/#452←marcos). Login y onboarding llevan `ready-for-agent` pero su AC exige **aprobación humana de capturas**: no son AFK.

## Ramas y worktrees

- **108 locales.** 49 son ancestro de `main`; 72 tienen todos sus parches en `main` (incluye squash); 4 en la épica. **76 borrables sin pérdida**.
- **32 con parches no localizados** por `git cherry`: 18 son restos de tickets del 9–11 nov ya fusionados por squash en `origin/epic` (issue-432/434/436/438, settings-2560px, implement-430/435, t3/*, claude/*). Las otras **14 (jul–oct) nunca tuvieron PR**: `Mejora-y-migración-tailwind`, `codex/corrige-edicin-de-seguimiento`, `claude/cleanup-issues-agents`, `claude/demo-mode-fake-data`, `fix/issue-34/47/49`, `d1-v2/*` (5), `feat/investment-operation-aggregate` (28 commits), `codex/bitvavo-contract-probe` (17), `feat/effect-client-baseline-2` (11), `fix/d1-snapshot-write-limit` (5). **Solo estas protegen trabajo no fusionado**: archivar como tag/bundle o descartar explícitamente.
- **Punteros muertos:** 12+ ramas con 0 commits por delante (`worktree-agent-*`, `codex/300-30x`, `feat/rediseno-cristal`, `Diseño-Objetivos`) y `main` local 12 por detrás.
- **Remotas:** 69; **55 de PRs fusionados + 2 cerrados siguen existiendo** porque `delete_branch_on_merge=false` (82 % de basura).
- **Worktrees:** 3. `settings-2560px` es #486, ya fusionada; el de Orca está `locked` y detached desde el 9-11 (podar).
- **Riesgo inmediato:** el checkout está en `epic/neon-de-garaje` local, **56 commits por detrás de `origin/epic`**; trabajar aquí duplica o revierte lo ya mezclado.

## Proceso

| Pieza | Estado | Sev. |
|---|---|---|
| Milestones | 0 | Medio |
| Project board | Solo “TeenWish — Lanzamiento”, ajeno | Medio |
| Releases / changelog | 1 tag (`v2.0.0`), sin `CHANGELOG`; deploy en cada merge a `main` | Medio |
| Versionado | `2.0.0` congelado pese a ~240 PRs | Medio |
| Plantillas issue/PR | No existen | Bajo |
| Decisiones | 10 ADRs; ADR 0010 correcta; `TESTING_STANDARDS.md` (#495) | Sano |
| Seguridad/deps | `audit.yml` semanal abre issue; #380 se cerró el mismo segundo; sin issue abierta pese a 2 PRs en rojo | Medio |

Sin milestone/board no se puede responder “qué falta para cerrar la épica” sin leer 30 sub-issues; el versionado desacoplado del deploy impide saber qué corre en producción.

## Top 5 decisiones (2 semanas)

| # | Decisión | Por qué | Esf. |
|---|---|---|---|
| 1 | **Revisar y fusionar #494 ya**, con foco en `sync.ts`/outbox y los 10 ficheros que chocan con la épica; luego actualizar `origin/epic` desde `main`. | Elimina el PR más grande sin revisión y evita multiplicar el conflicto en #454. | M |
| 2 | **Cerrar #448** y **añadir #450–#452 al `blocked_by` de #453**; quitar #190 del bloqueo de #191. | Desbloquea #449 y evita un cierre prematuro de la épica. | S |
| 3 | **Sacar #480 de #419** y unirlo con #389 en una decisión; timebox a #270 y decidir #264 vs #492/#493. | Reduce alcance y cola >20 d sin tocar código. | S/M |
| 4 | **Limpiar ramas/worktrees:** `delete_branch_on_merge`, borrar 76 ramas sin pérdida + 57 remotas, podar 2 worktrees, archivar las 6 antiguas con commits únicos. | 108 locales y 82 % de remotas obsoletas ocultan el trabajo real. | S |
| 5 | **Milestone y release de la épica:** crear milestone “neón de garaje”, ordenar #440/#444/#445/#447/#449–#452 y tagear `v2.1.0` con changelog al mergear #454. | Convierte 94 commits y 447 ficheros en una entrega verificable. | M |

## Límites de confianza

Métricas de `gh` sobre 242 PRs y 168 issues cerradas; CI limitado a 30 días. La clasificación de ramas usa `git cherry` y nombres de PR: las 18 de squash requieren `git diff` antes de borrar (confianza media). No he abierto logs completos de #497/#501: el fallo se atribuye por checks. #389/#480 se valoran como solapamiento de dominio, no duplicado literal.
