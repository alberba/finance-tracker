# 08 — Auditoría de seguridad

Fecha: 2026-11-17. Rama: `epic/neon-de-garaje`. Revisión estática de código, configuración y CI; `pnpm audit --prod` (solo lectura). No se ha explotado nada ni modificado código.

## Veredicto

No hay un crítico explotable hoy. El núcleo de autenticación y el aislamiento multi-usuario están por encima de lo habitual en una app personal: admisión en SQLite con trigger, sesiones sin caché de cookie, linking implícito desactivado, passkeys con `userVerification`, repositorios con `userId` explícito y guardas de pertenencia. El riesgo real está en grietas de defensa en profundidad y en dos ajustes que dependen del operador: el shim de test y la cabecera de IP del rate limiting. Además, la auditoría de producción no falla con moderados.

## Hallazgos priorizados

| # | Severidad | Hallazgo | ¿Explotable hoy? | Esf. | Conf. |
|---|---|---|---|---|---|
| A1 | Alto (latente) | Shim `X-Test-User-Email` confía en el `Host` | No: flag no desplegado | S | Alta |
| A2 | Medio | `audit:prod` ignora 8 moderados; Astro 7.3.5 vulnerable | No demostrado | S | Alta |
| A3 | Medio | Tokens de sesión de todos los dispositivos en JS | Defensa: requiere XSS/extensión | M | Media |
| A4 | Medio | Rate limit por IP falsificable fuera de Cloudflare | Condicional al `.env` de producción | S | Media |
| A5 | Medio | Sentry puede llevarse `invitation`/tokens en la URL | Sí, si se captura la URL | S | Media |
| A6 | Medio | Sin CSP, anti-framing ni HSTS globales | Defensa | M | Alta |
| A7 | Medio | Endpoints caros sin rate limit; cachés y cuerpos sin cota | Sí, autenticado | S/M | Alta |
| A8 | Bajo | `sync_commands.id` es PK global, no por usuario | Sí, con un id ajeno | S | Alta |
| A9 | Bajo | Enumeración de correo en el registro | Sí, con registro público | S | Alta |
| A10 | Bajo | `.dev.vars` con claves y permisos 0644 | Local | S | Alta |
| A11 | Bajo | Datos financieros en claro; solo credenciales cifradas | Defensa | M | Alta |

### A1 — El shim de test puede crear identidades si se despliega el flag

`src/middleware.ts:66-96` activa el atajo con `TEST_AUTH_ENABLED === 'true'` y `isLocalTestRequest`; esta comprueba `new URL(request.url).hostname` (`src/lib/server/request-security.ts:47-49`), que en Node se deriva del `Host`. No exige que `BETTER_AUTH_URL` sea loopback, a diferencia de `localAuthenticationTest` (`src/lib/server/auth/better-auth.ts:25-30`); el comentario de `src/lib/server/cloudflare-env.ts:31-35` afirma que un flag desplegado no permite suplantación, y eso no es cierto en self-hosted si el proxy deja pasar `Host: localhost`.

Impacto: con el flag activo se crea una identidad financiera nueva sin invitación ni admisión, saltándose el registro. No secuestra una cuenta Better Auth existente (proveedor `e2e-test-header`; el email duplicado choca con `users.email`), pero rompe la puerta de entrada. Hoy no es explotable: `TEST_AUTH_ENABLED` no está en `wrangler.toml` ni en `.env.selfhost`. Recomendación: exigir también `BETTER_AUTH_URL` loopback (reutilizar `localAuthenticationTest`), comprobar `NODE_ENV !== 'production'` y abortar el arranque si el flag aparece en producción.

### A2 — La auditoría de producción no falla con moderados

`package.json:16` ejecuta `pnpm audit --prod --audit-level high`; `.github/workflows/audit.yml:29` usa ese script. La ejecución real devuelve **11 advisories: 3 low y 8 moderate, 0 high/critical**, y aun así sale con código 0. Entre ellos: `astro@7.3.5` (XSS por inyección de atributos en nombres de tag dinámicos, corregido en 7.4.5; lectura de ficheros del endpoint de imagen, advisory de Astro corregido en 7.4.7 y el de `@astrojs/node` sin versión parcheada), `fast-uri@3.1.8` (corregido en 3.1.9), `glob`, `minimatch` y `vitest@4.1.11` (corregido en 4.1.12). No se usa `/_image` ni tags dinámicos, así que el XSS no está demostrado; el riesgo es de cadena de suministro. Recomendación: Astro ≥7.4.7, `fast-uri` 3.1.9, revisar `glob`/`minimatch` y bajar el umbral a `moderate` o separar un job informativo del bloqueante. En CI, las acciones van por tag (`deploy.yml:34-42`); fijarlas a SHA completo.

### A3 — Los tokens de sesión viajan al JavaScript

