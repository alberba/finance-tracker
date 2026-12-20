# Capa servidor, API y base de datos

Fecha: 2026-11-17. Alcance: `src/pages/api/**`, `src/middleware.ts`, `src/lib/server/**`, `src/db/**`, `migrations-v2/` y los tests `d1-v2`. Solo lectura. Hay 25 ficheros de ruta (32 handlers) y 20 migraciones `.sql`, no 22.

## Inventario y patrón general

Todas las rutas privadas siguen el mismo borde: middleware → `requirePrincipal` → `withApiErrorHandling`. Las excepciones son `api/auth/[...all].ts` y `api/recover-access.ts`, que hablan directamente con Better Auth. `POST /api/sync` valida con Effect Schema (máx. 5 comandos); el resto, con zod o a mano. El patrón es coherente y el CSRF de `request-security.ts:24-45` está bien resuelto, con tests en `tests/unit/auth-middleware.test.ts`.

## Hallazgos

### Alto

**1. Reset y restore fallan si Bitvavo está configurado (y el borrado de cuenta deja un comando en bucle).**
[src/lib/server/wipe-user-data.ts:65](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/wipe-user-data.ts:65) borra las cuentas sin tocar `bitvavo_connections`, cuyo `account_id` referencia `accounts(id)` sin `ON DELETE` ([migrations-v2/0007_bitvavo.sql:4](/Users/albertsalom/Proyectos/finance-tracker/migrations-v2/0007_bitvavo.sql:4)). Con `foreign_keys=ON` ([local/runtime.ts:6](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/local/runtime.ts:6)) `POST /api/state/reset` y `import?mode=replace` acaban en 500. El mismo FK falta en la lista de `isReferenced` ([accounts.ts:179-200](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/accounts.ts:179)), así que borrar esa cuenta desde sync lanza un error de constraint que no es `RejectedCommandError` y deja el comando `processing` para siempre ([apply-command.ts:917-970](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:917)). Esfuerzo S. Confianza alta.

**2. En D1 no hay transacción y la reserva del comando queda fuera de ella.**
`runInTransaction` se limita a ejecutar el callback cuando el cliente es D1 ([shared.ts:135-149](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/shared.ts:135)); el propio comentario de `import.ts:103` y `state/reset.ts:33` afirma lo contrario. En Workers, `?mode=replace` puede borrar y fallar a medias sin rollback. Además `reserveCommand` inserta y comitea antes de abrir la transacción ([apply-command.ts:867-913](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:867)): una caída entre reserva y mutación deja `processing` 30 s y, si la mutación llegó a comitear, el reintento la reaplica (noop si el create lleva id de cliente; conflicto si es un update). Solo afecta a D1/workerd (dev, preview, CI), no a la producción Node. Esfuerzo M. Confianza alta.

**3. La importación JSON no valida nada y no tiene límites.**
[src/pages/api/data/import.ts:66-90](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/data/import.ts:66) acepta cualquier objeto y cada campo se coerciona a mano (`String(row.name ?? '')`, `String(row.type ?? '')`, `String(row.date ?? '')`, [import.ts:151-170](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/data/import.ts:151)). Un backup corrupto crea movimientos con tipo y fecha vacíos y moneda arbitraria en vez de rechazar la fila; no hay tope de filas ni de tamaño, y cada fila es una consulta secuencial. En `userInstruments`, un `quoteConfig` sin `alias` lanza un `Error` genérico que tumba todo el import ([import.ts:464-491](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/data/import.ts:464), [market.ts:286-293](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/market.ts:286)). Esfuerzo M. Confianza alta.

**4. Migraciones: numeración duplicada, sin journal y snapshot congelado.**
Hay dos `0002_*` y tres `0003_*` en `migrations-v2/`; el orden depende del `sort()` alfabético de cada runner ([tests/integration/d1-v2/setup.ts:31-37](/Users/albertsalom/Proyectos/finance-tracker/tests/integration/d1-v2/setup.ts:31)). `meta/` solo contiene `0000_snapshot.json` (agosto) y no hay `_journal.json`, mientras `drizzle.config.ts:10-16` apunta a `generate`. Un `drizzle-kit generate` reconstruiría el esquema desde un snapshot obsoleto y regeneraría columnas ya migradas. Además `users.is_legacy_owner` existe en DDL ([0001_init_v2.sql:31](/Users/albertsalom/Proyectos/finance-tracker/migrations-v2/0001_init_v2.sql:31)) y en el trigger de admisión, pero no en el schema Drizzle ([schema/users.ts:14-20](/Users/albertsalom/Proyectos/finance-tracker/src/db/schema/users.ts:14)). No hay test de drift esquema↔migraciones. Esfuerzo M. Confianza alta.

**5. `GET /api/changes` no ordena ni pagina, y la retención es infinita.**
[src/db/repositories/sync.ts:173-182](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/sync.ts:173) no lleva `ORDER BY` ni `LIMIT`; `parseSince` admite decimales (`Number("1.5")`, [changes.ts:15-21](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/changes.ts:15)). Un cursor antiguo devuelve todo el historial en memoria. En D1, sin transacción, dos batches concurrentes pueden insertar revisiones fuera de orden y un cliente que avance a la revisión 6 pierde la 5. `sync_changes`, `sync_commands` y `audit_events` no se purgan nunca ([apply-command.ts:482-505](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:482)); los dos primeros guardan el payload/entidad completo. Esfuerzo S/M. Confianza alta.

