# Autenticación integrada (#275)

Better Auth con correo (OTP y contraseña), Google, GitHub y passkeys; Resend envía el
correo. La configuración está en `src/lib/server/auth/better-auth.ts`. Este documento
recoge las decisiones de seguridad y los pasos del operador.

## Contratos

- `AuthPrincipal` es la identidad financiera única. Better Auth mantiene el mismo
  `id` de `users` para identidades migradas. El cuerpo de una petición nunca decide
  el usuario. `X-Finance-User-Id` permite rechazar una cola de otra identidad; no
  autoriza ni selecciona datos. Es obligatorio para `/api/sync` con Better Auth.
- Un usuario de autenticación pendiente no tiene espacio financiero. Un trigger
  confirma correo verificado, política y cupo, consume una plaza y crea `users`
  mediante una sola sentencia SQLite, dentro de la transacción que inicializa además
  su espacio financiero. Si algo falla, se revierte todo. El registro completado es
  idempotente por usuario.
- Enlaces de invitación aleatorios; la base guarda solo su SHA-256. Cupo y vigencia
  configurables. La cookie de invitación es HttpOnly/SameSite=Lax;
  con una invitación válida, `/login` la guarda y redirige sin el token en la dirección. El límite y la
  caducidad se comprueban al completar, también en OAuth. Una invitación nueva
  permite reintentar la admisión de un registro pendiente.
- Rol `auth_role=admin` persistido en la base. Un administrador puede autorizar otros
  usuarios ya admitidos desde ajustes. Ningún correo de configuración concede
  privilegios al iniciar sesión.
- Vinculación implícita desactivada. Google/GitHub con correo coincidente no
  acceden a una cuenta existente: primero entrar con correo, después vincular
  desde ajustes. La vinculación exige sesión y señal de correo verificado del
  proveedor. Las passkeys exigen sesión admitida y verificación WebAuthn del
  usuario comprobada en servidor, tanto al registrar como al autenticar.
- Sin caché de cookies de sesión: cada autorización lee la base y propaga la cookie
  de renovación, así que una revocación invalida el siguiente acceso.
- Al verificar un correo pendiente (enlace, código o recuperación), la contraseña y los
  proveedores anteriores solo se conservan en el navegador que creó la cuenta, que guarda una
  cookie cifrada de una hora ligada a ese usuario (`account-creator.ts`). En cualquier otro se
  quitan, se abre sesión y `/login` pide elegir una contraseña. Antes se comprueba la
  admisión: si la invitación ya no vale, la cuenta sigue pendiente y no cambia. El registro de
  un correo que ya existe responde igual que uno nuevo, cookie incluida.