`src/composables/useSessionSettings.ts:5-19` tipa cada sesión con `token`, llama a `authentication.listSessions()` y lo conserva en estado reactivo para revocar con `revokeSession({ token })`. Better Auth devuelve el token de cada dispositivo. La cookie es HttpOnly, pero este endpoint entrega bearer tokens a JS: un XSS o una extensión roban **todas** las sesiones y pueden usarlas fuera del navegador. No hay XSS conocido (ver áreas sanas), así que es defensa en profundidad. Recomendación: endpoint propio que revoque por `session.id` tras comprobar propiedad, o limitar la lista a la sesión actual; no serializar tokens.

### A4 — Rate limiting dependiente de una cabecera falsificable

`src/lib/server/auth/better-auth.ts:38-40` usa `CLIENT_IP_HEADER` y, si falta, `cf-connecting-ip`. `docs/operations/authentication.md:40-43` advierte que fuera de Cloudflare esa cabecera es falsificable; sin la variable, un cliente rota el valor y esquiva los límites de 10/min de sign-in y 5/min de email-OTP (`better-auth.ts:154-163`). La configuración local revisada (`.env.selfhost`) no define `CLIENT_IP_HEADER`; en producción hay que verificar que NPM la sobrescribe con `x-real-ip`. Impacto: fuerza bruta distribuida, spam y abuso de OTP; las contraseñas de 12 caracteres y los 5 intentos por OTP reducen el riesgo, no lo eliminan. Recomendación: fallar cerrado si no hay cabecera de confianza fuera de Cloudflare (IP del socket o rechazo) y añadir un límite por cuenta.

### A5 — Sentry y los parámetros de URL

`sentry.client.config.js:15` y `src/lib/server/sentry-options.ts:7,22` configuran `urlQueryParams.deny` con nombres de **cabeceras** (`forwarded`, `-ip`, `remote-`, `via`, `-user`), no parámetros. El token de invitación viaja en `/login?invitation=...` (`src/pages/login.astro:11`, `src/pages/api/admin/registration.ts:51`). `userInfo`, cookies y cuerpos están desactivados, pero la URL y el query pueden acabar en un error o en una transacción de browser tracing: fuga de un bearer a un tercero. Confianza media porque depende del evento. Recomendación: denegar todos los query params o, como mínimo, `invitation`, `token`, `code`, `otp`, y normalizar la URL antes de enviarla.

### A6 — Faltan cabeceras de seguridad globales

El middleware solo añade `Cache-Control: no-store` (`src/middleware.ts:130-134`); el helper de API añade `X-Content-Type-Options` (`src/lib/server/api-auth.ts:6-14`), y `login.astro:42` añade `Referrer-Policy`. No hay CSP, `X-Frame-Options`/`frame-ancestors`, HSTS, `Permissions-Policy` ni `Referrer-Policy` global en `astro.config.ts:34-75`. No se encontró un sink XSS propio, pero la ausencia de CSP aumenta el impacto de cualquier XSS futuro —incluido el advisory de Astro— y permite clickjacking. Recomendación: CSP con nonce/hash para los dos scripts inline de `FinanceTrackerShell.astro`, `frame-ancestors 'none'`, HSTS en NPM, `Referrer-Policy: no-referrer` global y `Permissions-Policy` mínima.

### A7 — Endpoints caros sin límites y entradas sin cota

`src/pages/api/market/quotes.ts:17-50` acepta hasta 50 instrumentos sin zod ni límite por usuario; `market/search.ts` hace lo mismo. `src/lib/server/market-data.ts:24` y `src/lib/server/market-search.ts:27` usan `Map` en memoria que no se poda. `src/pages/api/data/import.ts:82-95` acepta el cuerpo como `Row` sin validar formato ni tamaño, y `asRows` (`import.ts:596-600`) solo comprueba que sea un array de objetos. `stockevents` acepta 100 símbolos por petición (`check-symbols.ts:28-40`) y `sync` no pone máximo a `commandId` ni a los ids. Impacto: agotar la cuota de Yahoo/Twelve Data/Stock Events, consumir memoria en el Node de larga vida o meter payloads enormes; requiere sesión, pero el registro público lo amplía. Recomendación: rate limit por usuario en market/stockevents/reports, LRU con tope, límite de cuerpo (por ejemplo 5 MB) y zod en import con versión de formato.

### A8 — Colisión global de `commandId` entre usuarios

`src/db/schema/sync.ts:32-36` declara `sync_commands.id` como PK global, pero las lecturas se filtran por `userId` (`src/db/repositories/sync.ts:79-88`). Si A envía un `commandId` que ya existe para B, el `INSERT` falla por unique, `getCommand(A, id)` no encuentra nada y `apply-command.ts:904-907` relanza el error: 500. No hay fuga (el resultado de B no se devuelve), pero se bloquea un id ajeno y el 200/500 sirve de oráculo. Recomendación: PK compuesta `(user_id, id)` o prefijar los ids con el usuario.

### A9 — Enumeración de correo en el registro

