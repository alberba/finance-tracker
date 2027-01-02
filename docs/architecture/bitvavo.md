# Bitvavo: adaptador de proveedor

Bitvavo es el primer **Adaptador de proveedor**. El flujo común de conexión, vista previa,
conciliación, vínculos de procedencia, reservas, cursores, auditoría y publicación en sync está en
[integraciones](integrations.md); esta página solo describe lo específico de Bitvavo.

## Recorrido en la interfaz

- **Configuración → Conexiones → Bitvavo**: se conecta una cuenta normal de Bitvavo con una API
  key y un secreto de **solo lectura** (sin negociación ni retiradas), una cuenta local propia en
  euros, la fecha inicial y la zona IANA. La clave se valida contra Bitvavo antes de guardarla.
  Tras la primera importación la cuenta vinculada no cambia y la clave es opcional al guardar
  ajustes.
- **Datos → Entrada y salida → Importar → Bitvavo**: prepara la vista previa de compras y ventas
  compatibles, muestra las propuestas automáticas de ocurrencias recurrentes, pide una resolución
  para cada posible duplicado y enumera las incompatibles con su motivo. Confirmar importa las
  compatibles.
- El estado de la conexión —último intento, última sincronización correcta, contadores creadas,
  actualizadas, sin cambios y omitidas—, «Sincronizar ahora», «Reintentar omitidas» y
  «Desconectar Bitvavo» usan el componente común de conexión. Con una clave rechazada la conexión
  queda en «Requiere atención»; guardar una clave nueva limpia el aviso sin tocar cursor ni
  Movimientos.
