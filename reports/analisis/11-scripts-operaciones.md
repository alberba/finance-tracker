# 11 — Scripts, operaciones y jobs

Fecha: 2026-11-17. Alcance: 27 ficheros de `scripts/`, `src/scripts` (runtime de cliente, sin procesos operativos), workflows, Docker/compose, migraciones v2 y runbooks. Solo lectura; sin ejecutar scripts destructivos.

**Veredicto:** la operación local está bien resuelta (dry-run, secretos 0600, guardas Docker, reparación transaccional y tests). Producción depende de estado no versionado (compose de Oracle, timer) y pasos manuales sin red de seguridad; el runbook de reparación vigente apunta a D1, que ya no es el destino.

## Hallazgos

### 1. Crítico — Despliegue con migraciones automáticas, sin backup ni rollback
`deploy.yml:65-76` reconstruye la imagen, recrea el contenedor y solo espera el healthcheck. La imagen siempre se etiqueta `finance-tracker:selfhost` y el arranque aplica migraciones pendientes (`Dockerfile:40`, `scripts/local-init.mjs:11-19`; `self-hosting.md:154`). No hay backup previo, comprobación de migración ni imagen anterior etiquetada; si falla la salud, solo registra logs y hace `exit 1`.
**Impacto:** una migración destructiva o un build malo deja la app caída sin vuelta atrás; el punto de restauración puede tener hasta 24 h. **Esfuerzo M · Confianza alta.**
**Recomendación:** backup + `PRAGMA integrity_check`; tag por SHA con retención; migrar en paso controlado; rollback automático a la imagen anterior si no llega a `healthy`; bloquear `DROP`/`DELETE` sin aprobación.

### 2. Crítico — Backups en el mismo servidor, no versionados y sin verificación
`self-hosting.md:157-161` describe 14 copias diarias en `/var/backups/finance` y admite «añade una copia externa». El compose de producción, el timer y el script de backup/restauración no están en el repo. Sin alerta de timer fallido ni prueba de restauración; tampoco hay retención de `audit_events`/sync (`src/db/repositories/audit-events.ts:48-51` cita una limpieza WP11 inexistente), así que base y copias crecen.
**Impacto:** pérdida total si cae el servidor; fallo silencioso; disco lleno. **Esfuerzo M · Confianza alta (ausencia verificada; la falta de alerta es inferencia de los docs).**
**Recomendación:** versionar compose/units/scripts; copia externa cifrada (restic/rclone); alerta por ejecución perdida; simulacro mensual de restauración; retención de audit/sync y `VACUUM` en mantenimiento.

### 3. Alto — El runbook de remediación no es ejecutable y está obsoleto
`remediacion-v2-runbook.md:53` y `:109` invocan `pnpm d1:migrate:remote:v2`, que no existe: `package.json:9` solo define `d1:migrate:local:v2`. Opera sobre D1 con `wrangler` (`:34-35`, `:69`, `:94`) y «Workers Builds» (`:114`), pero producción es Docker + SQLite en Oracle (`self-hosting.md:122-128`). `:120-130` dice que el emisor vuelca tablas enteras y hay que recortar el SQL a mano, pero el código emite solo las sentencias del plan (`scripts/lib/repair-plan.ts:1088-1115`).
**Impacto:** el operador se bloquea o ejecuta contra la D1 retirada; recortar SQL a mano invita a corromperlo; no hay runbook para la producción SQLite. **Esfuerzo M · Confianza alta.**
**Recomendación:** archivarlo con banner y escribir uno para SQLite/Oracle (parar app, backup, copia del volumen, `tsx` en el host, aplicar, verificar); añadir el script remoto o eliminar sus referencias; borrar la trampa ya corregida.

### 4. Alto — `db:repair` acepta cualquier JSON como backup, sin validar procedencia
`loadRepairBackup` solo comprueba la forma (`scripts/lib/repair-plan.ts:682-700`); el CLI no lee `meta.savedAt` ni `source` (`scripts/repair-corrupted-data.ts:123-137`). El runbook (`:37-40`) exige el export anterior al corte y que un export `sync-v2` no sirva, pero esa condición queda en manos humanas.
**Impacto:** un export posterior a la corrupción produce un plan vacío o restaura valores corruptos; el operador ve «reparación completada» sin reparación real. **Esfuerzo S · Confianza alta.**
**Recomendación:** exigir `--backup-cutoff` o validar `savedAt`/`source`; rechazar `sync-v2`; imprimir metadatos y SHA-256; confirmar si el backup es más reciente que el corte.