`src/db/repositories/authentication.ts:131-140` lanza “Hay datos existentes para este correo…” y `better-auth.ts:225-231` propaga el mensaje. Con registro público o invitación permite comprobar si un correo tiene cuenta. Impacto bajo; recomendación: mensaje genérico y motivo solo en servidor.

### A10 — Secretos locales y permisos

No hay secretos hardcodeados: `git grep` de tokens (`ghp_`, `sk-`, claves privadas, etc.) no encuentra nada, y `wrangler.toml:17-30` solo contiene valores públicos. `.dev.vars` está en `.gitignore:13` y `.env.selfhost` también; verificado localmente, `.env.selfhost` es 0600, correcto, pero `.dev.vars` es 0644 y contiene claves de mercado. Impacto: otro usuario local puede leerlas; no afecta a producción si son de desarrollo. Recomendación: `chmod 600 .dev.vars`, claves de desarrollo separadas y no reutilizar las de Twelve Data/CoinGecko.

### A11 — Cifrado, export/import y retención

Solo `integration_credentials` está cifrado, con AES-256-GCM, IV aleatorio y versión de clave (`src/lib/server/crypto/data-encryption.ts:92-163`); el resto vive en SQLite en claro (`src/lib/server/local/runtime.ts:5`), incluidos payloads de `sync_changes`, cuerpos de reportes y tokens de sesión (`migrations-v2/0008_authentication.sql:15`). `/api/data/export` entrega todo el dataset en JSON sin contraseña (`src/pages/api/data/export.ts:28-36`); el import no valida formato. La rotación solo conserva la clave anterior y no hay script de re-cifrado; tampoco hay binding a usuario/proveedor (AAD). Las copias diarias son 14, en el mismo servidor (`docs/operations/self-hosting.md:157-160`). Impacto: robo de disco/backup entrega finanzas y sesiones; las credenciales quedan protegidas solo si la clave no está en el mismo backup. Aceptable para una app personal, pero debe ser explícito. Recomendación: cifrado de disco/backups fuera del host, runbook de rotación/re-cifrado, purga de `sync_commands`/`sync_changes`/`audit_events` y validación de formato en import.

## Áreas sanas (verificadas)

- **Auth**: sesión 30 días, `updateAge` 1 h y sin cookie cache (`better-auth.ts:110`), linking implícito desactivado (`:111-118`), passkeys con `userVerification` y admisión (`:191-216`), OTP hasheado de 6 cifras con 5 intentos (`:176-190`), contraseña mínima 12 y reset que revoca sesiones (`:119-125`). El rol admin se exige en `registration.ts:19-23`.
- **Multi-usuario**: todos los repositorios reciben `userId` y filtran por él; `assertOwnedReferences` (`src/db/repositories/shared.ts:221-291`) impide adjuntar cuentas/categorías/reglas ajenas; los reportes comprueban `(userId, issueNumber)` antes de tocar GitHub. No encontré un IDOR explotable.
- **SQLi**: Drizzle parametriza; el único `sql.raw` es `begin` fijo (`shared.ts:152`) y los fragmentos `sql` usan parámetros. No hay interpolación de entrada en SQL.
- **XSS**: no hay `v-html`, `set:html` ni `innerHTML`; el Markdown de reportes se renderiza por AST, con enlaces solo `http(s)` e imágenes solo de GitHub (`src/domain/reports/report-markdown.ts:14-19,47-55`). Vue escapa el texto.
- **CSRF**: `rejectUnsafeApiMutation` exige `Origin`/`trustedOrigin`, rechaza `Sec-Fetch-Site: cross-site` y exige `application/json` en POST/PUT/PATCH (`src/lib/server/request-security.ts:24-44`). Las cookies son SameSite=Lax; no hay mutaciones por GET.
- **SSRF/open redirect/path traversal**: todos los `fetch` salen a hosts fijos (GitHub, Bitvavo, Stock Events, Yahoo/Twelve Data/CoinGecko, Resend); no hay URL de usuario como destino, redirecciones abiertas ni rutas de fichero desde entrada. Import/export trabajan en memoria; los adjuntos validan tipo real, tamaño (2 MB), cantidad (3) y base64 (`src/lib/server/issue-report-schema.ts:22-70`).
- **Secretos/CI**: no hay tokens hardcodeados; `.env.selfhost` 0600; `wrangler.toml` solo valores públicos; el workflow de enriquecimiento separa el token de GitHub del modelo; el deploy usa `known_hosts` y clave por secretos.

## Modelo de amenaza realista

El adversario probable es escaneo oportunista, un dispositivo perdido, una extensión maliciosa o una dependencia comprometida; no un atacante dirigido con acceso al host. Tailscale/NPM reduce la exposición, pero no protege de un flag mal desplegado ni de un rate limit mal configurado. Priorizaría A1 y A2; A4/A5 exigen verificar el `.env` real de producción; A6/A7 son el siguiente lote barato. El resto son deudas de bajo impacto que no deberían bloquear el desarrollo.
