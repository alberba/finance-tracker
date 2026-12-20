## Problema

Editar un movimiento de inversión que ya se envió a Stock Events lo vuelve a crear. `saveEditedMovement` llama otra vez a `syncMovement`, que siempre hace `POST` de creación; no se guarda el id remoto ni se actualiza/borra. Pasar una compra de 10 a 12 títulos deja 22 en Stock Events.

## Resultado

- Editar un movimiento no duplica su operación remota.
- Si la API de Stock Events permite actualizar/borrar, se guarda el id remoto y se usa en la edición/borrado.
- Si no lo permite, la edición no se reenvía: se avisa de que el cambio no se propaga y se ofrece desvincular o volver a enviar solo con confirmación explícita.
- Un fallo de red no deja un estado a medias sin explicación.

**Sin cambios:** el alta inicial y la sincronización de movimientos nuevos siguen funcionando.

## Decisiones pendientes

- ¿Stock Events expone actualización/borrado? Hay que verificarlo antes de elegir entre «actualizar remoto» y «no reenviar + aviso».
- Si no hay update, ¿el aviso bloquea la edición o solo informa? Propuesta: informar y no reenviar.

## Para implementar

**Objetivo:** `saveEditedMovement`/`syncMovement` en `stores/investment.ts` y `stores/stockevents.ts`; persistir el id remoto en la operación o en una tabla de vínculos.

**Terminado cuando:**
- [ ] Un test de edición 10 → 12 títulos deja 12 en Stock Events, no 22.
- [ ] Un borrado no deja la operación remota huérfana o avisa de que no se propaga.
- [ ] Un fallo de red se muestra y se puede reintentar sin duplicar.
- [ ] La UI distingue «sincronizado», «pendiente» y «no propagado».

**Evidencia:** auditoría del 2026-11-17; `saveEditedMovement` vuelve a llamar a `syncMovement`, que hace `POST` de creación. Verificado por lectura.

**Dónde mirar:** `saveEditedMovement`, `syncMovement`, `Transaction.remoteOperation`, `stockevents` repository, `NeonSettings`/`StockEventsPanel`.

**Fuera de alcance:** importar historial de Stock Events, Bitvavo, splits.