### 5. Alto — El SQL remoto se genera después de mutar la copia local y no se previsualiza
`repair-corrupted-data.ts:181-191` aplica el plan y solo después escribe `--remote-sql-out`; la emisión puede fallar por una tabla desconocida (`repair-plan.ts:982-984`, `:1064-1066`) o permisos, dejando la copia local reparada y el remoto intacto. Al repetir, el plan ya puede estar vacío. En simulación, `--remote-sql-out` se ignora. El SQL no tiene transacción ni reanudación (`:103`).
**Impacto:** divergencia local/remoto y cambios que nunca llegan; SQL no revisable antes de escribir. **Esfuerzo M · Confianza alta.**
**Recomendación:** construir y validar el SQL antes de `applyRepairPlan`, permitirlo en `--dry-run`, escritura atómica 0600, `ON CONFLICT DO NOTHING` y guardas `changes()` para reejecución, y consulta de verificación. El contador `referencesRepointed` sube aunque el `UPDATE` no toque filas (`:1242`).

### 6. Alto — Jobs sin owner ni alerta; la auditoría silencia fallos nuevos
`browser-regression.yml:3-6` se programa semanalmente sin paso de fallo que abra issue o notifique; `deploy.yml:74-76` solo termina en error. `audit.yml:36-44` crea issue únicamente si no hay una abierta con el mismo título: una issue vieja oculta CVEs posteriores. El presupuesto mide el reloj del workflow, con la cola de runners (`browser-regression.yml:128-130`; `playwright.md:122-123`). `enrich-web-issue.yml:58-63` instala `@opencode/cli` global con `OPENCODE_GO_API_KEY` y sin `--ignore-scripts`. Dependabot no asigna reviewer y acumula PRs rojas (#497, #501).
**Impacto:** regresiones, caídas o CVEs pueden pasar semanas inadvertidas; falsos rojos por cola; riesgo de exfiltración por un paquete comprometido. **Esfuerzo S · Confianza alta.**
**Recomendación:** `if: failure()` que abra/actualice issue con label y owner (o ntfy/Slack); reutilizar y cerrar la issue de auditoría al volver a verde; medir duración de jobs, no el inicio; `npm install -g --ignore-scripts` o tarball con integridad.

### 7. Medio — Gobernanza de migraciones y bases existentes frágil
Hay dos `0002_*` y tres `0003_*`; el runner ordena alfabéticamente y solo registra el nombre (`scripts/local-init.mjs:10-18`), sin checksum: una migración aplicada que se edite se ignora. `CONTRIBUTING.md:80` lo prohíbe por disciplina, no por máquina. `drizzle.config.ts:4-8` promete generación, pero no hay `_journal.json` (solo `meta/0000_snapshot.json`) ni `db:generate`; el flujo real es SQL a mano (`docs/architecture/sync-v2.md:39`). `openLocalV2Db` solo migra si el fichero no existe (`scripts/lib/local-v2-db.ts:37-49`): una base antigua se abre sin esquema actualizado.
**Impacto:** orden distinto entre base nueva y existente, deriva esquema/migraciones sin detectar y fallos de `db:repair`/`reports:backfill` según la antigüedad del fichero. **Esfuerzo M · Confianza alta.**
**Recomendación:** numeración única y secuencial; checksum con fallo si cambia una migración aplicada; test de actualización desde la release anterior; `pnpm db:check` esquema vs. migraciones; aplicar siempre migraciones pendientes o abortar con mensaje explícito.

### 8. Medio — Producción no reproducible; reparación y hardening fuera del repo
El compose de producción vive solo en el servidor (`self-hosting.md:126`). La imagen final copia `dist`, migraciones y `local-init` y poda devDependencies (`Dockerfile:19-20`, `:32-36`), así que `db:repair`/`reports:backfill` (`package.json:10-11`, vía `tsx`) no pueden ejecutarse dentro del contenedor. `compose.yaml:11-23` no limita logs/memoria ni comprueba la BD; `Dockerfile:1` no fija digest.
**Impacto:** reconstruir producción depende de conocimiento tribal; no hay vía documentada para reparar el volumen de Oracle; logs/OOM tumban el servicio y el healthcheck aprueba una base corrupta. **Esfuerzo M · Confianza alta.**
**Recomendación:** versionar compose/units sin secretos; documentar reparación desde host con imagen de herramientas o target `tools` con `tsx`; logging rotado, límites de memoria, `/api/health` con lectura de BD y digest fijado.

### 9. Medio — La restauración de snapshots puede perder la cuenta en silencio
`repair-plan.ts:560-564` convierte un `accountLegacyId` desconocido en `accountId: null`; el resumen solo muestra el número de saldos (`:860-865`). El esquema permite `account_id` nulo (`src/db/schema/wealth.ts:54`): la reparación termina «con éxito» con saldos sin cuenta.
**Impacto:** patrimonio por cuenta y TWR distorsionados, sin aviso. **Esfuerzo S · Confianza alta.**
**Recomendación:** abortar o listar los `accountLegacyId` no resueltos; exigir `--allow-unmapped-accounts`; test con cuenta desconocida.

### 10. Bajo — Secretos y artefactos con permisos por defecto
`setup-worktree.sh:13-21` copia `.dev.vars` con tokens reales a cada worktree; `extract_excel_seed.py:495-502` escribe el JSON financiero con umask 0644; `repair-plan.ts:1128` y `reports-backfill.ts:217` escriben SQL con datos sin permisos restrictivos. `README.md:310-312` avisa, pero no hay defensa técnica.
**Impacto:** fuga local o commit accidental; los tokens se multiplican por worktree. **Esfuerzo S · Confianza alta.**
**Recomendación:** `chmod 600` en toda salida con datos, rechazar `--output` dentro del repo, tokens de desarrollo con alcance mínimo y no copiar credenciales de producción a worktrees.

## Checklist de operaciones de riesgo

| Operación | Antes | Verificación / rollback |
|---|---|---|
| Desplegar / migrar | Backup + `integrity_check`; imagen SHA | Health real; volver a la imagen anterior y restaurar |
| `db:repair --execute` | Copia fresca; backup validado; dry-run | `foreign_key_check`; contrastar recuentos; copia previa |
| `--remote-sql-out` / D1 | Export reciente; un usuario; backup | Guardas o transacción; verificación; export previo |
| `reports:backfill` | Copia reciente; token de lectura | Dry-run; idempotencia; muestrear issues |
| `local:archive` | Worktree ≠ principal; datos prescindibles | Sin rollback: el volumen se destruye |
| Restaurar backup | App parada; copia externa verificada | `integrity_check` + `foreign_key_check` + login |
| SQL `release-stuck` (`scripts/sql/release-stuck-sync-commands.sql:19-22`) | `SELECT` de reservas >5 min; backup | `DELETE` manual, sin rollback |

## Qué automatizar

1. **Deploy con red:** backup, integridad, tag SHA, retención de imágenes y rollback.
2. **Migraciones:** checksum, detección de SQL destructivo y test de actualización.
3. **Reparación:** SQL previsualizable, validación previa y verificación posterior.
4. **Backup:** copia externa, alerta por timer perdido y simulacro mensual.
5. **Observabilidad:** fallo → issue con owner; health con BD; alertas de disco.
6. **Higiene:** retención de audit/sync, `VACUUM` y límites de logs.

## Áreas sanas

`db:repair` simula por defecto, exige backup para ejecutar, aplica en transacción y su plan es determinista; `reports:backfill` es idempotente y valida el bloque `### Reportero`; `archive-local` verifica propietarios y protege el checkout principal; `setup-local` crea secretos 0600; los tests cubren plan, ejecución, SQL e idempotencia. `bitvavo-contract` guarda con 0600/0700 sin volcar cuerpos; `test-all` conserva logs por fase; `local-compose`, `dev-worktree` y `e2e-server` aíslan puertos y datos, y `benchmark` no escribe. El `cutover-runbook` archivado está bien marcado como histórico.
