# Effect de punta a punta, con el runtime solo en los bordes del framework

Al principio Effect entró solo en las integraciones de servidor con proveedores externos, con
Bitvavo como piloto, detrás de una frontera `Promise`: ningún tipo `Effect` salía del módulo. El
piloto dejó claro que timeout, reintento, errores tipados y validación se escriben una vez y se
componen, pero la frontera `Promise` obligaba a cada llamador a volver a manejar errores sin tipo.
Mientras convivieran las dos formas, cada módulo migrado pagaba el traductor y ninguno ganaba la
garantía completa.

Decidimos usar Effect v4 en todo el código con efectos, sin frontera `Promise` entre módulos: las
funciones devuelven `Effect<A, E, R>`, los errores son `Data.TaggedError` y las dependencias entran
por servicios. Esto cubre servidor, cliente, stores, composables y acceso a datos. Algo tiene que
ejecutar el programa: hay un runtime por lado y `runPromise`/`runFork` solo aparece en los bordes
del framework (endpoints y middleware de Astro; manejadores de eventos de Vue y acciones de Pinia;
tests). `src/domain/**` y cualquier función pura y síncrona se quedan puras: envolverlas en
`Effect.succeed` es ruido, no migración.

Descartamos mantener la frontera `Promise` (el coste de traducir en cada llamador no desaparece) y
dejar el cliente fuera (es donde vive la cola de sincronización, la que más gana con errores
tipados y concurrencia explícita).

El riesgo era el bundle del cliente. El presupuesto fue no crecer más de 10 KB gzip en el JS que
carga la página; medido sobre el mismo método antes y después, el crecimiento quedó en +9,71 KB
gzip, y solo se alcanzó al sustituir zod por Effect Schema en los esquemas compartidos con el
cliente (zod sigue solo en código de servidor) y al montar el runtime del cliente con
`provideService` en vez de `ManagedRuntime` + `Layer`.