- Tras la primera importación los movimientos nuevos entran solos: el servidor sincroniza cada 15
  minutos ([sync automático](integrations.md#conexión-reserva-cursor-y-vista-previa)) y el panel lo dice,
  salvo con la clave rechazada, sin clave guardada o con la cuenta archivada, que no entran.
  «Sincronizar ahora» sirve para no esperar.
- Con «También las que entran solas desde Bitvavo», en Conexiones → Stock Events, el servidor además las
  [envía a Stock Events](integrations.md#envío-a-stock-events).
- Los Movimientos importados se consultan en Inversión → Movimientos y en Movimientos. Su detalle
  usa la procedencia genérica: insignia del proveedor, sección «Operación remota» y, si nace de
  una ocurrencia, comparación planificado/ejecutado e historial de la regla. No hay una vista ni
  un control propios de Bitvavo para vincular Instrumentos en el detalle.

## Credenciales y endpoint

Solo se consulta `GET /v2/account/history` en `api.bitvavo.com`, firmado con HMAC-SHA256 sobre
`timestamp + GET + ruta`. La validación de credenciales usa esa misma lectura con un día de
historial. La API key y el secreto se guardan juntos cifrados con AES-256-GCM en
`integration_credentials`, con la misma clave versionada que el resto de integraciones
(`DATA_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY_VERSION`, `DATA_ENCRYPTION_KEY_PREVIOUS`); ninguna
respuesta, bootstrap ni exportación incluye credenciales.

El cliente (`src/lib/server/bitvavo/client.ts`) rechaza redirecciones, respuestas o paginación
inválidas e identidades repetidas o ausentes, pide páginas de hasta 100 elementos y como máximo
1000 páginas, pone 15 segundos de límite a cada página y reintenta hasta tres veces los errores
reintentables o límites de frecuencia de hasta 60 segundos con espera exponencial que respeta
`Retry-After` y `bitvavo-ratelimit-resetat`. Un 401/403 es credencial rechazada (deja la conexión
en atención); un 429 es límite de frecuencia; un 5xx o timeout es fallo de proveedor reintentable;
el resto de respuestas no válidas es fallo no reintentable.

## Contrato contable

La lectura sigue el contrato de [docs/research/bitvavo-contract.md](../research/bitvavo-contract.md)
y se aplica en `readOperation` (`src/lib/server/bitvavo/client.ts`):

- Solo se importan compras y ventas de cripto en EUR: `priceCurrency` y `feesCurrency` deben ser
  EUR, la divisa de caja EUR y el símbolo un código alfanumérico que no sea EUR.
- `priceAmount` es el precio unitario en EUR; el flujo de caja bruto debe coincidir con
  `cantidad × precio` salvo el ruido de coma flotante de Bitvavo (diferencia relativa ≤ `1e-12`).
  La comisión es aparte y en una venta no puede superar el bruto. El importe de caja es bruto más
  comisión en una compra y bruto menos comisión en una venta.
- No se infieren precios ni se corrigen cifras: se conservan los decimales canónicos que envía
  Bitvavo. `executedAt` es el instante UTC y la fecha y hora locales se derivan de él con la zona
  horaria configurada.
- Un tipo que no es compra o venta (depósito, retirada, staking, reembolso, afiliación u otro), una
  divisa distinta de EUR o una operación que no cumple el contrato contable quedan como Registros
  externos **incompatibles** con identidad, instante si se conoce y motivo, sin cortar el resto del
  historial. Se ven como omitidas en el panel y «Reintentar omitidas» vuelve a consultar a Bitvavo
  ampliando el rango hasta la más antigua.

## Configuración y resolver del adaptador

El adaptador (`src/lib/server/bitvavo/adapter.ts`) declara `id: 'bitvavo'` y comparte su
presentación con la entrada de interfaz `src/neon/providers/bitvavo.ts`. Sus ajustes son
`startDate` (fecha ISO) y `timeZone` (zona IANA válida). `initialFrom` es la medianoche UTC de
`startDate` menos un día, para cubrir cualquier zona; el solapamiento de cada sync es de siete
días. Adelantar `startDate` reinicia el cursor mediante `shouldResetCursor`; retrasarla no borra
nada.

La cuenta local debe ser propia, en EUR, no pasivo y no archivada. La fachada
`src/lib/server/bitvavo/import.ts` mantiene dos comportamientos propios: reutiliza la fila de
conexión existente (también tras desconectar) para que la reconexión reconozca los Movimientos por
identidad, y al cambiar la zona horaria rehace la fecha y hora locales de cada registro compatible
desde `executedAt` UTC a través de la conciliación común, de forma idempotente; los registros sin
vínculo solo actualizan su zona, y los que están en revisión siguen en ella.

`resolve` resuelve el símbolo de Bitvavo a un Instrumento del catálogo compartido: busca entre los
Instrumentos que sigue la persona por su símbolo normalizado y mercado `cripto`; si no existe, lo
crea con símbolo, mercado `cripto`, tipo `crypto` y divisa EUR y lo enlaza a su catálogo personal,
publicando ese enlace en la misma transacción para que los dispositivos abiertos lo carguen,
sin consultar ningún proveedor de cotizaciones (ADR 0012). El adaptador no usa mapeos propios
(`resolvesMappings: false`).

La ruta `src/pages/api/integrations/bitvavo.ts` expone las acciones de estado, configuración,
vista previa, confirmación, sync, reintento de omitidas, desconexión y vinculación de Instrumento
de un Movimiento ya vinculado (`linkInstrument`, apoyada en el módulo común
`src/lib/server/integrations/movement-link.ts`; el panel actual no la usa).

## Pruebas de referencia

```bash
# Contrato del adaptador dentro de la suite reutilizable (también cubre el adaptador falso)
bunx vitest run tests/integration/server/integrations-contract.test.ts
bunx vitest run tests/unit/bitvavo-contract.test.ts

# Integración con SQLite real: primera importación, sync y migración
bunx vitest run tests/integration/server/bitvavo.test.ts tests/integration/server/bitvavo-sync.test.ts tests/integration/server/bitvavo-migration.test.ts

# Recorridos de navegador con el historial de Bitvavo simulado
bun run test:e2e:sync tests/e2e/bitvavo.spec.ts
```

Los recorridos E2E sustituyen solo el límite HTTP de Bitvavo mediante cabeceras de prueba locales;
el resto usa SQLite y las rutas reales. Ver [docs/playwright.md](../playwright.md) para los comandos
de navegador.
