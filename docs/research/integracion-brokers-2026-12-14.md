# Viabilidad de integrar MyInvestor, Trade Republic y Revolut — 2026-12-14

Pregunta: [issue #270](https://github.com/alberba/finance-tracker/issues/270), «Investigar la
viabilidad de integrar MyInvestor, Trade Republic y Revolut» como fuentes de **Operaciones**
(compras y ventas de inversión), siguiendo el precedente de Bitvavo
([#189](bitvavo-contract.md) contrato, #190 conectar e importar, #191 sincronizar;
diseño en [docs/architecture/bitvavo.md](../architecture/bitvavo.md)).

Alcance de la consulta: solo fuentes públicas (documentación y condiciones oficiales, ayuda de
los proveedores, normativa, código de proyectos abiertos). No se inició sesión, no se usaron
credenciales de nadie y no se creó ninguna cuenta. «Verificado» significa leído el 2026-12-14 en
la fuente citada. «Interpretación.» marca inferencias propias. «No verificado» marca lo que no
tiene fuente primaria. Los datos sobre el formato de ficheros salen casi siempre de código y
muestras de terceros, no de un fichero real de un cliente. **No es asesoramiento legal.**

## Resumen y recomendación

Ninguna de las tres entidades ofrece una API oficial con la que un particular pueda leer sus
compras y ventas de valores. Lo único oficial es PSD2, que solo cubre cuentas de pago y exige ser
un proveedor registrado. La vía realista es **importar ficheros que el propio usuario descarga**,
con vista previa y confirmación, como hizo Bitvavo en #190, pero sin credenciales ni cursor de
sincronización.

| Entidad        | Veredicto           | Vía recomendada                                                       | Razón en una línea                                                                                                       |
| -------------- | ------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Trade Republic | Viable con reservas | Importar el CSV oficial «Transaktionsexport»                          | Trae instante, ISIN, cantidad, precio y comisión por fila con identificador, pero es manual y sin documentación oficial. |
| Revolut        | Viable con reservas | Importar el «Extracto de cuenta» de inversión (formato por confirmar) | Hay extracto oficial en la app, pero se desconoce su formato en España; ISIN y comisión dependen del formato.            |
| MyInvestor     | No viable hoy       | Importación manual, solo si se confirma un historial exportable       | Los ficheros verificados no traen órdenes completas; el historial exportable lo afirma un tercero y no está confirmado.  |

Los tres son **no viables** como integración automática estilo Bitvavo (API con clave de solo
lectura, vista previa y sync con cursor) para acciones, ETF y fondos: faltan la API y la clave
delegable. Única excepción: el exchange cripto Revolut X sí tiene API con clave de solo lectura
(ver [Revolut](#revolut)).

Sobre MyInvestor: el veredicto pasa a **viable con reservas** si una muestra real de un
«Historial de operaciones» trae fecha, ISIN, unidades, precio y comisión. Hasta entonces los datos
verificados obligan a estimar campos, y la única vía con todos los campos (API web no oficial)
exige ceder credenciales.

**Recomendación sobre la decisión pendiente** (una issue por entidad, una común o una importación
manual unificada): una **importación manual unificada**, con un núcleo común y un adaptador fino
por entidad.

- Una integración por entidad no es construible: no hay API oficial de valores en ninguna.
- Una integración común por agregador PSD2 solo daría efectivo, no operaciones, y no hay
  agregador con cobertura confirmada (ver [Vías comunes](#vías-comunes)).
- La importación unificada reutiliza vista previa, confirmación y dedupe de Bitvavo, no guarda
  secretos y no depende de consentimientos ni de términos de terceros. Su coste real está en tres
  decisiones de dominio que hoy no existen (ISIN, divisa, identidad externa), descritas en
  [Coste en este repo](#coste-en-este-repo).
- El orden de trabajo lo marca la evidencia: primero Trade Republic (formato más claro), luego
  Revolut y MyInvestor cuando haya muestras reales del propietario (en MyInvestor, solo si
  confirman que el historial existe).

## Trade Republic

**Veredicto: viable con reservas**, solo como importación manual del CSV oficial. No viable como
integración automática.

### 1. API oficial y credenciales

- No hay API pública de valores para clientes particulares. El proyecto pytr se define como
  «a library for the private API of the Trade Republic online brokerage» y «not affiliated with
  Trade Republic» ([README de pytr](https://github.com/pytr-org/pytr/blob/master/README.md)).
  Interpretación. La ausencia de documentación oficial es ausencia de resultados, no prueba.
- Sí existe una API PSD2 para proveedores (TPP): la
  [guía TPP v2.5](https://assets.traderepublic.com/assets/files/TPP_API_Guide_v2.pdf) (leída
  completa) permite iniciar pagos SEPA y leer cuentas, saldos y transacciones contabilizadas de la
  «cash account».
  - Exige un certificado eIDAS QSeal de un QTSP de la lista de confianza de la UE, con
    identificador `PSD<CC>-<NCA>-<ID>` y roles PSD2 atestados. No pide QWAC y rechaza certificados
    de prueba incluso en sandbox.
  - Consentimiento con SCA y redirección, recurrente hasta 90 días.
  - La guía no documenta el esquema de transacciones ni operaciones de valores.
- Qué devuelve de verdad: según [Enable Banking, mercado Alemania](https://enablebanking.com/docs/markets/de/),
  «As of August 2026… the PSD2 API provided by the bank only provides the following transaction
  data: amount, currency and booking date», y ampliarlo «is not on the bank's current roadmap».
  La issue [stockdeck#22](https://github.com/10eputzen/stockdeck/issues/22) (27-11 y 01-12-2026)
  llega a la misma conclusión: sin ISIN, cantidades ni operaciones. PSD2 queda cerrada como vía
  para operaciones de valores.
- Quién puede usarla: un proveedor de información sobre cuentas (AISP) necesita **registro** ante
  su autoridad nacional, no una licencia completa
  ([BaFin](https://www.bafin.de/EN/unternehmen-maerkte/erlaubnis-registrierung/zahlungsdienste-zahlungsinstitute/zahlungsdienste-zahlungsinstitute_en.html),
  § 34 ZAG; EBA). Interpretación. Un particular con app propia no tiene un QSeal con rol PSD2.
- Agregadores: Trade Republic figura en Enable Banking, cuyo modo «restricted» permite conectar
  cuentas propias para uso individual no comercial
  ([docs](https://enablebanking.com/docs/api/linked-accounts/)), pero los datos son los tres
  campos anteriores. Tink, Plaid, TrueLayer, finAPI y GoCardless: no verificado con fuente
  primaria.

### 2. Historial y campos

El CSV de transacciones («Transaktionsexport») aparece a mediados de abril de 2026:

- [mobiflip, 17-04-2026](https://www.mobiflip.de/trade-republic-bekommt-neue-export-funktion-und-outbank-zieht-sofort-nach/):
  «ab sofort… direkt in der eigenen App», con cantidades, precios unitarios y comisiones.
- [DivvyDiary, 15-04-2026](https://divvydiary.com/en/blog/115) («official CSV data export») y
  [Parqet](https://www.parqet.com/en/blog/trade-republic-neuer-autosync), que dice haber
  trabajado con el equipo de Trade Republic en el formato. La fecha exacta de lanzamiento no la
  confirma Trade Republic.
- Lo importa Portfolio Performance desde la versión 0.83.1
  ([hilo del foro](https://forum.portfolio-performance.info/t/import-trade-republic-csv-transaktionsexport/39126)).
- **No hay página de ayuda oficial** que describa el fichero, la ruta de menú ni el historial
  máximo (no verificado). La ruta que dan terceros es Perfil > Extractos > Exportación de
  transacciones, con periodo «todas las transacciones»
  ([CoinTracking](https://www.cointracking.info/blog/cointracking-trade-republic-import),
  [Blockpit](https://intercom.help/blockpit/en/articles/15452549-how-to-import-data-via-trade-republic-csv-file)).

Columnas (23), según el
[fixture TransactionExport04 de Portfolio Performance](https://github.com/portfolio-performance/portfolio/blob/master/name.abuchen.portfolio.tests/src/name/abuchen/portfolio/datatransfer/traderepublic/TransactionExport04.csv),
que coincide con la descripción de un usuario real en
[pytr#408](https://github.com/pytr-org/pytr/issues/408): `datetime, date, account_type, category,
type, asset_class, name, symbol, shares, price, amount, fee, tax, currency, original_amount,
original_currency, fx_rate, description, transaction_id, counterparty_name, counterparty_iban,
payment_reference, mcc_code`. UTF-8 sin BOM, coma y punto decimal (un fixture antiguo usa `;`).

| Dato pedido por la issue | En el CSV                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| Instante                 | `datetime` (UTC, con microsegundos)                                                        |
| Símbolo o ISIN           | `symbol` es el ISIN; en `asset_class=CRYPTO` es el ticker                                  |
| Cantidad                 | `shares` (negativa en venta)                                                               |
| Precio                   | `price` informado en las filas TRADING de los fixtures (Apple BUY: 0,223214 × 25,5 = 5,69) |
| Comisión                 | `fee` y `tax` en columnas separadas                                                        |
| Identidad externa        | `transaction_id` (UUID estable según pytr#408)                                             |
| Mercado de ejecución     | **No existe** en ninguna columna visible                                                   |

Fuentes: fixtures TransactionExport01/02/03 del mismo directorio de Portfolio Performance y el
[extractor](https://github.com/portfolio-performance/portfolio/blob/master/name.abuchen.portfolio/src/name/abuchen/portfolio/datatransfer/traderepublic/TradeRepublicCSVExtractor.java)
(último commit 2026-10-10). Son fixtures de terceros, **no un CSV real propio**.

Cómo lo lee Portfolio Performance, útil como referencia de casos límite:

- Exige cabecera `datetime, category, type, amount, currency`; prueba coma y luego punto y coma.
- Importes totales con `abs(amount + fee + tax)`; no lee `price`.
- BUY/SELL de `category=TRADING` son compra y venta. Además `PRIVATE_MARKET_BUY/SELL` cuentan como
  compra/venta; `CRYPTO_TRADING`, `CFD_ORDER`, `CITI_TRADING`, `STOCKPERK`, `MERGER` y unos 50
  tipos de efectivo se tratan por signo; `SPLIT` va en eventos corporativos; los tipos
  desconocidos se marcan como fallo.
- Limitaciones citadas en el hilo del foro (15-19-04-2026): dividendos duplicados («Cash dividend»
  y «Cash dividend corrected»), derivados y bonos mal leídos, fallo con divisa distinta de EUR sin
  tipo de cambio, y guardar en Excel rompe el fichero.

No verificado: historial completo para clientes anteriores a abril de 2026 (Portfolio
Performance y DivvyDiary dicen que sí; CoinTracking y Outbank avisan de posibles huecos);
cómo aparecen saveback y round up (los planes de ahorro aparecen como `BUY` con descripción
«Savings plan execution»); comportamiento con varias cuentas (un fixture trae `account_type`
`JUNIOR`, pytr#408 solo vio `DEFAULT`).

### 3. Vías alternativas

| Vía                          | Qué da                                                                                                                     | Estabilidad                                                                                                                                                                                                                   | Frecuencia              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| CSV oficial (app o web)      | Operaciones, efectivo y eventos, con ISIN, cantidad, precio, comisión                                                      | Formato nuevo; Blockpit avisa de que podría cambiar                                                                                                                                                                           | Manual                  |
| PDF por operación o extracto | Datos completos, pensados para personas                                                                                    | Depende del idioma; Portfolio Performance mantiene más de 15 variantes                                                                                                                                                        | Manual                  |
| Informe fiscal anual         | Resumen del ejercicio ([TaxDown](https://taxdown.es/inversion-acciones-bolsa/como-descargar-mi-reporte-de-trade-republic)) | Anual; error reconocido en borradores de Renta 2025 ([Finect](https://www.finect.com/usuario/avillanuevae/articulos/un-error-de-trade-republic-descuadra-miles-de-borradores-de-la-renta-2025-como-solucionarlo-paso-a-paso)) | Anual                   |
| PSD2 (guía TPP)              | Importe, divisa y fecha; sin ISIN ni cantidades                                                                            | Estándar, pero exige TPP registrado y consentimiento de 90 días                                                                                                                                                               | Hasta N llamadas al día |
| pytr o endpoints privados    | Timeline, o el CSV oficial con sesión web                                                                                  | Frágil y contraria al contrato (apartado 4)                                                                                                                                                                                   | Programable, con login  |
| Correos                      | Sin evidencia de correos con detalle de operación                                                                          | No verificado                                                                                                                                                                                                                 | No verificado           |

- Consumen el CSV: Parqet, Outbank, Blockpit, CoinTracking, Getquin, DivvyDiary y Portfolio
  Performance. Cómo autentica el «Autosync» de Parqet no lo explica su fuente.
- pytr ([api.py](https://github.com/pytr-org/pytr/blob/master/pytr/api.py), README): login con
  teléfono y PIN, token AWS WAF y confirmación push. El README admite que valores fijos como
  `PYTR_TR_APP_VERSION` pueden invalidarse «at any time». Hay issues de login en 2026
  (#319, #330, #335, #345, #413, y #418 abierta, con 422 `MOBILE_APP_VERSION_NOT_SUPPORTED`),
  31 issues abiertas y último push 2026-11-25. Interpretación. Varias roturas de login en nueve
  meses; la cadencia exacta no se midió.
- Salida de pytr ([transactions.py](https://github.com/pytr-org/pytr/blob/master/pytr/transactions.py)):
  `date, type, value, note, isin, shares, fees, taxes, isin2, shares2`, **sin precio unitario**, y
  derivada del texto del timeline. Hay lagunas conocidas: los regalos históricos solo salían en
  `timelineActivityLog` ([#303](https://github.com/pytr-org/pytr/issues/303), cerrada) y las stop
  orders faltan en `account_transactions.csv` ([#294](https://github.com/pytr-org/pytr/issues/294), abierta).
- [pytr#408](https://github.com/pytr-org/pytr/issues/408): tres llamadas REST con la sesión web
  devuelven el CSV oficial. Un solo usuario y endpoint no documentado. El export oficial difiere
  del timeline (IDs y fechas distintos), así que no conviene mezclarlos.

### 4. Restricciones legales y de condiciones

Fuente: [contrato de cliente 07.06.02-1 (9/2026)](https://assets.traderepublic.com/assets/files/CA_ES-en-es.pdf).

- **Cláusula III.1.3:** prohíbe usar las funciones y servicios «by using access paths, programs
  and/or other interfaces not provided by Trade Republic outside the Application», y se reserva
  la resolución extraordinaria. Excepciona a los terceros que accedan «via a dedicated interface
  provided by Trade Republic» (PSD2). La versión en español dice lo mismo.
- **III.4.1 y III.4.3(a):** proteger credenciales; el PIN y la contraseña no deben pasarse en
  texto fuera de la Aplicación ni guardarse de forma insegura. **III.4.7:** permite usar las
  credenciales con servicios de información de cuentas «or any other third-party service of their
  choice», con diligencia al elegirlo. **III.6.2:** Trade Republic puede bloquear accesos por
  seguridad; no se encontró evidencia de bloqueos por usar pytr.
- Interpretación. pytr y llamar a los endpoints de export con la sesión web **chocan con III.1.3**,
  con riesgo de resolución del contrato. El contrato es ambiguo: II.4 y III.4.7 permiten usar
  servicios de terceros «de su elección» con las credenciales, y un servicio así podría
  invocarse para defender una herramienta propia, pero III.1.3 prohíbe interfaces no ofrecidas por
  Trade Republic y exceptúa solo a terceros con interfaz dedicada. No hay criterio oficial sobre
  cómo se concilian. Guardar teléfono y PIN para un bot choca además con el espíritu de III.4.1 y
  III.4.3 (no guardar credenciales fuera de la Aplicación).
  Exportar el CSV a mano desde la app o la web es uso de la interfaz ofrecida (el contrato, II.5,
  trata Web Trading como acceso complementario).
- Los AISP necesitan registro (BaFin, EBA, ver apartado 1). La Directiva de PSD2 no pudo leerse en
  EUR-Lex (bloquea peticiones automáticas); la afirmación sale de EBA y BaFin.

### 5. Coste

- Integración propia estilo Bitvavo: **no viable** (sin API de valores con clave de solo lectura).
- Integración común: no hay estándar aplicable; PSD2 no resuelve valores.
- Importación manual del CSV (recomendada): coste medio y reutilizable. Subida, parser con
  detección por cabecera (coma y luego punto y coma, UTF-8, comillas), vista previa, confirmación
  y deduplicación por `transaction_id`. Importar como Operación solo `category=TRADING` con
  `BUY/SELL`; mostrar aparte o ignorar dividendos, efectivo, eventos corporativos y
  `PRIVATE_MARKET_*`.
- Decisiones previas (Interpretación): cómo pasar de ISIN a símbolo visible + mercado
  ([ADR 0012](../adr/0012-el-instrumento-es-simbolo-y-mercado-y-la-cuenta-va-en-cada-movimiento.md));
  qué hacer con `account_type` distinto de `DEFAULT`; y la cuenta del seed (ver
  [Coste en este repo](#coste-en-este-repo)).
- Antes de implementar: obtener un CSV real propio y confirmar la ruta de menú.

## Revolut

**Veredicto: viable con reservas**, solo como importación manual de ficheros. La evidencia de
campos viene de código y muestras de terceros, en parte sintéticas, y depende de un extracto real
que nadie ha visto. Las páginas de ayuda de Revolut devuelven 403 a clientes automáticos, así que
se leyeron copias de Wayback Machine.

### 0. Entidades

- Valores en el EEE: Revolut Securities Europe UAB, sociedad lituana autorizada como empresa de
  inversión por el Banco de Lituania
  ([T&C de inversión, aplican desde 31-07-2026](https://cdn.revolut.com/terms_and_conditions/pdf/trading_terms_and_conditions_b20dbdb2_1.0.0_1785934489_en.pdf)).
  Son los T&C genéricos de la entidad (ley lituana, sin mención a España); la versión española no
  se localizó.
- Revolut Trading Ltd presta el servicio en el Reino Unido (no verificado en esta revisión: la
  copia de ayuda UK consultada no se conservó con URL); en clientes del EEE migrados aparecen
  filas «TRANSFER FROM REVOLUT TRADING LTD TO REVOLUT SECURITIES EUROPE UAB» en una
  [muestra de terceros](https://raw.githubusercontent.com/dickwolff/Export-To-Ghostfolio/main/samples/revolut-invest-export.csv).
- Cuenta bancaria en España: Revolut Bank UAB, sucursal en España, nº 1583 del registro de
  entidades de crédito del Banco de España
  ([términos personales v3.8.0](https://cdn.revolut.com/terms_and_conditions/pdf/personal_terms_ee75e5ef_3.8.0_1780309690_en.pdf)).
- Cripto en el EEE (Revolut X): Revolut Digital Assets Europe Ltd (Chipre, CySEC)
  ([términos](https://cdn.revolut.com/terms_and_conditions/pdf/crypto_exchange_terms_and_conditions_40041ece_1.0.2_1787155438_en.pdf)).

### 1. API oficial y credenciales

- **Open Banking API (PSD2): no sirve para valores.** Exige ser un TPP regulado, con certificado
  OBIE o eIDAS; para España la cobertura es Revolut Bank UAB Sucursal en España con eIDAS
  ([acceso global](https://developer.revolut.com/docs/guides/build-banking-apps/introduction-to-the-open-banking-api/global-customer-access-controls)).
  Solo expone cuentas `CurrentAccount`, `Savings` y `CreditCard`
  ([get-accounts](https://developer.revolut.com/docs/api/open-banking/operations/get-accounts.md))
  y transacciones de efectivo sin símbolo, ISIN ni cantidad. El historial completo solo está
  disponible los primeros 5 minutos tras el consentimiento; después, 90 días y como máximo 4
  consultas al día por cuenta salvo usuario presente
  ([get-transactions](https://developer.revolut.com/docs/api/open-banking/operations/get-accounts-account-id-transactions.md)).
  Especificación oficial: [open-banking.yaml](https://developer.revolut.com/docs/api/open-banking.yaml).
- PSD2 define cuenta de pago por su uso para operaciones de pago (art. 4.12;
  [Directiva (UE) 2015/2366](https://www.eba.europa.eu/sites/default/files/documents/10180/2240752/982860ff-e956-4a8d-88dc-1ede5516ff70/CELEX_32015L2366_EN_TXT.pdf));
  el [RDL 19/2018](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16036) exige registro especial
  en el Banco de España (art. 15) y seguro de responsabilidad civil (art. 16.2) a los AISP.
  Interpretación. Una cuenta de valores no es de pago, así que el derecho de acceso PSD2 no la
  cubre, coherente con lo que devuelve la API.
- **Revolut X (cripto): sí hay API con clave personal de solo lectura**, firmada con Ed25519
  ([especificación](https://developer.revolut.com/docs/api/revolut-x-crypto-exchange.yml); la
  [ayuda](https://help.revolut.com/help/wealth/cryptocurrencies/crypto-exchange/api-trading/question-what-api-does-revolut-x-provide/)
  dice «You can grant read-only access or full trading access»). Cubre solo el exchange Revolut X,
  no los valores. No verificado: disponibilidad para residentes en España (solo prensa de
  noviembre de 2024 habla de 30 países del EEE, y los términos exigen residir en un país donde el
  servicio sea accesible) y si las compras de la sección Cripto de la app caen en esta API.
- Revolut Business API: para empresas, fuera de alcance. Interpretación, no leída en detalle.
- Agregadores: la [página de Enable Banking para España](https://enablebanking.com/docs/markets/es/)
  no menciona Revolut; no hay fuente primaria de ningún agregador sobre Revolut ES. Interpretación.
  Heredan el techo de la API PSD2 subyacente.

### 2. Historial y campos

**Revolut X** ([get-private-trades](https://developer.revolut.com/docs/api/revolut-x-crypto-exchange/operations/get-private-trades.md)):
`tdt` (ms), `p`, `q`, lado, `tid`, `oid`; rango máximo de 30 días con cursor. Sin campos de
comisión: se obtiene de la orden (`total_fee`, `fee_currency`) en `/1.0/orders/historical` y
`/1.0/orders/{id}`, o de `/1.0/transactions/{id}`. Profundidad histórica: no verificado.

**Extracto de cuenta de inversión.** La
[ayuda es-ES (Wayback 2025-06-17)](http://web.archive.org/web/20250617094113/https://help.revolut.com/es-ES/help/wealth/stocks/getting-started-with-trading/managing-your-trading-account/trading-statements/accessing-my-trading-statements-and-reports/)
describe tres informes en Invertir > Más > Documentos: Extracto de cuenta (operaciones y valores
de un mes), Extracto de pérdidas y ganancias (rentabilidad de ventas en un periodo, ingresos y
comisiones) e Informe de costes y comisiones (anual). Los T&C de inversión indican extracto el
primer día de cada mes, generable en cualquier momento y actualizado como mucho 24 horas después
de la actividad. **La ayuda no dice en qué formato se descarga**; la de cuenta por divisa sí dice
«PDF or Excel» (Wayback 2025-08-04).

Campos según código y muestras de terceros (no un extracto real de un cliente en España):

| Formato                                            | Campos                                                                                                                | Fuente                                                                                                                                                                                                                                        |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PDF de extracto (muestra sintética)                | `Date, Symbol, Type, Quantity, Price, Side, Value, Fees, Commission`; el ISIN solo en la tabla de posiciones abiertas | [commit c304ef7 de Portfolio Performance](https://github.com/portfolio-performance/portfolio/commit/c304ef7160cf30b5ff3b05f14205009cb4943ee8) (2026-07-15)                                                                                    |
| CSV/XLSX «Account statement»                       | `Date, Ticker, Type, Quantity, Price per share, Total Amount, Currency, FX Rate`; sin ISIN, mercado ni comisión       | [Export-To-Ghostfolio](https://raw.githubusercontent.com/dickwolff/Export-To-Ghostfolio/main/samples/revolut-invest-export.csv), [cgt-calc](https://raw.githubusercontent.com/cgt-calc/capital-gains-calculator/main/docs/brokers/revolut.md) |
| Confirmación de operación (PDF, muestra sintética) | ISIN, tipo, cantidad, precio, total, liquidación, comisión, hora y venue                                              | Muestra Buy01 de Portfolio Performance                                                                                                                                                                                                        |

Contradicciones entre terceros sobre el formato: CSV (cgt-calc, Navexa, ambos Reino Unido),
Excel (Ghostfolio, Sharesight), «XLSX o PDF, no CSV» y «sin ISIN en ninguno»
([DeclaRenta](https://raw.githubusercontent.com/GeiserX/DeclaRenta/main/src/parsers/revolut.ts),
proyecto español), y una columna ISIN en el informe de pérdidas y ganancias según
`maisvalias-tool` (sin fichero real). Interpretación. El formato varía por región y versión de la
app.

Resumen: instante, tipo, cantidad, precio e importe aparecen en todos; **ISIN y comisión
dependen del formato**. Que el conversor de Ghostfolio solo modele `fees` en cripto es un límite
del conversor, no prueba de que falte en el fichero.

### 3. Vías alternativas

- Manual oficial desde la app (apartado 2): bajo demanda, extracto mensual o trimestral. Sin
  evidencia de envío por correo.
- Estabilidad baja: Portfolio Performance acumula 15 commits en su extractor PDF de Revolut desde
  2021-11-19, con cambios de formato recientes el 2026-02-21, 2026-07-10 y 2026-07-15.
  Export-To-Ghostfolio arregló divisas no USD (2025-06) y coma decimal (2025-10); DeclaRenta
  tiene dos formatos XLSX y arreglos el 2026-09-30 y 2026-11-20. No hay nota oficial de Revolut
  sobre cambios de formato.
- API no oficial: `tducret/revolut-python` está archivado (último push 2020-12-17); los repos
  recientes son de la API Business o de Revolut X.
- Sin investigar a fondo: el «Consolidated statement» o informe anual de impuestos de Revolut
  (no se pudo abrir, 403).

### 4. Restricciones legales y de condiciones

- [Términos personales ES v3.8.0](https://cdn.revolut.com/terms_and_conditions/pdf/personal_terms_ee75e5ef_3.8.0_1780309690_en.pdf):
  «Don't share your security details with anyone other than an open-banking provider or
  third-party provider who is acting in line with regulatory requirements» y «must not
  reverse-engineer any of our products».
- T&C de inversión (arriba): prohíben «reverse engineering or avoiding security measures in the
  Revolut app, website or investment platform» y copiar o hacer obras derivadas de sus productos.
- Términos de Revolut X (sección 10): la API solo para configurar el exchange, enviar, editar y
  cancelar órdenes y recuperar sus detalles; prohíbe «Store, use, or share API data beyond what's
  permitted». Interpretación. Leer fills propios encaja; almacenar histórico no está autorizado
  expresamente.
- Interpretación. Scraping con credenciales choca con estos términos. Quedan descartadas las vías
  no oficiales. No hay derecho de acceso por API a cuentas de valores (ver
  [FiDA](#vías-comunes)).

### 5. Coste

- API para acciones y ETF: no construible.
- Revolut X: coste moderado, patrón Bitvavo (`tid` como identidad externa, ventanas de 30 días,
  comisión desde la orden). Solo si el usuario opera cripto allí. Estimación por análisis.
- Importador manual: el coste está en el parser y su mantenimiento. Lectura tolerante por
  cabecera (prefijo de divisa, coma decimal, marcas de tiempo, tipos desconocidos con aviso),
  ticker a Instrumento con confirmación del usuario (el CSV/XLSX no trae ISIN), comisión (asumir
  incluida en el total con aviso, salvo que el PDF traiga `Fees` o `Commission`), identidad
  sintética y deduplicación de periodos solapados (Navexa recomienda el CSV «All time» para
  evitar duplicados).
- Primer paso: conseguir un extracto real de un cliente en España, porque el formato decide el
  coste.

## MyInvestor

**Veredicto: no viable hoy**; pasa a viable con reservas (solo importación manual) si se confirma
un CSV de «Historial de operaciones» o un PDF de orden con unidades, precio y comisión. No viable
por API oficial; no recomendable la API web no oficial. Con los ficheros verificados habría que
estimar campos.

### 1. API oficial y credenciales

- No hay API pública de inversión ni portal de desarrolladores. Lo único oficial es PSD2
  ([MyInvestor, Normativa PSD2](https://myinvestor.es/legal/normativa-psd2)): los TPP registrados
  pueden usar las APIs y probarlas en un sandbox de Redsys.
- La [guía TPP v1.8.5 de MyInvestor en el hub Redsys](https://hub-i.redsys.es:16443/psd2-doc/DOC_TPP_v.1.8.5_MYI_vIngles.pdf)
  (octubre de 2023, 227 páginas) describe cuentas de pago, cuentas de tarjeta y confirmación de
  fondos. El texto no contiene «securities», «investment», «valores» ni «ISIN». Interpretación.
  PSD2 no da compras ni ventas de valores o fondos, como mucho movimientos de la cuenta de
  efectivo. La guía es de 2023 y puede haber una versión posterior (no comprobado).
- Marco PSD2: un AIS informa sobre «payment accounts» (art. 4.16) y el art. 67 limita el acceso a
  «designated payment accounts and associated payment transactions»
  ([Directiva (UE) 2015/2366](https://www.eba.europa.eu/sites/default/files/documents/10180/2240752/982860ff-e956-4a8d-88dc-1ede5516ff70/CELEX_32015L2366_EN_TXT.pdf)).
  Hay que ser TPP registrado o usar un agregador autorizado. Interpretación. Un particular con app
  propia no es TPP. La cobertura y los precios de agregadores concretos para MyInvestor: no
  verificado.
- SCA: el Reglamento Delegado (UE) 2022/2360 amplió a 180 días la renovación del art. 10 del RTS
  (desde 25-07-2023, con matices para el acceso vía AISP, art. 10a; texto no reabierto en EUR-Lex).
  Los ~90 días que observa un tercero en la API web son un límite empírico, no el plazo legal.

### 2. Historial y campos

**API web no oficial: trae todos los campos.**

- [finanze](https://github.com/finanze/finanze) (AGPL-3.0, activo; último push 2026-12-14) es un
  cliente de `api.myinvestor.es`
  ([fetcher](https://github.com/finanze/finanze/blob/main/finanze/infrastructure/client/entity/financial/myinvestor/v2/myinvestor_fetcher.py),
  [cliente](https://github.com/finanze/finanze/blob/main/finanze/infrastructure/client/entity/financial/myinvestor/v2/myinvestor_client.py)).
  Fondos y planes: `orderDate`, `executionDate`, `executedShares`, `liquidationValue` (valor
  liquidativo), importes bruto y neto, comisiones; tipos suscripción, reembolso, traspaso y switch;
  solo órdenes completadas. Acciones y ETF: `instrumentIsin`, `executedShares`, importes y
  comisiones. Fija la versión web `3.135.1`.
- [myinvestor-cli](https://github.com/jenarvaezg/myinvestor-cli) (sin licencia declarada, 1
  estrella, último commit 2026-11-04): «no oficial y de solo lectura», con referencia de orden
  única, retenciones y resultado fiscal. Documenta que el importe de la lista es el estimado, no
  el liquidado, y una issue abierta (#88, error 500 con historial largo).
- Contras: obliga a guardar contraseña o sesión, con SMS, aprobación en la app y reCAPTCHA
  condicionales (variables según dispositivo e IP; el README del CLI dice que hoy un dispositivo
  conocido entra sin reCAPTCHA), y es frágil ante cambios de versión web.

**Ficheros que ofrece la web: insuficientes.**

- CSV «Plusvalías y minusvalías fondo \<ISIN\>.csv»: separador `;`, coma decimal, fechas
  `dd/mm/aaaa`, UTF-8 en la muestra revisada, y esta cabecera:
  `Fecha fiscal;Inversión;Valor de mercado;Resultado fiscal`. Sin ISIN en el contenido (solo en el nombre), sin participaciones, valor liquidativo,
  comisión, hora ni referencia. Según [Rumbo](https://github.com/danidm98/rumbo) (MIT, último
  commit 2026-10-22), «MyInvestor solo enseña lo que queda»: solo lotes vivos, los reembolsos
  dejan resultado fiscal sin fecha de venta y los traspasos conservan fecha y coste del origen
  sin decir el fondo. Rumbo también afirma que MyInvestor no permite descargar las órdenes de ETF
  o acciones.
- Informe fiscal anual: Mi Perfil > Documentación y extractos > Informes fiscales
  ([ayuda de fiscalidad](https://myinvestor.es/ayuda/preguntas-frecuentes/fiscalidad/)).
- PDF «Posición integrada»: de un fixture de finanze (procedencia no verificada, fecha
  09-09-2026) trae movimientos de efectivo con fecha de operación, fecha valor y concepto
  («SUSCRIPCION IIC» más nombre del fondo, sin ISIN), y una tabla de posiciones con ISIN,
  participaciones y valor de mercado, con cuentas de Efectivo y Valores separadas. No trae
  unidades ni valor liquidativo por orden.
- «Mi cartera > Historial de operaciones > Exportar CSV»: lo afirman
  [QCapital](https://qcap.es/brokers/myinvestor) (que añade «los menús cambian») y AllInvestView
  (lista MyInvestor como importable). Ninguna es oficial y contradice a Rumbo para ETF y acciones.
  **No verificado; es lo primero a comprobar con una cuenta real.**
- No verificados: PDF de confirmación de orden de fondo y de ETF o acción, correos de
  confirmación y si la API distingue hora real además de fecha de orden y de ejecución.

### 3. Vías alternativas

| Vía                            | Qué da                                        | Estabilidad                                                 |
| ------------------------------ | --------------------------------------------- | ----------------------------------------------------------- |
| PSD2 (Redsys)                  | Solo cuentas de pago                          | Estable; exige TPP                                          |
| API web no oficial             | Todo, con referencia de orden                 | Frágil: versión web, Imperva, reCAPTCHA y SMS condicionales |
| CSV de plusvalías por fondo    | Lotes vivos, sin unidades, precio ni comisión | Manual, un fichero por fondo, no documentado                |
| Informe fiscal PDF             | Resumen fiscal anual                          | Anual                                                       |
| PDF «Posición integrada»       | Efectivo con nombre de fondo, más posiciones  | No documentado oficialmente                                 |
| CSV «Historial de operaciones» | Desconocido                                   | No verificado                                               |
| Correos de confirmación        | No verificado                                 | No verificado                                               |

Portfolio Performance no tiene extractor de MyInvestor (sí de Trade Republic y Revolut). Otros
proyectos: `myinvestor2ofx` (MIT, inactivo desde 2025-05) y `MyInvestorACtualImporter` (sin
licencia).

### 4. Restricciones legales y de condiciones

- [Contrato marco v19.01.2026](https://cdn.myinvestor.es/public/legal/contrato_marco_myinvestor.pdf):
  cláusula 4.1, claves «personales de cada USUARIO e intransferibles»; cláusula 19, obligación de
  custodiar las claves; cláusula 4.5, no usar canales con efectos lesivos ni dañar el sitio;
  cláusula 4.6, suspensión por sospecha de uso no autorizado; el banco puede denegar acceso a
  AISP o PISP por razones justificadas. No menciona scraping, robots ni agregadores. No se leyó
  el documento completo (más de 5.000 líneas).
- [Aviso legal](https://myinvestor.es/legal/aviso-legal): prohíbe explotar el contenido protegido
  (reproducción, cesión…) sin autorización; no menciona scraping. Lectura parcial.
- Interpretación. El contrato no prohíbe expresamente la lectura automatizada propia, pero ceder
  claves a un tercero choca con «intransferibles». La API devuelve además DNI y cuenta; el CLI
  declara no leerlos.

### 5. Coste

- API web no oficial: rica, pero exige guardar credenciales o sesión, gestionar 2FA y mantenerla.
  Descartada como base de producto.
- Importación por fichero: poco código, datos incompletos (participaciones estimadas como
  coste / valor liquidativo, traspasos y reembolsos sin fecha), con reemplazo por fondo como
  hace Rumbo.
- Orden de trabajo propuesto:
  1. Pedir al propietario muestras anonimizadas reales: CSV o Excel del «Historial de
     operaciones» (si existe), PDF de confirmación de orden de fondo y de ETF o acción, PDF
     «Posición integrada» e informe fiscal.
  2. Si el CSV existe y trae fecha, ISIN, unidades, precio y comisión, el adaptador es sencillo y
     el veredicto sube a viable con reservas.
  3. Si no, importar combinando extracto PDF (efectivo) y posiciones (ISIN y unidades), marcando
     como estimados participaciones, precio y comisión.
  4. Descartar PSD2 y la API web como base.
- Identidad externa: sin referencia de orden en los ficheros; huella de fecha, importe y
  nombre o ISIN, con reemplazo por fondo.

## Vías comunes

- **PSD2 cubre efectivo, no valores.** Las guías técnicas de Trade Republic, Revolut y la de
  Redsys para MyInvestor (citadas arriba) exponen solo cuentas, saldos y transacciones.
  Interpretación. Los valores, fondos y cripto no son «cuentas de pago» y quedan fuera del
  derecho de acceso; no hay texto oficial que lo diga de forma expresa.
- **Quién puede acceder:** un AISP registrado o un agregador autorizado. Una app autoalojada
  personal no es TPP.
- **Agregadores.**
  - [GoCardless Bank Account Data](https://bankaccountdata.gocardless.com/new-signups-disabled):
    «New signups for Bank Account Data are currently disabled». Algunas fuentes secundarias son
    contradictorias; no es vía para un proyecto nuevo.
  - [Enable Banking](https://enablebanking.com/terms): la producción limitada a «Linked
    Accounts» es solo «for evaluation purposes or for the personal use of private individuals» y
    excluye todo uso empresarial o profesional (los
    [términos](https://enablebanking.com/terms); la página de
    [cuentas vinculadas](https://enablebanking.com/docs/api/linked-accounts/) describe el modo
    restringido). Lista a Trade
    Republic; la página de [España](https://enablebanking.com/docs/markets/es/) no nombra a
    Revolut, MyInvestor ni Trade Republic. Que el uso personal sea gratuito: no verificado.
  - Tink, Salt Edge, Yapily, Plaid y TrueLayer: no verificado en fuente primaria.
  - Interpretación. Aunque hubiera cobertura, solo se obtendría efectivo.
- **FiDA (open finance).** El Programa de Trabajo 2027 (COM(2026) 710 final, 4-11-2026), Anexo
  III «Withdrawals», punto 5, lista COM(2023) 360 «framework for Financial Data Access» sin
  trílogos desde junio de 2025
  ([anexo](https://www.dirittobancario.it/wp-content/uploads/2026/11/COM_2026_710_1_annexe_EN.pdf);
  también [Consejo ST-15343-2026-ADD-1](https://data.consilium.europa.eu/doc/document/ST-15343-2026-ADD-1/en/pdf) y
  [GDV, 5-11-2026](https://www.gdv.de/gdv-en/media/european-commission-announces-withdrawal-of-fida-proposal-217676)).
  Es una retirada anunciada, pendiente de formalizar. No es vía a corto plazo.
- **PSD3 y PSR:** textos finales publicados en abril de 2026 y aplicación hacia 2028 según
  [bufetes](https://www.dlapiper.com/en/insights/publications/2026/03/psd3-and-psr) (fuente
  secundaria); mantienen el modelo de cuentas de pago. Publicación final en el DOUE: no
  verificada.
- **Formatos de referencia para un esquema común.**
  [Ghostfolio](https://github.com/ghostfolio/ghostfolio/blob/main/libs/common/src/lib/dtos/create-order.dto.ts):
  `date, type, symbol, quantity, unitPrice, fee, currency` (más `accountId`, `dataSource`,
  `comment`).
  [Portfolio Performance](https://github.com/portfolio-performance/portfolio/blob/master/name.abuchen.portfolio/src/name/abuchen/portfolio/datatransfer/csv/FieldCode.java):
  `isin, wkn, ticker, name, currency, date, time, type, value, shares, taxes, fees, gross`,
  `exchangeRate, account, portfolio`. Interpretación. Esquema mínimo común: instante, tipo
  (compra o venta), instrumento (ISIN o símbolo + mercado), cantidad, precio unitario, comisión,
  divisa, cuenta e identidad externa (ID del fichero si existe, huella de la fila si no).
- **Extractores PDF.** Portfolio Performance tiene `TradeRepublicPDFExtractor` y
  `RevolutLtdPDFExtractor` y ninguno de MyInvestor; dependen del maquetado de cada entidad.
  Interpretación. Un PDF solo compensa si no hay CSV.
- **Correos.** Sin fuente sobre correos con detalle de operación de ninguna de las tres. El
  contrato de Trade Republic (IV.1.2) solo habla de aviso cuando se deposita un documento.
- **Acceso con credenciales (estilo Finanzfluss).** El
  [import de Trade Republic en Finanzfluss](https://www.finanzfluss.de/copilot/hilfe/trade-republic-depot-importieren/)
  pide móvil, PIN y TAN. Interpretación. No es la vía PSD2 (el art. 67 impide exponer credenciales
  de seguridad) y choca con III.1.3 de Trade Republic.

## Coste en este repo

Todas las rutas son del repositorio (consulta 2026-12-14, solo lectura del código).

**Advertencia de base.** El HEAD ya incluye la implementación de la ADR 0012 (#622, migraciones
`0001_instrumento_identidad.sql` y `0002_instrumento_obligatorio.sql`): `market_instruments` es
único por `(normalized_symbol, market)` con `provider` y `quote_symbol` nulos si no hay fuente
(`src/db/schema/market.ts:22-42`), y toda Operación apunta a un Instrumento obligatorio
(`investment_trade_details.instrument_id` no nulo, `src/db/schema/transactions.ts:88-91`). Las
estimaciones de modelado de abajo parten de esa base; lo que sigue sin existir es una columna
`isin` en el catálogo.

### Estado actual

- **No existe importador de movimientos.** La app solo exporta CSV: «CSV para una hoja de
  cálculo. No se puede importar.» (`src/neon/sections/data/NeonDataTransfer.vue:146`;
  `buildTransactionsCsv` y `CSV_HEADER` en `src/domain/data/view-model.ts`). Sí hay un importador
  de la copia JSON (`src/pages/api/data/import.ts`) que sirve de patrón de importación atómica.
- **Tamaño de Bitvavo** (`wc -l`): unas 2.600 líneas de producción (cliente 328, casos de uso 515,
  repositorio 750, panel Vue 310…), 1.489 de tests sin contar fixtures y 120 de docs. Los commits de referencia son
  `65b42b45` (#189, 744 inserciones), `7fdefb7a` (#190, +3.756/-1.488, arrastra refactors ajenos)
  y `3fcb8ea7` (#191, +1.789/-167). Interpretación. Copiar la integración entera cuesta
  4.000-5.000 líneas netas por proveedor, de las que solo unas 600-900 serían realmente nuevas
  (cliente, mapeo, contrato).

### Qué se reutiliza tal cual

- Credenciales cifradas: `integration_credentials` ya tiene `provider` e índice único
  `(user_id, provider)` y Stock Events ya la usa
  (`src/db/repositories/integration-credentials.ts`). Cifrado AES-256-GCM en
  `src/lib/server/crypto/data-encryption.ts`.
- Auditoría: `integration_audit_events` ya tiene columna `provider`, pero `recordAuditSql`
  escribe el literal `'bitvavo'` (`src/db/repositories/bitvavo.ts:311`) y `listAuditSql` no filtra
  por proveedor (:319-325).
- Identidad externa: índice único `transactions_user_external_idx (user_id, external_id)`
  (`migrations/0000_base.sql:490`), base del dedupe.
- Protección de movimientos importados (`src/db/repositories/transactions.ts:178-183, 265-266`),
  aunque los mensajes dicen «Bitvavo».
- Esquema de la Operación: `investment_trade_details` (`src/db/schema/transactions.ts:77-105`) y
  el comando sync (`src/lib/server/sync/command-schemas.ts:170-179`).
- Vista previa guardada, confirmación con resoluciones de duplicados, candidatos manuales por
  tolerancia de 0,02 € y escritura atómica por operación (`src/lib/server/bitvavo/import.ts`,
  `src/db/repositories/bitvavo.ts`; diseño en `docs/architecture/bitvavo.md`).

### Qué hay que generalizar

1. Tablas con nombre de proveedor (`bitvavo_connections`, `bitvavo_previews`, `bitvavo_skipped`,
   `src/db/schema/bitvavo.ts`): para ficheros no hacen falta (sin cursor, reserva ni
   credenciales).
2. `RemoteOperation` fija `provider: 'bitvavo'` y `currency: 'EUR'`
   (`src/lib/bitvavo-types.ts:5-19, 77-91`). Se lee en `src/db/schema/transactions.ts`,
   `src/lib/client/state-projection.ts:172` y `src/pages/api/data/import.ts`. Hay que abrir
   ambos campos y añadir `isin` opcional.
3. `external_id` no lleva prefijo de proveedor y `applyOperationSql` busca por `externalId` a
   secas (`src/db/repositories/bitvavo.ts:511`). Interpretación. Dos proveedores con el mismo
   id colisionarían; hace falta un espacio de nombres (`<proveedor>:<id>`). En ficheros sin id
   nativo habría que derivar una huella estable, con riesgo de colisiones entre compras idénticas
   en el mismo minuto.
4. El contrato EUR, la tolerancia `1e-12` y la conversión a céntimos son de Bitvavo
   (`src/lib/server/bitvavo/client.ts:158-232`, `src/db/repositories/bitvavo.ts:429-438`). Un
   bróker de acciones y ETF necesita su propio contrato (divisa, ISIN, impuestos, cambio).
5. Una sola comisión por Operación. Los impuestos (ITF, retención), el cambio de divisa y el
   spread no tienen campo. Interpretación. El tipo remoto podría conservarlos como texto.
6. Reglas por nombre: `isBitvavoBrokerAccount` (`src/domain/investment/calculations.ts:55-62`) y
   `src/db/repositories/bitvavo.ts:649`; 37 ficheros de `src/` mencionan Bitvavo (61 con `tests/`).

### ISIN

No hay resolución ISIN a Instrumento. `src/lib/server/morningstar.ts:18-41` usa el ISIN solo como
clave para pedir la serie de un fondo; `src/lib/server/market-search.ts` busca por texto en Yahoo y
no guarda ISIN. No existe columna `isin` en el catálogo, en `investment_trade_details` ni en
`RemoteOperation`. Los tres brókers identifican por ISIN o por ticker sin mercado y la ADR 0012
pide símbolo visible + mercado. Opciones (Interpretación):

- (a) columna `isin` en el catálogo y resolución ISIN a símbolo y mercado con un servicio externo
  (Yahoo, OpenFIGI, Morningstar), unas 300-500 líneas más tests y revisión de términos
  ([cotizaciones-gratuitas-2026-11-28](cotizaciones-gratuitas-2026-11-28.md));
- (b) pedir el símbolo y el mercado al usuario en la vista previa, sin red nueva pero con
  fricción por valor distinto;
- (c) crear el Instrumento con el ISIN como símbolo y mercado «desconocido»: rompe la regla de la
  ADR 0012.

Lo razonable es (b) como mínimo y (a) como mejora, con un mapa ISIN a Instrumento por usuario.

### Deriva con la issue

En `tests/fixtures/seed.json`, MyInvestor, Trade Republic y Revolut (y Revolut Ahorros, Trading
212, Openbank y Bitvavo) figuran como cuentas `kind: "cash"`; los `kind: "investment"` son
categorías como `Fondos Indexados`, `Acciones` o `Crypto`. La issue los trata como brókers.
Es un fixture de tests con datos sintéticos, no el estado real. Interpretación. La deriva puede
ser que estas entidades hacen de cuenta de efectivo y de inversión a la vez, y el glosario
(`GLOSSARY.md`, «Cuenta», «Instrumento») modela la cuenta de inversión como donde se tienen
instrumentos. La integración de Bitvavo acepta cualquier cuenta EUR no pasivo, no exige
`kind: 'investment'` (`src/lib/server/bitvavo/import.ts:152-160`). Hay que decidir si el import
reclasifica la cuenta, crea una de inversión nueva o admite Operaciones sobre una cuenta `cash`.
MyInvestor, además, separa cuenta de Efectivo y de Valores (el PDF de finanze muestra ambas).

### Comparativa de estrategias

| Estrategia                      | Líneas aproximadas                                                                               | Reutilización                                 | Riesgo                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------- |
| A. Una integración por entidad  | 4.000-5.000 por proveedor copiando; ~1.000 de refactor y 1.500-2.500 por proveedor generalizando | Alta, con duplicación                         | No hay API oficial de valores en ninguna; legal y credenciales                  |
| B. Común por agregador PSD2     | 1.500-2.500 más contrato                                                                         | Credenciales, auditoría, cursor               | OAuth y consentimiento, solo efectivo, cobertura sin confirmar, tercero de pago |
| C. Importación manual unificada | 1.200-1.800 de núcleo; +300-500 por adaptador CSV; PDF +600-1.000 por formato                    | Vista previa, confirmación, dedupe, auditoría | Identidad externa, ISIN, formatos que cambian, frecuencia manual                |

Interpretación. Son estimaciones por analogía con #189/#190/#191, no mediciones. B exigiría flujo
de consentimiento (el repo solo tiene credenciales pegadas por el usuario), renovación periódica y
callbacks públicos, para obtener efectivo y no Operaciones. C es la opción más barata y la de menor
dependencia legal. Además, la generalización de `RemoteOperation` y `external_id` (puntos 2-3) es
precondición de C y de A.

## Preguntas abiertas

1. ¿Existe el «Historial de operaciones» exportable de MyInvestor y qué campos trae? ¿Y los PDF de
   confirmación de órdenes de fondo y de ETF o acción?
2. ¿Qué formato real tiene el extracto de inversión de Revolut para un cliente en España y trae
   comisión e ISIN?
3. ¿Trae el CSV real de Trade Republic `price` y `transaction_id` en todas las filas relevantes y
   incluye el historial completo de clientes anteriores a abril de 2026? ¿Hay mercado de ejecución?
4. ¿Cuál es la ruta de menú y existe una página de ayuda oficial del CSV de Trade Republic?
5. ¿Dónde se guarda el ISIN y quién lo resuelve a símbolo y mercado? Requiere decisión de dominio
   o ADR. (La base ya no es pregunta: #622 implementó el Instrumento obligatorio de la ADR 0012.)
6. ¿Se soportan Operaciones en divisa distinta de EUR (ETF en USD, fondos)? Hoy el contrato de
   Bitvavo es solo EUR.
7. ¿La importación crea también el movimiento de efectivo contrapartida o solo la Operación?
8. ¿Qué hacer con comisión, impuestos y cambio de divisa, dado que hay un solo campo `fee`?
9. ¿Qué hacer con la cuenta `cash` del seed: reclasificar, crear una de inversión o permitir
   Operaciones sobre `cash`?
10. ¿Cobertura de MyInvestor y Trade Republic en agregadores concretos y estado de GoCardless?
    Sin fuente primaria; solo importa si se quisiera el efectivo.
11. Condiciones de uso de Revolut Securities Europe específicas para España y acceso automatizado.
12. ¿Interesa un conector opcional de Revolut X para cripto?

## Siguientes pasos

Issues que abrir (sin crearlas aún):

1. **Modelo y núcleo de importación manual de Operaciones.** Endpoint de subida, vista previa,
   confirmación, dedupe y UI en Datos, reutilizando el patrón de Bitvavo. Incluye generalizar
   `RemoteOperation` (`provider`, `currency`, `isin`) y dar espacio de nombres a `external_id`.
2. **Decisión de dominio y ADR: ISIN y divisa** de las Operaciones importadas (preguntas 5 a 8).
3. **Adaptador de Trade Republic (CSV «Transaktionsexport»).** Antes, conseguir un CSV real propio.
4. **Muestras reales de MyInvestor** y, con ellas, el adaptador o la decisión de descartarlo.
5. **Muestra real de Revolut** y adaptador del extracto de cuenta (formato por confirmar).
6. **Deriva del seed:** decidir el tipo de cuenta de las tres entidades y corregir `seed.json` o
   la issue #270.
7. Opcional: conector de Revolut X para cripto, solo si el usuario opera allí.

## Fuentes primarias

Consultadas el 2026-12-14. «Terceros» marca código o documentación que no es del proveedor.

**Trade Republic.**

- [Guía TPP v2.5](https://assets.traderepublic.com/assets/files/TPP_API_Guide_v2.pdf)
- [Contrato de cliente 07.06.02-1](https://assets.traderepublic.com/assets/files/CA_ES-en-es.pdf)
- Terceros: [pytr](https://github.com/pytr-org/pytr) ([README](https://github.com/pytr-org/pytr/blob/master/README.md),
  [#408](https://github.com/pytr-org/pytr/issues/408), [#303](https://github.com/pytr-org/pytr/issues/303),
  [#294](https://github.com/pytr-org/pytr/issues/294)); [Portfolio Performance](https://github.com/portfolio-performance/portfolio)
  (extractores CSV y PDF, fixtures, [hilo del foro](https://forum.portfolio-performance.info/t/import-trade-republic-csv-transaktionsexport/39126));
  [mobiflip](https://www.mobiflip.de/trade-republic-bekommt-neue-export-funktion-und-outbank-zieht-sofort-nach/);
  [DivvyDiary](https://divvydiary.com/en/blog/115); [Parqet](https://www.parqet.com/en/blog/trade-republic-neuer-autosync);
  [CoinTracking](https://www.cointracking.info/blog/cointracking-trade-republic-import);
  [Blockpit](https://intercom.help/blockpit/en/articles/15452549-how-to-import-data-via-trade-republic-csv-file);
  [Getquin](https://help.getquin.com/en/articles/14633614); [stockdeck#22](https://github.com/10eputzen/stockdeck/issues/22).

**Revolut.**

- [Open Banking: acceso global](https://developer.revolut.com/docs/guides/build-banking-apps/introduction-to-the-open-banking-api/global-customer-access-controls),
  [open-banking.yaml](https://developer.revolut.com/docs/api/open-banking.yaml),
  [get-accounts](https://developer.revolut.com/docs/api/open-banking/operations/get-accounts.md),
  [get-transactions](https://developer.revolut.com/docs/api/open-banking/operations/get-accounts-account-id-transactions.md)
- [Revolut X: especificación](https://developer.revolut.com/docs/api/revolut-x-crypto-exchange.yml),
  [get-private-trades](https://developer.revolut.com/docs/api/revolut-x-crypto-exchange/operations/get-private-trades.md),
  [ayuda de la API](https://help.revolut.com/help/wealth/cryptocurrencies/crypto-exchange/api-trading/question-what-api-does-revolut-x-provide/)
- Términos: [personales ES v3.8.0](https://cdn.revolut.com/terms_and_conditions/pdf/personal_terms_ee75e5ef_3.8.0_1780309690_en.pdf),
  [inversión](https://cdn.revolut.com/terms_and_conditions/pdf/trading_terms_and_conditions_b20dbdb2_1.0.0_1785934489_en.pdf),
  [Revolut X](https://cdn.revolut.com/terms_and_conditions/pdf/crypto_exchange_terms_and_conditions_40041ece_1.0.2_1787155438_en.pdf)
- [Ayuda es-ES de extractos de inversión (Wayback 2025-06-17)](http://web.archive.org/web/20250617094113/https://help.revolut.com/es-ES/help/wealth/stocks/getting-started-with-trading/managing-your-trading-account/trading-statements/accessing-my-trading-statements-and-reports/)
- Terceros: [Export-To-Ghostfolio](https://raw.githubusercontent.com/dickwolff/Export-To-Ghostfolio/main/samples/revolut-invest-export.csv),
  [cgt-calc](https://raw.githubusercontent.com/cgt-calc/capital-gains-calculator/main/docs/brokers/revolut.md),
  [DeclaRenta](https://raw.githubusercontent.com/GeiserX/DeclaRenta/main/src/parsers/revolut.ts),
  [Portfolio Performance c304ef7](https://github.com/portfolio-performance/portfolio/commit/c304ef7160cf30b5ff3b05f14205009cb4943ee8)

**MyInvestor.**

- [Normativa PSD2](https://myinvestor.es/legal/normativa-psd2),
  [Guía TPP v1.8.5 (Redsys)](https://hub-i.redsys.es:16443/psd2-doc/DOC_TPP_v.1.8.5_MYI_vIngles.pdf),
  [Contrato marco](https://cdn.myinvestor.es/public/legal/contrato_marco_myinvestor.pdf),
  [Aviso legal](https://myinvestor.es/legal/aviso-legal),
  [Ayuda de fiscalidad](https://myinvestor.es/ayuda/preguntas-frecuentes/fiscalidad/)
- Terceros: [finanze](https://github.com/finanze/finanze),
  [myinvestor-cli](https://github.com/jenarvaezg/myinvestor-cli),
  [Rumbo](https://github.com/danidm98/rumbo), [QCapital](https://qcap.es/brokers/myinvestor)

**Normativa y vías comunes.**

- [Directiva (UE) 2015/2366 (EBA)](https://www.eba.europa.eu/sites/default/files/documents/10180/2240752/982860ff-e956-4a8d-88dc-1ede5516ff70/CELEX_32015L2366_EN_TXT.pdf),
  [BOE: RDL 19/2018](https://www.boe.es/buscar/act.php?id=BOE-A-2018-16036),
  [BaFin: registro de AISP](https://www.bafin.de/EN/unternehmen-maerkte/erlaubnis-registrierung/zahlungsdienste-zahlungsinstitute/zahlungsdienste-zahlungsinstitute_en.html)
- FiDA: [anexo COM(2026) 710](https://www.dirittobancario.it/wp-content/uploads/2026/11/COM_2026_710_1_annexe_EN.pdf),
  [Consejo ST-15343-2026-ADD-1](https://data.consilium.europa.eu/doc/document/ST-15343-2026-ADD-1/en/pdf),
  [GDV](https://www.gdv.de/gdv-en/media/european-commission-announces-withdrawal-of-fida-proposal-217676)
- Agregadores: [Enable Banking, términos](https://enablebanking.com/terms),
  [cuentas vinculadas](https://enablebanking.com/docs/api/linked-accounts/),
  [mercado DE](https://enablebanking.com/docs/markets/de/), [mercado ES](https://enablebanking.com/docs/markets/es/),
  [GoCardless](https://bankaccountdata.gocardless.com/new-signups-disabled)
- Formatos de referencia: [Ghostfolio](https://github.com/ghostfolio/ghostfolio/blob/main/libs/common/src/lib/dtos/create-order.dto.ts),
  [Portfolio Performance `FieldCode`](https://github.com/portfolio-performance/portfolio/blob/master/name.abuchen.portfolio/src/name/abuchen/portfolio/datatransfer/csv/FieldCode.java)

El Reglamento Delegado (UE) 2022/2360 y el texto de PSD2 en EUR-Lex no se pudieron reabrir
(EUR-Lex bloquea peticiones automáticas); se citan por las fuentes de arriba.