**6. El middleware convierte cualquier fallo de base de datos en 401 y no lo reporta.**
[src/middleware.ts:98-137](/Users/albertsalom/Proyectos/finance-tracker/src/middleware.ts:98): el `catch` final responde `401 "No se pudo comprobar la sesión"` ante un `getDb` o un `getSession` roto, sin Sentry. Una caída de SQLite parece una sesión caducada: el cliente se desloguea y la cola se detiene sin dejar rastro. Esfuerzo S. Confianza alta.

### Medio

**7. Rate limiting casi inexistente fuera de reportes.**
Solo hay limitadores para reportes ([rate-limit.ts:65-77](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/rate-limit.ts:65)); `sync`, `import`, `market/quotes`, `market/search`, `stockevents/*` y `bitvavo/*` no tienen tope. `/api/market/quotes` lanza hasta 50 consultas externas por petición sin límite ([quotes.ts:29-40](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/market/quotes.ts:29)). El limitador es en memoria y por proceso: en Workers cada isolate lleva su cuenta. Esfuerzo M. Confianza alta.

**8. Errores silenciados y códigos de estado engañosos.**
`market/quotes` y `market/search` capturan todo (incluido un fallo de DB) y devuelven 502 sin reportar ([quotes.ts:42-45](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/market/quotes.ts:42), [search.ts:27-30](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/market/search.ts:27)). `authentication-proof` convierte un 429/503 de Better Auth en 400 ([authentication-proof.ts:73-77](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/authentication-proof.ts:73)). `PUT /api/integrations/stockevents` hace `request.json()` sin `catch` → un cuerpo malformado da 500 en vez de 400 ([stockevents.ts:34](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/integrations/stockevents.ts:34)). Esfuerzo S. Confianza alta.

**9. El bootstrap con `?year` carga igualmente todo el historial.**
[bootstrap-payload.ts:70-79](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/bootstrap-payload.ts:70) pide `transactions.listByUser` completa (17 consultas en paralelo, [47-68](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/bootstrap-payload.ts:47)) y filtra en JS. El `year` solo reduce la respuesta, no la lectura. El export repite el patrón N+1 por snapshot y aportación ([export.ts:91-104](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/data/export.ts:91)) pese a que ya existen `listBalancesBySnapshots` y `listAllocationsByContributions`. Esfuerzo S. Confianza alta.

**10. `findByLegacyId` carga la tabla entera por comando.**
[apply-command.ts:94-145](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:94) recorre `listByUser` de la entidad para buscar un `legacyId`; `stockeventsCashEntry` hace lo mismo con todas las entradas ([apply-command.ts:504-513](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:504)). Un alta con `legacyId` cuesta O(n) y el coste crece con el histórico. Esfuerzo S. Confianza alta.

**11. Un `result` corrupto en `sync_commands` bloquea el comando para siempre.**
[json.parse en apply-command.ts:858](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:858): si el JSON guardado está truncado, el defecto escapa a `withApiErrorHandling` como 500 en cada reintento del mismo `commandId`; no hay dead-letter ni purga. No hay test de datos corruptos. Esfuerzo S. Confianza alta.

**12. Borrados guiados por listas manuales de FKs.**
`isReferenced` ([accounts.ts:179-200](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/accounts.ts:179)) enumera a mano las tablas que bloquean un borrado. Ya se ha quedado corta con `bitvavo_connections` (hallazgo 1); cualquier tabla futura repetirá el fallo. No hay `ON DELETE` en ningún FK. Esfuerzo M. Confianza alta.

**13. `stockevents_cash_sync_entries`: el índice único no cubre `account_id NULL`.**
El índice es `(user_id, contribution_date, account_id, watchlist_id)` ([integrations.ts:106](/Users/albertsalom/Proyectos/finance-tracker/src/db/schema/integrations.ts:106)); SQLite considera distintos los NULL, así que el `upsert` de lectura-y-escritura ([stockevents-cash-mappings.ts:164-200](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/stockevents-cash-mappings.ts:164)) puede duplicar filas sin cuenta, sobre todo en D1. Esfuerzo S. Confianza media.

**14. `sync_commands.id` es PK global, no por usuario.**
[schema/sync.ts:33](/Users/albertsalom/Proyectos/finance-tracker/src/db/schema/sync.ts:33). Dos usuarios con el mismo `commandId` colisionan y el segundo recibe un 500 genérico ([apply-command.ts:885-909](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/sync/apply-command.ts:885)). Poco probable con UUIDs, pero no accionable. Esfuerzo S. Confianza alta.

**15. Migraciones no idempotentes y rebuilds con `SELECT *`.**
`0003_months_canonical.sql:1` suma 1 a todos los meses sin guarda: una reaplicación vuelve a desplazar todo. `0004_close_schema.sql:45-120` reconstruye tablas con `INSERT INTO __new_ SELECT *`, dependiente del orden exacto de columnas. Esfuerzo S/M. Confianza alta.

