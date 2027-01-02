# Contexto de «Tus reportes»

## Qué guarda cada lado

«Tus reportes» (`/reportes`) convierte el acuse momentáneo del alta en una página de seguimiento.
GitHub es la fuente del estado y de las respuestas de mantenedores. La app conserva el contenido
privado, la propiedad del reporte y la última lectura. Las reglas de estado, duplicadas, novedades
y autoría de comentarios están documentadas en `src/domain/reports/`.

## Privacidad del alta

- El formulario avisa de que el texto y las capturas se publican en GitHub. El
  servidor solo los envía cuando el cliente indica que mostró ese aviso; los clientes antiguos
  envían solo un resumen técnico y una referencia opaca.
- Si una subida de captura falla, la issue lo indica y se crea igual. Las capturas también quedan
  copiadas en la app.
- Al señalar un bloque solo se publica su nombre fijo, de la lista de
  `src/domain/reports/report-blocks.ts`. El servidor descarta cualquier otro valor, porque el texto
  de la pantalla puede llevar importes o cuentas.
- El formulario se abre con una captura de lo señalado, que se puede quitar. Se dibuja en el
  navegador a partir de la página, se enseña antes de enviar y tapa las cifras salvo que se
  desmarque. Los nombres de cuentas y comercios no se tapan solos: se tapan a mano, y lo tapado
  se borra de la imagen antes de enviarla.
- El diagnóstico nunca sale de la app, y la casilla de adjuntarlo viene desmarcada.
- Ante un corte o un 5xx de GitHub, o si el proxy corta antes de que responda la app, el alta no se
  repite y el formulario avisa de que el reporte pudo crearse. Solo se reintenta un 429.
- Si GitHub creó la issue pero falló el guardado privado, el alta devuelve `tracked: false` y el
  formulario puede guardar el borrador durante las 24 horas siguientes.
- La persona puede retirar el diagnóstico desde el detalle. El plazo de 30 días empieza al enviar
  el reporte; vencido, la consulta deja de devolverlo.
- Las aclaraciones nuevas y sus adjuntos se guardan en la app, no en GitHub. El cuerpo de la issue
  nunca se edita desde la app.
- Cada aclaración lleva un identificador del navegador, que se mantiene al reintentar el mismo
  borrador: si se perdió la respuesta, el servidor devuelve la ya guardada.
- Si la issue desaparece de GitHub, el reporte sigue mostrando el título y las aclaraciones
  guardados en la app, de solo lectura.

## Consulta de soporte

- En `/soporte/reportes`, introduce el número de la issue de GitHub. La consulta es de solo
  lectura y requiere rol de administrador y un permiso para ese caso.
- Otra persona administradora habilita el permiso con `POST /api/support/reports/:n/grant`.
  Envía JSON con `supportUserId` (identificador interno de la persona de soporte) y
  `enabled: true`. Usa `enabled: false` para revocarlo. Cada concesión, revocación, lectura
  y retirada queda en `report_support_audit`.
- La misma consulta está disponible en `GET /api/support/reports/:n`. Los adjuntos se entregan
  desde la app con los permisos del caso. Un número o una referencia de GitHub nunca concede
  acceso por sí solo.
- Acceso muestra una referencia copiable si un fallo del servidor o del callback de proveedor
  generó un evento de Sentry.
  Si el navegador ya registró un fallo técnico en la pantalla, la captura puede incluir su ID.

## Operación

- Con un token de GitHub App hace falta `GITHUB_BOT_LOGIN` (README, § «Variables y secrets
  requeridos»). Sin login resoluble, la lista y el detalle fallan cerrados con un error visible en
  vez de perder avisos.
- `bun run reports:backfill` asocia a su cuenta los reportes anteriores a la tabla privada; el
  uso está en la cabecera de `scripts/reports-backfill.ts`.
