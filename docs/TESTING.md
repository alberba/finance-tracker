# Probar la app

Índice de lo que hace falta para probar y enseñar un cambio. Las reglas de los tests están en
[TESTING_STANDARDS](../TESTING_STANDARDS.md); los comandos y fallos de E2E, en
[playwright](playwright.md); el servidor y las cuentas locales, en
[desarrollo local](operations/dev-local.md).

## Ver una pantalla en local

`bun run shot <ruta…>` captura páginas de este worktree con los datos inventados de la demo, sin
pasar por el acceso ni elegir puerto (`--help` lista las opciones). Si no hay servidor, sirve la
compilación del código actual, la misma que usan los E2E, y la para al acabar: la primera captura tras
un cambio compila y las siguientes la reutilizan. Pide todas las rutas en una sola llamada.

- **Una hoja o un diálogo:** `--click "<nombre>"`, repetible. Si el nombre no está, el error lista los
  controles que hay a la vista.
- **Una interacción:** `--step`, repetible y en orden, y `--video captures/x.webm`, que exige una ruta
  y un `--width`. Las coordenadas de `drag` son píxeles CSS de la ventana. El vídeo lleva el puntero
  visible y empieza y acaba con una pausa.
- **Un prototipo:** `bun run shot .scratch/propuesta.html`. El de una página que ya existe se hace como
  variante sobre la página real, con los datos de la demo, y se captura a 1512: dibujado aparte no se
  parece a lo que luego se implementa.

Con `--account` salen datos de verdad: no lo uses para lo que se vaya a publicar.

### Evidencia de una PR

El después sale de este worktree y el antes, de uno temporal de la rama base, con las mismas rutas,
anchos y pasos. Los dos dejan los ficheros en `captures/` de este repositorio, que git ignora:

```sh
bun run shot /inversion --width 1920,390 --out captures/despues

git worktree add --detach ../finance-antes origin/main
(cd ../finance-antes && bun run setup:worktree &&
  bun run shot /inversion --width 1920,390 --out "$OLDPWD/captures/antes")
git worktree remove ../finance-antes
```

El alto por defecto es 1080 a 1920 y 844 a 390. Un cambio de interacción va con un vídeo por estado:

```sh
bun run shot /configuracion --width 1920 \
  --step "click:Conexiones" --step "click:Bitvavo" --step "drag:1210,150>260,300" \
  --video captures/bitvavo-despues.webm
```