**16. Effect no es de punta a punta.**
`auth/better-auth.ts` es todo promesas y Drizzle directo ([219-283](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/auth/better-auth.ts:219)), saltándose la regla de que solo los repositorios tocan Drizzle. Además `github-issues.ts:222-229` y `issue-reports/github.ts:129-160` implementan por separado el mismo bucle de reintento con `Effect.sleep` sobre `fetch`. ADR-0006 pide un solo estilo. Esfuerzo L. Confianza alta.

**17. Duplicación de caché y deduplicación en mercado.**
`market-data.ts:21-23,63-100` y `market-search.ts:25-60` repiten mapa de caché, `Deferred` en vuelo y timeout. Ambos mapas crecen sin poda en un proceso Node de larga vida. Esfuerzo M. Confianza alta.

**18. El reset no borra el historial de sync ni la auditoría.**
`wipeUserData` no toca `sync_changes`, `sync_commands` ni `audit_events` ([wipe-user-data.ts:26-123](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/wipe-user-data.ts:26)); ahí quedan copias completas de los movimientos “borrados” (payload en `recordChange`, comando entero en `sync_commands.payload`). Para un “empezar de cero” financiero es una retención inesperada. Esfuerzo M. Confianza alta.

**19. Cobertura y fidelidad de los tests de integración.**
`vitest.config.ts:13-32` excluye `src/db/**` y `src/pages/**` de la cobertura: el 29 % no dice nada del servidor. `createTestDb` usa better-sqlite3 ([setup.ts:96-110](/Users/albertsalom/Proyectos/finance-tracker/tests/integration/d1-v2/setup.ts:96)): los tests *sí* tienen transacción donde D1 no la tiene y no cubren límites, errores `D1_ERROR` ni atomicidad. Los E2E se reparten entre Node ([playwright.config.ts:8](/Users/albertsalom/Proyectos/finance-tracker/playwright.config.ts:8)) y Worker (sync-v2/bitvavo). Faltan tests de `admin/registration`, `authentication-proof`, `recover-access`, rate limits de ruta, import malformado, `result` corrupto y concurrencia real sobre D1. Esfuerzo M. Confianza alta.

**20. Rate limit de auth apoyado en una cabecera forjable por defecto.**
Better Auth usa `cf-connecting-ip` si `CLIENT_IP_HEADER` no está definida ([better-auth.ts:38-40](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/auth/better-auth.ts:38)). En self-hosted, si se olvida configurarla, el cliente rota esa cabecera y esquiva los límites de OTP/sign-in. Esfuerzo S. Confianza alta.

### Bajo

- El shim de test decide “loopback” por el hostname de la URL ([request-security.ts:47-50](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/request-security.ts:47)), que en Node sale del `Host`; con `TEST_AUTH_ENABLED=true` y un proxy que reenvíe `Host: localhost`, la impersonación sería posible.
- `/api/state/initialize` acepta cualquier `currency` de 1+ caracteres ([initialize.ts:24-27](/Users/albertsalom/Proyectos/finance-tracker/src/pages/api/state/initialize.ts:24)); el resto exige `^[A-Z]{3}$`.

## Lo que está sano

Auth y CSRF: sesión verificada contra DB en cada petición, sin caché de cookie ([middleware.ts:101-112](/Users/albertsalom/Proyectos/finance-tracker/src/middleware.ts:101)), aislamiento por `userId` en todos los repositorios, `assertOwnedReferences` en las escrituras, invitaciones consumidas atómicamente por el trigger `auth_admit` ([0008_authentication.sql:98-110](/Users/albertsalom/Proyectos/finance-tracker/migrations-v2/0008_authentication.sql:98)) e `inArray` troceado ([shared.ts:50-70](/Users/albertsalom/Proyectos/finance-tracker/src/db/repositories/shared.ts:50)). Las claves de cifrado son versionadas y rotables ([data-encryption.ts:92-107](/Users/albertsalom/Proyectos/finance-tracker/src/lib/server/crypto/data-encryption.ts:92)).

## Prioridad sugerida

| # | Acción | Esfuerzo |
|---|---|---|
| 1 | Desconectar Bitvavo (o `ON DELETE SET NULL`/cascade) en reset/replace y añadirlo a `isReferenced`; finalizar comandos ante errores no recuperables | S |
| 2 | Validar el import con zod/Effect Schema, topes de filas y rechazo de filas inválidas en vez de `String(...)` | M |
| 3 | `ORDER BY revision` + `LIMIT` en `/api/changes`; purga o ventana de retención para `sync_*`/`audit_events` | S |
| 4 | Reportar el fallo del middleware y devolver 503 (no 401) cuando la comprobación de sesión falla por infraestructura | S |
| 5 | Regenerar `meta/` y `_journal.json` o retirar `drizzle-kit generate`; renumerar migraciones y añadir test de drift | M |
| 6 | Semántica D1: transacción por `batch` o documentar y probar la ausencia de atomicidad | M |
| 7 | Rate limit compartido para sync/import/mercado | M |