- Secretos OTP hasheados. El rate limiting se guarda en la base, no en contadores en
  memoria. La IP sale de la cabecera que el proxy de confianza sobrescribe
  (`CLIENT_IP_HEADER`, ver [self-hosting](self-hosting.md#producción-en-oracle)).
- Correo transaccional esperado antes de responder. El plugin
  `await-transactional-delivery` evita que Better Auth oculte fallos de entrega
  como tareas de fondo. Fallar el envío no completa ni admite el registro.
- Recuperación usa un OTP `forget-password`, establece una contraseña y revoca
  sesiones antes de abrir la nueva. El código `sign-in` ordinario conserva las
  otras sesiones. Perder una passkey permite recuperar por correo verificado.
- Logout voluntario sincroniza primero. Si quedan comandos, la persona decide
  quedarse o descartarlos explícitamente. Primero se revoca la sesión remota,
  después se borra el almacenamiento. Expiración/revocación detiene la cola y
  conserva IndexedDB bajo el mismo usuario. No cachear login ni redirects en SW.

## Configuración del operador

1. Elegir el origen HTTPS canónico. Escribir `BETTER_AUTH_URL` y `RESEND_FROM`
   en el `.env` del servidor (`~/finance-prod/.env`, chmod 600; ver
   [self-hosting](self-hosting.md#producción-en-oracle)).
2. Crear una clave aleatoria de al menos 32 caracteres, por ejemplo
   `openssl rand -base64 32`. Guardar como `BETTER_AUTH_SECRET` en ese `.env`. Usar una distinta para
   local/staging/producción. Nunca usar un prefijo `PUBLIC_` para secretos.
3. En [Resend Domains](https://resend.com/domains), añadir un dominio o subdominio
   propio y copiar los registros DNS que muestra Resend. Esperar la verificación
   SPF/DKIM. Elegir un remitente de ese dominio en `RESEND_FROM`. Crear una API
   key de envío en [API Keys](https://resend.com/api-keys) y guardar como `RESEND_API_KEY` en el `.env`.
   Consultar [las cuotas y precios vigentes](https://resend.com/pricing) al
   configurar: el plan gratuito permite empezar sin cuota fija, pero el límite
   diario puede detener logins/recuperaciones. No se asume una cuota permanente.
4. En [Google Auth Platform](https://console.cloud.google.com/auth/overview),
   configurar audiencia, marca y un cliente OAuth de aplicación web. Autorizar
   el origen y `${BETTER_AUTH_URL}/api/auth/callback/google`. Configurar
   `GOOGLE_CLIENT_ID` y guardar `GOOGLE_CLIENT_SECRET` en el `.env`.
   Añadir los usuarios de prueba mientras la aplicación permanezca en testing.
5. En [GitHub OAuth Apps](https://github.com/settings/developers), registrar una
   OAuth App con homepage canónica y callback
   `${BETTER_AUTH_URL}/api/auth/callback/github`. Configurar `GITHUB_CLIENT_ID` y
   guardar `GITHUB_CLIENT_SECRET` en el `.env`. Las credenciales del
   login son distintas de `GITHUB_ISSUE_TOKEN`, usado para reportes.
6. En local, `bun run setup:worktree` crea `.dev.vars` y `bun run dev:worktree` ajusta
   `BETTER_AUTH_URL` al puerto. Añadir ahí las claves que hagan falta, con un secreto
   propio. Las passkeys necesitan un dominio válido; `localhost` sirve, `127.0.0.1` no
   sirve como RP ID. Los callbacks de local/staging necesitan su propio registro en
   los proveedores.

## Pruebas

`bun run test:e2e:auth` ejercita WebAuthn real con autenticador virtual, con correo y
OAuth simulados. Sus flags solo actúan si `BETTER_AUTH_URL` es loopback, pero nunca deben llegar
a producción: `TEST_AUTH_ENABLED`, `TEST_RESEND_URL` y `AUTH_E2E_NETWORK`.

## Prueba de NUEVA autenticación para #274

`POST /api/authentication-proof` requiere un principal admitido. Primero enviar
`{ "action": "send", "purpose": "local-pin-recovery" }`; después enviar
`{ "action": "verify", "purpose": "local-pin-recovery", "otp": "123456" }`.
Better Auth consume el código y crea una nueva sesión del mismo usuario. La
respuesta propaga su cookie y devuelve `proof`, válido cinco minutos, guardado
hasheado y ligado a usuario, sesión nueva y propósito. `consumeAuthenticationProof`
se usa únicamente desde el servidor, después de comprobar la sesión actual en
la base. Es de un solo uso: no es una edad de sesión, timestamp de token ni renovación.
La operación de PIN de #274 debe coordinar el consumo con su propio cambio para
que un fallo obligue a pedir una nueva prueba, sin permitir reutilizar una prueba
consumida. Esta issue no implementa el PIN ni el bloqueo local.

## Fuentes consultadas

- [Astro integration](https://better-auth.com/docs/integrations/astro),
  [Drizzle](https://better-auth.com/docs/adapters/drizzle).
- [Sesiones](https://better-auth.com/docs/concepts/session-management),
  [cuentas y vinculación](https://better-auth.com/docs/concepts/users-accounts),
  [rate limiting](https://better-auth.com/docs/concepts/rate-limit).
- [OTP](https://better-auth.com/docs/plugins/email-otp),
  [passkeys](https://better-auth.com/docs/plugins/passkey),
  [Google](https://better-auth.com/docs/authentication/google),
  [GitHub](https://better-auth.com/docs/authentication/github).
- [Resend](https://resend.com/docs/send-with-nodejs),
  [dominios](https://resend.com/docs/dashboard/domains/introduction),
  [precios](https://resend.com/pricing). Comprobados el 2026-10-06.
