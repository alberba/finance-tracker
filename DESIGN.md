# finanzas. — Style Reference

> neón de garaje: taller a oscuras, una lámpara naranja sobre el banco

**Theme:** dark por defecto, con cuatro temas seleccionables (oscuro suave, oscuro fuerte, claro hueso y claro melocotón), que se eligen en Configuración › Preferencias.

Fuente: canvas «Dashboard · nueva dirección» (páginas 3 App, 4 Páginas · oscuro, 6–8 alternativas; Objetivos excluido). Las medidas salen del markup de los artboards; los roles y recomendaciones son interpretación. Los ejemplos HTML son reconstrucciones. Las decisiones de la página **10 · Sistema · decisiones** del canvas están todas resueltas.

finanzas. se lee como un taller a oscuras: un fondo carbón cálido (#1B1A18) que nunca llega a negro, paneles un tono más claros separados por filetes de 1px, y un único naranja (#E8703F) que hace de lámpara: marca la acción principal, la sección activa y la línea del gráfico. Las cifras son las protagonistas y van en Unbounded, una display ancha y geométrica con tracking negativo que hace que un saldo pese como un titular; todo lo demás va en Manrope, compacta y legible. Las formas son blandas (pastillas de 999px, tarjetas de 22px) pero el tono es de informe financiero: colores de ganancia y pérdida apagados, barras neutras, nada que parezca un juego. El movimiento es corto y con freno: los bloques suben 14px al entrar, escalonados 70ms, y las hojas llegan desde abajo.

## Tokens — Colores

Valores del tema por defecto (oscuro suave). Los otros tres temas redefinen los mismos tokens: ver **Temas**.

| Name               | Value                 | Token                                               | Role                                                                                                      |
| ------------------ | --------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Carbón             | `#1B1A18`             | `--color-bg`                                        | Lienzo de la página y del área principal                                                                  |
| Carbón hondo       | `#171614`             | `--color-side`                                      | Fondo de la barra lateral, un paso más oscuro que el lienzo                                               |
| Filete lateral     | `#2B2926`             | `--color-side-line`                                 | Borde derecho de la barra lateral                                                                         |
| Panel              | `#232220`             | `--color-panel`                                     | Superficie de tarjetas, popovers, hojas y paneles laterales                                               |
| Panel 2            | `#2C2B28`             | `--color-panel2`                                    | Superficie hundida: pistas de segmentado, tickers, item de nav activo, tiles rellenos                     |
| Filete             | `#33312E`             | `--color-line`                                      | Borde de tarjeta, separador de fila, pista de barra de progreso                                           |
| Rejilla            | `#3A3834`             | `--color-grid`                                      | Líneas de rejilla de gráficos                                                                             |
| Filete de control  | `#47443F`             | `--color-ctrl-line`                                 | Borde de chips, búsqueda y campos                                                                         |
| Hueso              | `#E6E1D7`             | `--color-text`                                      | Texto principal                                                                                           |
| Hueso suave        | `#C4BEB3`             | `--color-soft`                                      | Lede, texto de chip en reposo, texto de la barra lateral                                                  |
| Gris piedra        | `#9B958A`             | `--color-muted`                                     | Etiquetas, metadatos, notas, ejes                                                                         |
| Gris tenue         | `#969186`             | `--color-faint`                                     | Lo menos importante: pies de nota, línea de plan discontinua                                              |
| Lámpara            | `#E8703F`             | `--color-accent`                                    | Acción principal, sección activa, línea de gráfico, foco, punto de la marca. El único color con intención |
| Sobre lámpara      | `#1B1A18`             | `--color-on-accent`                                 | Texto sobre `--color-accent`                                                                              |
| Lámpara como texto | `#E8703F`             | `--color-accent-text`                               | El acento cuando es texto (enlace, nav activo); en los temas claros se oscurece para contrastar           |
| Verde salvia       | `#86CFA5`             | `--color-gain`                                      | Ganancias y deltas positivos: en texto, o al 8 % como fondo de la pastilla de delta del inicio            |
| Rosa arcilla       | `#E99383`             | `--color-loss`                                      | Pérdidas, deltas negativos, acciones destructivas                                                         |
| Lila               | `#ABA0E6`             | `--color-lilac`                                     | Serie secundaria de gráficos y reparto (inversión)                                                        |
| Lila 2             | `#867BCB`             | `--color-lilac2`                                    | Segundo tono de la serie lila                                                                             |
| Lila 3             | `#625AA0`             | `--color-lilac3`                                    | Tercer tono de la serie lila                                                                              |
| Melocotón          | `#E8B79C`             | `--color-peach`                                     | Serie cálida secundaria, tono suave del acento en repartos                                                |
| Barra neutra       | `#6F6A62`             | `--color-neutral-bar`                               | Relleno de barras de progreso y mini-barras: el dato sin juicio                                           |
| Nav activo         | `#2C2B28` / `#E8703F` | `--color-nav-active-bg` / `--color-nav-active-text` | Fondo y texto del item de nav de la sección actual                                                        |
| Selección          | `#E6E1D7` / `#1B1A18` | `--color-sel-bg` / `--color-sel-text`               | Chip o segmento elegido: se invierte                                                                      |

## Temas

El usuario elige el tema en Configuración › Preferencias o en la puesta en marcha y se aplica al momento. Se guarda en el usuario (`user_settings.theme`), así que sus otros dispositivos lo siguen al cargar sus datos; el dispositivo guarda además una copia (`localStorage`, clave `neon-theme`) que el script previo al primer pintado aplica sin parpadeo. `oscuro-suave` es el por defecto y `claro-melocoton` el que se aplica si el sistema pide modo claro y no hay elección. Todos comparten tipografía, formas y movimiento: solo cambian los tokens de color, la opacidad del área y la sombra. Los temas claros usan `--color-accent-text` para todo acento que sea texto, porque el naranja de relleno no alcanza 4.5:1 sobre fondo claro.

| Token                     | Oscuro suave                  | Oscuro fuerte                  | Claro hueso                       | Claro melocotón                    |
| ------------------------- | ----------------------------- | ------------------------------ | --------------------------------- | ---------------------------------- |
| `--color-bg`              | `#1B1A18`                     | `#121110`                      | `#F1EEE8`                         | `#F7EBE2`                          |
| `--color-side`            | `#171614`                     | `#0B0A09`                      | `#F1EEE8`                         | `#F7EBE2`                          |
| `--color-side-line`       | `#2B2926`                     | `#2A2825`                      | `#E2DDD3`                         | `#EBD8CB`                          |
| `--color-panel`           | `#232220`                     | `#1C1B19`                      | `#FFFFFF`                         | `#FFFDFB`                          |
| `--color-panel2`          | `#2C2B28`                     | `#262421`                      | `#F5F2EC`                         | `#FBF1EA`                          |
| `--color-line`            | `#33312E`                     | `#2C2A26`                      | `#ECE7DF`                         | `#F1E2D7`                          |
| `--color-grid`            | `#3A3834`                     | `#2F2D29`                      | `#E6E1D8`                         | `#EDDDD1`                          |
| `--color-ctrl-line`       | `#47443F`                     | `#3A3833`                      | `#D6D0C5`                         | `#E3CDBF`                          |
| `--color-text`            | `#E6E1D7`                     | `#F2EEE6`                      | `#1C1B19`                         | `#2A1A12`                          |
| `--color-soft`            | `#C4BEB3`                     | `#CFCAC0`                      | `#3F3C37`                         | `#4D3A30`                          |
| `--color-muted`           | `#9B958A`                     | `#A39E94`                      | `#6B665D`                         | `#7A6458`                          |
| `--color-faint`           | `#969186`                     | `#8F8A80`                      | `#716C63`                         | `#7D675C`                          |
| `--color-accent`          | `#E8703F`                     | `#FF5A1F`                      | `#E8703F`                         | `#F0652B`                          |
| `--color-on-accent`       | `#1B1A18`                     | `#121110`                      | `#1C1B19`                         | `#2A1A12`                          |
| `--color-accent-text`     | `#E8703F`                     | `#FF5A1F`                      | `#A8431A`                         | `#A8401A`                          |
| `--color-gain`            | `#86CFA5`                     | `#6EDC9F`                      | `#1F7A4C`                         | `#1E7A4E`                          |
| `--color-loss`            | `#E99383`                     | `#FF8875`                      | `#B8392A`                         | `#B8392A`                          |
| `--color-lilac`           | `#ABA0E6`                     | `#B7A3FF`                      | `#6A5BC4`                         | `#6A5BC4`                          |
| `--color-lilac2`          | `#867BCB`                     | `#8C76F0`                      | `#9C91DC`                         | `#A196E0`                          |
| `--color-lilac3`          | `#625AA0`                     | `#5E4BB8`                      | `#4C3F99`                         | `#4C3F99`                          |
| `--color-peach`           | `#E8B79C`                     | `#FFB896`                      | `#F2BC9C`                         | `#F7BC98`                          |
| `--color-neutral-bar`     | `#6F6A62`                     | `#8C877E`                      | `#C9C3B8`                         | `#D9C4B6`                          |
| `--color-nav-active-bg`   | `#2C2B28`                     | `#FF5A1F`                      | `#FBE1D3`                         | `#F0652B`                          |
| `--color-nav-active-text` | `#E8703F`                     | `#121110`                      | `#8E3510`                         | `#2A1A12`                          |
| `--color-sel-bg`          | `#E6E1D7`                     | `#F2EEE6`                      | `#FBE1D3`                         | `#FFE0CE`                          |
| `--color-sel-text`        | `#1B1A18`                     | `#121110`                      | `#8E3510`                         | `#8E3510`                          |
| `--color-sel-border`      | `#E6E1D7`                     | `#F2EEE6`                      | `#F2C2A8`                         | `#F7C3A6`                          |
| `--area-opacity`          | `0.12`                        | `0.14`                         | `0.16`                            | `0.18`                             |
| `--shadow-float`          | `0 24px 60px rgba(0,0,0,0.5)` | `0 24px 60px rgba(0,0,0,0.55)` | `0 20px 50px rgba(60,40,20,0.14)` | `0 22px 50px rgba(140,70,30,0.16)` |

Oscuro fuerte es la variante de alto contraste: el nav activo y la caja de alta rápida se rellenan de naranja con texto carbón.

Todo texto de la tabla alcanza 4.5:1 (AA) sobre el lienzo, la barra lateral, el panel y el panel hundido de su tema; `tests/unit/styles-guards.test.ts` lo comprueba. Por eso `--color-faint` es un paso más claro (oscuros) o más oscuro (claros) que en las primeras versiones del canvas.

## Tokens — Tipografía

### Unbounded — display ancha para títulos de página y todas las cifras. Geométrica, de caja ancha, con tracking negativo creciente con el tamaño (-0.02em en cifras de bloque, -0.03em en títulos, -0.035/-0.04em en cifras grandes). Pesos 600 para cifras, 700 para títulos, botón primario y cifra protagonista, 800 solo para la marca. · `--font-display`

- **Substitute:** Lexend
- **Weights:** 600, 700, 800
- **Sizes:** 13px (solo en los meses de «El año»), 14px, 15px, 16px, 17px, 18px, 20px, 22px, 24px, 30px, 32px, 38px, 40px, 44px, 56px
- **Line height:** 1.00, 1.05, 1.10, 1.15, 1.20
- **Letter spacing:** -0.04em a 34–44px, -0.035em en la cifra protagonista, -0.03em en títulos y marca, -0.02em en cifras de bloque, normal en cifras de fila y botones
- **OpenType features:** `"tnum"` (`font-variant-numeric: tabular-nums`)
- **Role:** display ancha para títulos de página y todas las cifras.

### Manrope — sans de texto para todo lo que no es título de página ni cifra: lede, etiquetas, títulos de bloque, nav, chips, campos, botones de texto. Trabaja en pesos altos: 700 para texto de fila, 800 para títulos de bloque, etiquetas en mayúsculas, chips y deltas; 400 solo en párrafos. · `--font-sans`

- **Substitute:** Plus Jakarta Sans
- **Weights:** 400, 600, 700, 800
- **Sizes:** 11px, 12px, 13px, 14px, 15px, 16px, 18px
- **Line height:** 1.30, 1.45
- **Letter spacing:** 0.08em en etiquetas en mayúsculas, normal en el resto
- **Role:** texto, etiquetas y controles.

### Mono del sistema — solo para tickers de inversión (`VWCE`, `IWDA`). · `--font-mono`

- **Stack:** `ui-monospace, 'SF Mono', Menlo, monospace`
- **Weights:** 700
- **Sizes:** 13px
- **Letter spacing:** 0.04em

### Type Scale

| Role               | Family    | Weight   | Size                                     | Line Height | Letter Spacing | Token                 |
| ------------------ | --------- | -------- | ---------------------------------------- | ----------- | -------------- | --------------------- |
| marca              | Unbounded | 800      | 24px (móvil 20px)                        | —           | -0.03em        | `--text-brand`        |
| h1                 | Unbounded | 700      | `clamp(30px, 3.2cqi, 44px)` (móvil 30px) | 1.1         | -0.03em        | `--text-h1`           |
| h1-detalle         | Unbounded | 700      | 22px                                     | 1.15        | -0.03em        | `--text-h1-detail`    |
| lede               | Manrope   | 400      | 16px (móvil 15px)                        | 1.45        | —              | `--text-lede`         |
| título de bloque   | Manrope   | 800      | 18px                                     | 1.45        | —              | `--text-block-title`  |
| título de tarjeta  | Manrope   | 800      | 22px en escritorio (móvil: 18px)         | 1.2         | —              | `--text-card-title`   |
| etiqueta           | Manrope   | 800      | 12px, mayúsculas                         | 1.45        | 0.08em         | `--text-label`        |
| cuerpo             | Manrope   | 400      | 16px                                     | 1.45        | —              | `--text-body`         |
| texto de fila      | Manrope   | 700      | 16px (15px en listas densas)             | 1.45        | —              | `--text-row`          |
| nota               | Manrope   | 400      | 14px                                     | 1.45        | —              | `--text-note`         |
| meta               | Manrope   | 400      | 13px                                     | 1.45        | —              | `--text-meta`         |
| delta              | Manrope   | 800      | 14px                                     | 1.45        | —              | `--text-delta`        |
| nav móvil          | Manrope   | 700–800  | 12px                                     | —           | —              | `--text-tab`          |
| cifra de fila      | Unbounded | 600      | 16px (15–17px)                           | 1.2         | normal         | `--text-figure-row`   |
| cifra de bloque    | Unbounded | 600      | 20–22px                                  | 1.2         | -0.02em        | `--text-figure-block` |
| cifra principal    | Unbounded | 600      | `clamp(34px, 3.4cqi, 44px)`              | 1           | -0.04em        | `--text-figure-lg`    |
| cifra protagonista | Unbounded | 700      | 56px (móvil 52px)                        | 1.05        | -0.035em       | `--text-figure-hero`  |
| céntimos           | (hereda)  | (hereda) | 0.42em                                   | —           | -0.02em        | `--text-cents`        |

## Tokens — Espaciado y formas

**Base unit:** 4px. Todo padding, gap, margen y separación es un múltiplo de 4 y sale de un token.

**Density:** comfortable; botones y campos a 44px o más, chips y segmentos compactos a 36–38px

### Spacing Scale

Un token por **relación**, no por tamaño. Se elige preguntando qué son dos elementos el uno del otro, nunca cuántos píxeles faltan. Utilidades: `gap-bond`, `p-card`, `px-gutter`, `-mx-sibling`…

| Token               | Valor     | Relación (Gestalt)                                                        | Ejemplos                                                                  |
| ------------------- | --------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `--spacing-bond`    | 4px       | Partes de un mismo dato: se leen como una cosa (proximidad máxima)        | título y subtítulo de fila, cifra y su delta debajo, pista y segmento     |
| `--spacing-item`    | 8px       | Piezas de un mismo elemento                                               | icono y texto, etiqueta y campo, chips de un filtro, relleno de una fila  |
| `--spacing-sibling` | 12px      | Iguales en una serie (similitud)                                          | icono circular y texto de fila, columnas de una tabla, botones de un pie  |
| `--spacing-group`   | 16px      | Grupos distintos dentro de un contenedor; relleno de tarjeta estrecha     | título de tarjeta y contenido, campos de una hoja móvil, relleno de campo |
| `--spacing-card`    | 24px      | Tarjetas hermanas, y el relleno que hace de una tarjeta una región común  | hueco de la rejilla, relleno de tarjeta y de panel, cabecera y contenido  |
| `--spacing-region`  | 32px      | Zonas que no se leen juntas                                               | bloques de la barra lateral, resumen y leyenda                            |
| `--spacing-page`    | 40px      | El borde de la página                                                     | pie de la página, columnas de la cabecera de Inversión                    |
| `--spacing-gutter`  | 16 / 40px | Margen lateral y superior de la página: `group` en móvil, `page` en marco | `main`, la franja de demo, lo que sangra hasta el borde (`-mx-gutter`)    |

**Anidación.** Al entrar en un contenedor los pasos solo bajan o se repiten:

1. El hueco entre los hijos no supera el relleno del contenedor que los encierra (`p-card` admite `gap-card` o menos; una tarjeta estrecha, con `p-group`, baja a `gap-group`).
2. Un grupo sin caja propia separa sus piezas menos de lo que él se separa de sus vecinos. Si dentro y fuera miden lo mismo, el grupo no se ve.
3. Una etiqueta queda más cerca de lo que nombra que de lo que tiene encima.
4. Un margen negativo lleva el mismo token que el relleno que cancela (`-mx-sibling` con `px-sibling`), para que el texto siga la misma línea (continuidad).
5. La misma relación lleva el mismo token en todas las pantallas (similitud): todas las tarjetas, `p-card`; todas las rejillas de tarjetas, `gap-card`.

**Fuera de la escala.** Los pasos numéricos, desde 40px, reservan el sitio de un control superpuesto (`pe-12` con un icono dentro del campo, `inset-e-24` junto al botón de reportes). `px` solapa un filete. `em` separa cifras según su tipografía. La posición de una flecha o un punto es geometría. Los tamaños (alto de fila, de control, radios) no son espaciado. `tests/unit/styles-guards.test.ts` falla con cualquier otro valor.

Dos clases de la misma propiedad en un elemento no se corrigen entre sí: gana el orden de la hoja, no el de la clase. Un componente base que admite otro espaciado lo recibe como variante.

### Border Radius

| Element                                     | Value |
| ------------------------------------------- | ----- |
| botones, chips, segmentados, barras, badges | 999px |
| tarjetas                                    | 22px  |
| popovers y flotantes                        | 20px  |
| tile relleno                                | 18px  |
| campos, item de nav, tile de categoría      | 14px  |
| caja de icono, ticker, badge de mes         | 8px   |
| hoja inferior (arriba)                      | 28px  |
| icono circular, avatar, punto               | 50%   |

### Layout

- **Page max-width:** 1640px
- **Desktop zoom:** los tamaños están pensados para el ancho completo (barra lateral y página de 1640px, unos 1920px). Por debajo, el diseño entero se aleja como el zoom del navegador (`zoom: --ui-zoom` en la raíz, ≈ ancho / 1920): 0.72 desde 981px, 0.78 desde 1440px, 0.85 desde 1600px, 0.92 desde 1760px y 1 desde 1920px; el móvil queda a 1. Como el zoom también encoge las unidades de ventana, una caja de alto completo usa `--ui-dvh` en vez de `100dvh`.
- **Sidebar:** 236px, `padding: --spacing-region --spacing-group`, `gap: --spacing-region`
- **Main padding:** `--spacing-gutter` arriba y a los lados, `--spacing-page` abajo (en móvil, 104px: la barra flotante y su aire)
- **Card grid gap:** `--spacing-card`
- **Card padding:** `--spacing-card` (tarjeta estrecha `--spacing-group`)
- **Row height:** 64px
- **Control height:** 44px

## Components

### Botón primario

**Role:** la acción principal de la pantalla

Fondo `--color-accent`, texto `--color-on-accent`, Unbounded 700 a 14px, `border-radius: 999px`, `min-height: 44px`, `padding: 0 24px`, sin borde. Uno por vista; en la hoja de alta ocupa todo el ancho.

### Botón secundario

**Role:** acciones que acompañan a la principal (Editar, Descartar, Cancelar, Limpiar filtros)

Texto subrayado, sin fondo ni borde: Manrope 800 a 14px, `color: --color-text`, `text-decoration: underline; text-underline-offset: 4px`, `min-height: 44px; padding: 0 16px; border-radius: 999px` (el radio solo se ve en el anillo de foco). Junto al primario, el secundario no compite: se lee como enlace.

### Botón de mantener pulsado

**Role:** borrar todo de golpe («Empezar de cero»); para lo demás basta el secundario en `--color-loss`

Pastilla de 44px con filete de 1px y texto en `--color-loss`, Manrope 800 a 14px, a todo el ancho del diálogo, con «Cancelar» debajo. Mantenido 1,8s con el puntero, Intro o Espacio, se llena desde el inicio con `--color-loss` al 25 % y actúa; si se suelta antes, se vacía y no pasa nada.

### Botón de icono

**Role:** acción sin etiqueta (cerrar, atrás, más)

Círculo de 44px (`border-radius: 50%`), `1px solid --color-ctrl-line` o fondo `--color-panel2`, icono de 20px. Lleva `aria-label`.

### Botón circular de acción

**Role:** acción rápida de una sola palabra en una vista de detalle (Comprar, Vender)

Círculo (`border-radius: 50%`) solo con icono, sin texto: 64px en móvil, bajo la cifra de la vista, y 44px en escritorio, junto a la cabecera de la lista. Los iconos son los de la fila de movimientos (flecha abajo compra, flecha arriba vende). Lleva `aria-label` con la palabra («Comprar»). La acción principal de la vista va con fondo `--color-accent` e icono `--color-on-accent`; la otra, con fondo `--color-panel2` e icono `--color-text`. Sigue valiendo una acción principal por vista.

### FAB

**Role:** «Apuntar» en móvil

Círculo de 64px con fondo `--color-accent` y el icono «+» de 28px en `--color-on-accent` (`stroke-width: 2.25`), sin texto; su nombre accesible es «Apuntar». Va a la derecha de la cápsula de la barra inferior, a su misma altura y separado 8px, con su misma sombra. Tampoco crece con el tamaño de letra. Pulsado, `scale(0.94)`. La hoja de alta crece desde él (ver **Alta desde «Apuntar» en móvil**).

Está en todas las secciones. Una pantalla que acopla su propia barra de acción abajo («Aplicar», «Guardar» en Presupuesto) la sustituye: el FAB se oculta mientras esa barra está en pantalla.

### Item de nav lateral

**Role:** navegación entre secciones en escritorio

`min-height: 46px; padding: 0 16px; gap: 12px; border-radius: 14px`, Manrope 15px, peso 600 en reposo y 700 activo, icono de 20px. Activo: fondo `--color-nav-active-bg`, texto `--color-nav-active-text`, `aria-current="page"`.

### Barra inferior móvil

**Role:** navegación de secciones en móvil

Cápsula flotante de 64px de alto, a 12px de los lados y 16px del borde inferior, con fondo `--color-panel`, borde `--color-line`, radio completo y sombra `0 10px 24px oklch(0% 0 none / 0.35)`. Lleva las cuatro entradas (tres secciones y «Más») como iconos de 22px dentro de una píldora de 52×40px, repartidos a partes iguales; el nombre de cada sección va solo para lectores de pantalla. En reposo, icono `--color-muted`; el activo va en `--color-text` con `aria-current="page"` y su píldora se pinta con `color-mix(in oklch, var(--color-accent) 24%, transparent)`. Esa píldora es una sola marca que se desliza al ítem activo al cambiar de sección (`translate` en 420ms, `cubic-bezier(0.32, 0.72, 0, 1)`), mientras el icono pasa a `--color-text`; sin ítem activo (Mis reportes) se desvanece, y sin movimiento cambia de sitio en el acto. Los ítems se pulsan con `scale(0.97)`. La cápsula deja a su derecha el hueco del FAB; cuando el FAB se oculta, ocupa todo el ancho. Sus medidas no crecen con el tamaño de letra, para que las cuatro entradas quepan a 320px.

La hoja «Más» dice el estado de la sincronización bajo su título solo si queda algo sin enviar o si ha fallado; en escritorio va siempre bajo el correo, con las mismas palabras (`src/lib/sync-status.ts`).

### Barra superior móvil

**Role:** marca y acciones; cede el sitio a la cifra al desplazar

Alto de 64px, `padding: 0 8px 0 16px` (la marca, en la línea del contenido), fondo `--color-bg`. Marca `finanzas.` a la izquierda y, a la derecha, botones circulares de 48px sin fondo, que no crecen con el tamaño de letra para caber a 320px: confirmar pendientes (con un contador de 18px en `--color-accent` cuando hay pendientes) y buscar. Pasados 120px de scroll, la barra pasa a `--color-panel`, la marca sube 6px y se desvanece, y en su lugar entra «Te quedan» con la cifra en Unbounded 600; vuelve al subir. Ambos cambios son de `opacity` y `transform` en 200ms con `--ease-out`.

Una sección puede poner su título en el sitio de la marca (Patrimonio: «Patrimonio» en Unbounded 700, 30px, `tracking -0.03em`, en su portada; menor solo si no cabe junto a los botones, nunca cortado): la marca se oculta mientras esté y el contenido no lo repite, aunque conserva el encabezado para lectores de pantalla y foco.

La barra de estado, la de gestos y el marco del dispositivo que dibujan los artboards son del lienzo, no del producto: no se construyen. El color de la barra de estado del teléfono (`theme-color`) es el `--color-bg` del tema aplicado, no el del sistema. Al abrir la app instalada, Android muestra el icono sobre el `background_color` del manifest, que es el fondo del propio icono (`#1B1A18`) para que no se vea el recuadro; es uno solo para los cuatro temas.

### Aviso con deshacer

**Role:** confirmar lo hecho y ofrecer revertirlo

Caja de 52px de alto como mínimo, radio 14px, fondo `--color-text` y texto `--color-bg` (invertido), a 16px de los bordes laterales y a 96px del inferior (16px por encima de la barra), con `box-shadow: 0 12px 30px -10px oklch(0% 0 none / 0.6)`. Texto de 15px, peso 700; a la derecha, «Deshacer» como botón de texto de 44px de alto mínimo, peso 800, en `--color-bg` y subrayado como el **Botón secundario**. Dura 10s, que no corren mientras tenga el foco o el puntero encima y vuelven a empezar al soltarlo; se va al entrar en selección, porque taparía su barra. Entra desde 16px por debajo con `opacity` y `transform` en 260ms y sale por el mismo sitio 8px más abajo.

### Franja de aviso

**Role:** un estado de toda la app, encima del contenido (modo demo, sesión caducada, cambios que no se guardaron)

De borde a borde del contenido, fondo `--color-panel` y filete inferior de `1px solid --color-line`. Texto de 14px en `--color-soft` a la izquierda y una sola acción a la derecha, con el estilo del botón secundario. La de sesión caducada queda fija al desplazar (en móvil, bajo la barra superior), porque lo que se edite mientras tanto solo está en el dispositivo. También queda fija la de cambios rechazados, hasta pulsar «Cerrar»: dice cuántos y nombra tres como mucho («No se han guardado 7 movimientos: uno, dos, tres y 4 más.»).

### Tarjeta

**Role:** contenedor de cada bloque de contenido

Fondo `--color-panel`, `1px solid --color-line`, `border-radius: 22px`, `padding: 24px` (tarjeta estrecha, por container query, `16px`), `gap: 16px`, sin sombra. Título arriba (`--text-card-title`, 22px, en escritorio; título de bloque de 18px en móvil), contenido debajo.

### Popover

**Role:** lista corta flotante («Por confirmar», selector de rango)

Fondo `--color-panel`, `1px solid --color-line`, `border-radius: 20px`, `padding: 16px`, `box-shadow: var(--shadow-float)`, `width: min(340px, calc(100cqi - 24px))`; un menú de acciones (el «⋯» de una aclaración) se ciñe a sus botones, con `padding: 8px`. Entra con `anim-pop`.

### Popover junto a una fila

**Role:** detalle de una fila de una lista en escritorio: una categoría de «Por categoría» en Presupuesto y una cuenta de «Lo que tienes» en Patrimonio

Mismo fondo, borde, radio y sombra que el **Popover**, `width: min(404px, 100% - 24px)`, `padding: 24px 24px 16px`. Arriba, el nombre (Manrope 800 18px), con su grupo encima en 13px muted si lo tiene, y el botón de cerrar redondo de 36px. Debajo, el mismo contenido que la hoja del móvil. Se coloca pasado el borde final de la tarjeta de la fila, 16px fuera, y 20px por encima de la fila, con una flecha de 12px que apunta al centro de la fila. Si no cabe después, va antes de la tarjeta con la flecha al otro lado. En una página estrecha se queda pegado al borde final, encima de la lista. Nunca se sale de la sección por abajo, y si la fila está cerca del borde de la ventana, la página se desplaza para enseñarlo entero. No lleva velo: la lista sigue a la vista y se puede usar. Otra fila lo lleva hasta ella con un deslizamiento de 200ms, sin volver a entrar. La misma fila, Escape, el botón de cerrar o pulsar fuera lo cierran, y el foco vuelve a la fila. Entra con `anim-pop-side`. Su gráfica no se anima al abrir. En móvil, el mismo detalle va en una hoja inferior (**Panel de detalle**).

### Selector de periodo

**Role:** tramo que dibujan las gráficas del inicio (Patrimonio, Inversiones) y, con el suyo propio, la portada de Inversión en escritorio (`NeonRangePicker`)

Va dentro del título: «Dashboard · último año ▾». Tras el título, un punto medio `--color-muted` y el periodo en `--color-accent-text`, Manrope 800 26px como el título, subrayado de 2px en `--color-ctrl-line` (en `currentColor` al pasar el ratón o con el panel abierto) y un chevron que gira al abrir. No es un `<select>`: abre un panel propio (**Popover**, `role="dialog"`, `width: min(24rem, 100vw - 32px)`, alineado al inicio del título). Arriba, los atajos «Último mes / Últimos 3 meses / Últimos 6 meses / Último año», cada uno con su tramo a la derecha en `--color-muted` («may – nov 2026»); el elegido lleva fondo `--color-panel2` y un punto `--color-accent`. Debajo, tras un filete, el campo «Desde» admite un mes y un año (MM/AAAA) o un año (AAAA, desde enero). «Aplicar» actualiza los gráficos hasta el último mes del año contable que muestra el Dashboard. En rangos que cruzan años, las fechas de los gráficos incluyen el año y el eje muestra menos etiquetas; con un atajo, el eje lo abrevia («ene 27»). Al abrir, el foco va al atajo elegido o al campo «Desde» si el rango es personalizado. Aplicar o Escape cierran y devuelven el foco al título, y pulsar fuera cierra el panel. Por defecto, «Último año». Los puntos son mensuales y los atajos cruzan el año: «Último año» son los últimos doce meses (trece puntos, de enero a enero), no lo que va de año. Quien tiene menos meses de datos ve la serie desde el primero, y el tramo lo dice («nov 2026 – ene 2027»).

### Hoja / panel de alta

**Role:** alta y edición de un movimiento

**Alta desde «Apuntar» en escritorio.** Modal («ficha») de hasta 480px con velo ligero, radio de hoja (28px) y `--shadow-float`, alineado al borde del botón. Se abre debajo cuando hay espacio y encima cuando el botón está cerca del borde inferior. Nace del botón: empieza opaco, con su posición, su tamaño y su color, y se abre al panel en 220ms (el color pasa a `--color-panel` en el primer 40 % y el contenido aparece desde el 30 %); al cerrar vuelve a encogerse en él en 180ms. Sin botón de origen aparece centrado con un fundido y un pop (`neon-mini-in`), sin imitar un botón. El velo entra y sale con fundido (`anim-fade`): 260ms al entrar y 200ms al salir. Con movimiento reducido la apertura, el cierre y el velo son inmediatos. El importe recibe el foco al abrir y el botón lo recupera al cerrar. Arriba, el título en Manrope 800 de 20px y un botón de cierre redondo de 44px en `--color-panel2`, sin borde.

Todo es suave: sin filetes marcados, solo superficies tonales. El tipo se elige en una pista de pastillas `--color-bg` con cuatro textos (Gasto, Ingreso, Ahorro, Inversión); el elegido es una pastilla `--color-panel2` con una sombra corta y texto `--color-text`, y los demás van en `--color-muted`. El indicador se desliza en 220ms con `ease-in-out` y cambia al instante con movimiento reducido; el foco de teclado subraya el texto. Debajo, el importe en un recuadro `--color-bg` de radio 20px: etiqueta en 13px, cifra en Unbounded 600 de 34px y la moneda en `--color-muted`; el foco lo señala el color de acento de la etiqueta y el cursor. En Inversión, la pista se queda y debajo va el formulario de compra o venta de la sección Inversión. Ahí, bajo el total, una fila plegada (`--color-bg`, radio de campo, chevron) dice de dónde a dónde va el dinero («Cuenta Corriente → Fondos Indexados», al revés en una venta; solo la cuenta de inversión en una apertura) y bajo qué categoría («· Fondos Indexados»), y guarda las cuentas, la categoría y la hora, que ya vienen puestas: la cuenta de inversión y la categoría son las de la última operación del símbolo. Se abre sola si falta alguna, con los campos en dos columnas si caben. En los demás tipos, después van Cuenta y Categoría (o Cuenta origen y Cuenta destino en Ahorro, con Categoría a todo el ancho) como campos de 48px, radio 16px y fondo `--color-panel2`, con la etiqueta encima en 13px 700 `--color-muted`, el valor y un chevron; el foco lleva un borde de acento al 65 %. Con menos de 24rem de ancho útil van uno bajo otro. El desplegable de categorías tiene un buscador fijo, hasta tres accesos a las categorías usadas más recientemente en ese tipo de movimiento y una lista alfabética; cada opción muestra su icono y la seleccionada lleva un check. Con ratón se abre con el foco en el buscador, e Intro elige la primera coincidencia; en táctil el foco va a la primera opción, para que el teclado no tape la lista. El campo Fecha siempre está visible, admite escribir DD/MM/AAAA y lleva al lado un botón de calendario cuadrado de 48px que abre el selector de día; en la misma fila, el selector «Mes» (nombre accesible, «Cuenta en el mes») siempre visible permite que el movimiento cuente en un mes distinto del de su fecha. Si ese mes cae en otro año que la fecha, lo dice («Enero 2027» con fecha 28/12/2026). Los doce meses van en orden cronológico, del más antiguo al más reciente (con esa fecha, de junio a mayo de 2027). Con menos de 24rem baja a su propia fila, con la etiqueta «Cuenta en el mes». Después va la Nota. Los paneles se cierran al elegir una opción o un día, pulsar fuera o pulsar Escape.

Al pie, tras un filete `--color-line` y siempre a la vista aunque el contenido se desplace, «Guardar movimiento» (pastilla de acento, Unbounded 700 de 14px, 48px de alto) a la derecha y «Guardar y añadir otro» a su izquierda como texto subrayado en `--color-soft`. Si no caben en una fila (menos de 26rem), el principal va arriba a todo el ancho y el secundario debajo. «Guardar y añadir otro» guarda y vuelve al importe de un formulario vacío. No hay «Cancelar»: se cierra con el botón de cierre, Escape o el velo. Los campos de texto del alta y de la edición comparten ese estilo tonal (fondo `--color-panel2`, radio 16px, sin borde).

**Operación en otra divisa.** «Moneda» es un `<select>` con los códigos, los habituales primero. Con la moneda base no hay nada más. Con otra, bajo títulos, precio y comisión aparecen en una fila «Cambio de USD a EUR», un campo que se rellena con el de la fecha y la hora, y «Guardar en», un segmentado con los dos códigos. El recuadro del total enseña siempre el importe en la moneda base y, debajo, la cuenta en la divisa («10 × 200,00 US$ = 2.000,00 US$») en 13px 700 `--color-soft`. Mientras se busca el cambio, el campo dice «Buscando…» y la cifra es «—»; si no se encuentra, el campo dice «Escríbelo» y debajo, en 12px `--color-muted`, «No se ha encontrado el cambio.». Nada cambia de sitio al llegar un cambio; solo ese aviso añade su línea. En la edición es igual.

**Alta de inversión sin lo necesario.** Si falta la cuenta, la cuenta de inversión o la categoría de inversión, la hoja «Nueva inversión» no enseña los campos de la operación ni el pie: los pide ahí mismo. Una frase y, debajo, una caja de borde discontinuo `--color-ctrl-line` (radio 22px) con una fila por requisito: nombre en 16px 700, motivo en 13px `--color-muted` y el botón secundario «Crear». La fila en curso se despliega con sus campos; la ya creada pasa a su nombre con un check en `--color-gain`. Al crear la última, aparecen los campos con lo creado ya elegido y el foco en Símbolo. Como crear una cuenta de inversión crea su categoría, si faltan ambas solo se pide la cuenta. Igual al elegir «Inversión» en «Apuntar», con la pista de tipos a la vista. En Inversión el FAB se puede pulsar aunque no haya cuentas.

**Alta desde «Apuntar» en móvil.** En un ancho menor que el marco de escritorio, un alta nueva (no la edición ni la inversión) ocupa toda la pantalla y no usa el teclado del sistema para el importe (`inputmode="none"`): se teclea en un teclado propio. Arriba, un cierre de 44px a la izquierda y, centrado, el tipo como título: «Gasto ▾» en Manrope 800 de 16px, un `NeonChoiceMenu` (`look="link"`) que abre los cuatro tipos; el diálogo se sigue llamando «Nuevo movimiento». Todo lo demás va pegado al teclado, de arriba abajo: el día elegido en pequeño (13px 700 `--color-muted`: «Hoy, 29 de noviembre», «Jueves, 12 de noviembre», con «· Cuenta en abril» si el mes contable no es el del día); la cifra, centrada, en Unbounded 600 de 44px con tracking -0.025em y la moneda delante, en una línea de alto fijo; Cuenta y Categoría como dos fichas del mismo ancho (48px, `--color-panel2`, radio de píldora, icono y la etiqueta de 11px encima del valor de 14px; en Ahorro, «De» y «A» y la categoría a todo el ancho), y la Nota, un campo de 44px siempre visible que ocupa la fila junto a la píldora del día, que nombra también el mes contable («28 ago · Septiembre», «Hoy · Agosto»; abreviado si es de otro año: «28 dic · Ene 2027») y abre el panel con la fecha escrita, el calendario y el mes contable. Las medidas de esta pantalla no crecen con el tamaño de letra: el teclado no tapa los campos. Si la ventana es más baja, el campo con el foco se desplaza hasta quedar a la vista, y cuando ya no caben el teclado y un campo (menos de 400px bajo la cabecera) solo quedan fijos los botones de guardar.

Encima de los números, una fila de cinco pastillas `--color-panel2` de 44px: + − × ÷ =. La cuenta lleva un solo operador: al pulsar otro, la pendiente se resuelve y su resultado pasa a ser la primera cifra («36 × 4», «+» → «144 +»); pulsar otro operador sin cifra detrás lo cambia. Mientras se escribe, la línea lee «110 + 5 = € 115»: la cuenta en `--color-muted` y solo el resultado en `--color-text`. «=» deja el resultado como importe, que se puede seguir editando, y guardar usa el resultado aunque no se pulse «=»; uno que no es positivo deja el importe vacío. La cifra solo encoge lo justo para que su línea quepa en el ancho (hasta 24px; más allá, la línea se desplaza y muestra su final con el principio difuminado); ni la cifra ni el día cambian de sitio por haber cuenta. Debajo, el teclado numérico (1–9, coma, 0 y borrar; cifras en Unbounded de 26px, teclas de 44–62px según la altura), el botón principal a todo el ancho (54px, en `--color-accent`) con el tipo en su texto («Guardar gasto», «Guardar ingreso»…) y «Guardar y añadir otro» debajo como enlace subrayado. El teclado físico también teclea el importe y las operaciones (+ - * x / =). Los botones de guardar se quedan fijos; con el teclado del sistema abierto (nota o fecha) la pantalla sigue la altura visible. Se abre desde el botón que la origina (el FAB), recortada a él, y se cierra con Escape o el botón de cierre. La edición de un pendiente y la inversión desde Inversión siguen en la hoja inferior.

Toda hoja de alta o edición en móvil, y la pantalla completa del alta, crece desde el botón que la abre (el FAB, Comprar, Vender…): empieza recortada a ese botón, con su forma y su color, y se abre a la hoja completa en 380ms (`cubic-bezier(0.2, 0, 0, 1)`), con el color pasando a `--color-panel` en el primer 40 % y el contenido apareciendo desde el 30 %. Al cerrarla con Escape, el velo o un botón, vuelve a encogerse en ese botón en 260ms; arrastrada, sale por abajo. El velo entra en 240ms y sale en 200ms, con fundido. Sin movimiento no se anima.

**Editar y confirmar un pendiente.** Panel lateral de 380px en escritorio y hoja inferior arrastrable en móvil. La hoja tiene radio superior de 28px, agarre de 36×4px y un velo con opacidad 0,55. Se cierra al arrastrar más del 30 % de su alto o con un tirón de más de 0,11 px/ms. Escape, el velo y el botón de cierre también la cierran.

**Por confirmar.** Una sola hoja (panel lateral en escritorio) con dos vistas. La lista agrupa por clase, cada una en una caja `--color-panel2` de radio 22px con filas de 72px separadas por `--color-ctrl-line`: primero las compras recurrentes («Compras del 15 ene», con «Títulos» a la derecha), después gastos, ingresos y ahorro. Una compra enseña sus títulos y debajo el precio que sale («a 9,38 €»; «Revisa: a 1,00 €» en `--color-loss` si no cuadra con el mercado) o «Añadir». El único botón, a todo el ancho, confirma lo que no necesita nada. Pulsar una fila convierte la hoja en su revisión: flecha para volver, el nombre como título, la cuenta y la fecha, y la cifra en Unbounded 600 de hasta 44px. En una compra la cifra son los títulos: en móvil se teclean con el teclado de «Apuntar»; en escritorio, en la propia cifra. Al pie, «Confirmar» y debajo «Saltar» y «Editar» (en una fila si la ventana mide menos de 720px de alto). Tras confirmar una compra pasa a la siguiente sin títulos; si no hay, vuelve a la lista, y sin nada más por confirmar se cierra. Si un proveedor ya trajo la compra, la tarjeta del Dashboard y la revisión lo dicen, «Confirmar todo» la deja fuera con una nota y al confirmarla se pregunta antes de «Confirmado»: «Es la misma» (primario) o «Apuntar igualmente». «Confirmar» está activo aunque le falten los títulos; si es otra, el foco va a ese campo.

**Fila que se desliza** (`NeonSwipeRow`, en «Por confirmar»). A la derecha, «Confirmar», o «Revisar» si a la compra le faltan los títulos o no cuadran, que abre su revisión; a la izquierda, «Saltar». La fila sigue al dedo, redondea sus esquinas y se despega sobre `--color-panel`; en el hueco, a 7px de los bordes, una pastilla (radio 18px, `--color-line`, icono de 20px y texto de 14px 800) se estira con ella. Flojo (desde 40px), la fila se queda abierta 136px con la pastilla como botón; tocar esa fila u otra la cierra. Pasada la mitad, la fila se adelanta 16px al dedo, el icono crece, el móvil vibra un instante si puede y la pastilla pasa a `--color-gain` («Confirmar») o `--color-text` (los demás), con texto `--color-bg`: al soltar se hace, igual que con un tirón de más de 0,8 px/ms. Volver atrás antes de soltar lo anula. Hecho, la pastilla llena la fila, dibuja su icono y dice «Confirmado» o «Saltado» 850ms antes de plegarse. El movimiento es un muelle que sale con la velocidad del dedo (`spring.ts`) y se puede agarrar a medias. Saltar, también desde la revisión, deja un **Aviso con deshacer**. Es solo un atajo: todo sigue estando al pulsar la fila.

**Cerrar sin querer con algo escrito.** En cualquier hoja con formulario, si se ha escrito o elegido algo desde que se abrió (el tipo solo, Gasto o Compra, no cuenta), Escape, el gesto «Atrás» del móvil, el velo y el arrastre abren un `NeonConfirmDialog`: «¿Descartar lo escrito?», «No se ha guardado.», «Seguir escribiendo» y «Descartar». Seguir devuelve el foco al campo, y una hoja arrastrada vuelve a su sitio. La X, «Cancelar» y guardar no preguntan; tampoco las hojas sin formulario, el buscador ni «Crear reporte» y la puesta en marcha, que conservan el texto. Con un menú o un calendario abierto, Escape cierra primero ese. La regla vive en `useDiscardGuard`.

**Detalle de una inversión.** A la vista, fecha, cuenta, operación, títulos, precio y, si la hay, la cifra en la otra moneda. Categoría, cuenta de inversión, comisión, cambio y declarado van en «Más datos» (`NeonDisclosure`), cerrado al abrir.

**Edición de un movimiento.** En móvil el detalle de un movimiento no se despliega en la lista: abre esta misma hoja como formulario (selector Compra/Venta, títulos, precio, comisión, la misma fila plegada de cuentas, categoría y hora que en el alta, fecha y nota) con el total recalculado en la cabecera. Los campos van en dos columnas, con el `gap` justo, y los botones Eliminar, Cancelar y Guardar en una sola fila; Guardar es el primario. La fecha se escribe `DD/MM/AAAA`, con ese mismo texto como ayuda y `inputmode="numeric"`. La categoría se elige con el mismo desplegable con buscador que en el alta. «Declarado» está a la vista en todos los tipos. Se cierra con el botón, tocando el velo o con Escape.

**Compras recurrentes.** «Recurrentes» (botón secundario con `repeat`) va junto a «Nueva operación» en escritorio y, en móvil, en la cabecera de la hoja, antes de la píldora de agrupar y fuera del arrastre. Abre una hoja con las reglas de compra (las mismas filas que en Ajustes) y «Nueva compra recurrente» al pie. Pulsar una regla, aquí o en Ajustes, abre su edición: los campos del alta sin el tipo ni el instrumento, «Próxima fecha», su historial debajo y, al pie, «Eliminar regla» y «Guardar». A la que le falta la cuenta de inversión lo dice en su fila.

**Portada de Inversión en escritorio.** El título lleva dentro el **Selector de periodo** («Inversión · último año ▾»), que cruza enero. Sobre el gráfico, tres cifras principales con su etiqueta encima, separadas por filetes: «Vale hoy», «Ganancia» (con el porcentaje en cifra de bloque; en TWR, «Rentabilidad TWR») y «Frente al {índice}», que se elige en la propia etiqueta. Las tres son del periodo, y la etiqueta lo dice («Ganancia · último año»): la ganancia descuenta lo aportado desde que empezó. El gráfico pinta la cartera con su área, el índice en lila y lo aportado discontinuo, cada línea con su nombre al final, y se recorre como los del inicio: las tres cifras pasan a ser las de ese mes. Por cuenta, la tabla lleva los símbolos de lo que contiene bajo el nombre, el peso como **Barra de progreso** con su porcentaje, el valor, la ganancia del periodo y, al final, cómo se ha hecho esa ganancia: una línea de 140×50px que parte siempre de cero (filete discontinuo en `--color-faint`), con el área entre la línea y el cero y un punto al final, en `--color-gain` o `--color-loss` según la ganancia. Ni el gráfico ni las cifras crecen con la página: van juntos a la derecha y el nombre se queda el espacio que sobra. La fila sangra `--spacing-group` a cada lado y, bajo el ratón, lleva fondo `--color-panel` con radio de tile y sin filetes. Las caídas y las comisiones del periodo solo salen cuando las hay. En móvil no hay selector: el gráfico es el del último año y la ganancia, la total sobre lo aportado.

**Agrupación de la portada de Inversión.** Junto al orden, una píldora «Por cuenta» (`NeonChoiceMenu`, «Agrupar por») cambia entre cuenta, instrumento y tipo; la elección se recuerda y se sincroniza. Por instrumento, las columnas son Instrumento con su tipo debajo, Peso, Valor, Ganancia total y Cuentas: no hay evolución ni ganancia del periodo porque un instrumento sumado entre cuentas no tiene cierres propios en la portada; un valor sin cotización lleva «sin precio» debajo. Por tipo, cada tipo es un encabezado en `--color-panel` (radio de tile), con sus cifras sumadas si tiene más de un instrumento, y debajo van sus instrumentos con las mismas filas sin repetir el tipo. En móvil la píldora está en la cabecera de la hoja, fuera del arrastre, y el tipo es un encabezado fino entre las filas. El orden ofrece peso y ganancia.

**Hoja arrastrable.** La hoja que lleva una lista (Inversión) se arrastra por el borde superior: hacia arriba oculta el gráfico y los chips y deja la lista a toda altura, hacia abajo vuelve; tocar el agarre también alterna. La lista hace scroll dentro de la hoja.

### Cifra grande

**Role:** teclear una cifra en móvil dentro de una hoja, y de ella pasar a la siguiente (`NeonFigureField`, `NeonFigureSheet`)

Bajo el título, un rótulo corto en 13px 700 `--color-muted` con la moneda («Saldo · €»), la cifra centrada en Unbounded 600 de hasta 44px (encoge lo justo para caber) y una línea con lo que significa o un atajo subrayado («Vender todo · 10», «Usar media · 80,00 €»). Debajo, el teclado de «Apuntar»; el del sistema no sale. La cifra llega seleccionada, sobre el acento al 35 %, y la primera tecla la sustituye. Vacía, enseña en `--color-muted` lo que valdría. Si puede ser negativa, «En negativo» le cambia el signo. Con la fila de operadores y menos de 740px de alto, va junto al rótulo para que el teclado quepa. Al pie, «Siguiente» lleva a la cifra que falta y «Listo» cierra en la última. Lo tecleado está ya en el formulario: cerrar la hoja no pierde nada. En pantallas bajas el teclado cabe entero sin desplazar. En escritorio la cifra se escribe en su sitio, sin teclado propio.

Se usa en «Por confirmar» y, solo en móvil, en:

- **Alta de inversión.** Títulos, Precio y Comisión son tres botones con aspecto de campo que abren su cifra, con el total de la operación encima. En una venta, «Vender todo» pone los títulos que hay ese día en esa cuenta; también está bajo los campos, y en escritorio.
- **Cerrar un mes.** Encima del teclado va la fila de operadores de «Apuntar», porque el saldo admite una cuenta (ver «Cuenta en el saldo»); lo que da sale en la línea bajo la cifra. Cada cuenta es una fila que se pulsa. Sobre el nombre, el saldo del mes anterior. «Siguiente» salta las ya escritas y las que se rellenan solas; con el mes cerrado no hay siguiente.
- **Hacer el presupuesto.** La hoja de un grupo es una lista de categorías con su cifra; pulsar una convierte la hoja en su revisión, con flecha para volver. Al pie se queda siempre lo que falta por repartir.

### Panel de detalle

**Role:** detalle o edición de un elemento de la sección (objetivo, plan del año; en móvil, también la categoría del presupuesto y la cuenta de Patrimonio)

Escritorio: panel lateral a toda altura pegado a la derecha, `width: min(460px, 100%)`, fondo `--color-panel`, `border-inline-start: 1px solid --color-line`, `box-shadow: var(--shadow-float)`. Es más ancho que el alta porque lleva historial y gráficos. Todos los paneles de detalle miden lo mismo, sea cual sea la sección. Móvil: hoja inferior como la del alta, con `max-height: 88%`. En escritorio entra con `anim-panel` (desde el borde derecho, y su contenido detrás); en móvil, con `anim-sheet`.

### Puesta en marcha

**Role:** configurar la app la primera vez: moneda y tema, cuentas, fijos, inversiones y categorías

Diálogo modal a pantalla completa (`--color-bg`, sin velo), una pantalla por paso. Escritorio: a la izquierda una columna de 400px en `--color-side` con la marca, la etiqueta «Puesta en marcha» y la lista de pasos (filas de 52px, radio 14px; el actual en `--color-panel2` con su número en un círculo de 30px con borde `--color-accent`, los hechos con un check en `--color-gain`, los opcionales con «Opcional» en `--color-faint`) y, abajo, «Ahora no» con la nota de que lo creado se guarda. El contenido va en una columna de 820px centrada, a 120px del borde superior: H1 y un lede de una frase; debajo, un pie con filete superior: «Atrás» a la izquierda y el primario a la derecha («Siguiente»; «Saltar» en un paso opcional vacío; «Entendido» en «Listo»). Móvil: barra superior con atrás, «Paso n de 6» y «Ahora no», una barra de progreso de seis tramos de 4px (hechos en `--color-soft`, el actual en `--color-accent`) y el primario a todo el ancho abajo. Lo que se crea en un paso se lista en una tarjeta de filas de 68px; los formularios largos (una regla recurrente, una conexión) abren su panel de detalle encima. Cada paso entra con `anim-rise` y el foco va a su H1. «Siguiente» no deja atrás una cuenta o inversión escrita sin añadir: se queda en el paso y lo dice bajo su nombre; al volver a un paso, lo escrito sigue ahí. Cerrado antes de terminar, deja encima de la sección una línea con «Retomar puesta en marcha».

### Recorrido guiado

**Role:** enseñar dónde está cada cosa, distinto en escritorio (10 pasos) y en móvil (5)

Burbujas ancladas al control real, sin cambiar de sección: el recorrido empieza en el Dashboard. El resto de la página queda bajo un velo `oklch(0% none none / 0.62)` con el control recortado (8px de holgura, el radio del propio control), sin borde. La burbuja tiene el fondo, el borde, el radio y la sombra del **Popover**, `width: min(360px, 100% - 24px)` y `padding: 24px 24px 16px`. Arriba, «n de N» en etiqueta (Manrope 800 12px, mayúsculas, muted) y, a la derecha, el botón redondo de 36px en `--color-panel2` que salta el recorrido. Debajo, el título (Manrope 800 18px) y una o dos frases en 15px soft. Al pie, «Atrás» como botón secundario a la izquierda y «Siguiente» («Terminar» en el último) como primario. Va 16px fuera del control, con una flecha de 14px hacia su centro: al lado en la barra lateral, debajo en la barra superior y encima en la barra inferior y los botones flotantes; si no cabe, cambia de lado y nunca se sale de la ventana (12px de margen). Entre pasos, el recorte y la burbuja se deslizan en 260ms (`cubic-bezier(0.22, 1, 0.36, 1)`); sin movimiento, saltan. El foco va a cada burbuja y no sale de ella; Escape salta el recorrido y las flechas avanzan y retroceden. Un paso cuyo control no está en pantalla se salta.

### Chip de filtro

**Role:** filtros y opciones excluyentes en fila

`min-height: 38px; padding: 0 16px; border: 1px solid --color-ctrl-line; border-radius: 999px`, Manrope 800 a 13px, texto `--color-soft`. Seleccionado: fondo y borde `--color-sel-bg`, texto `--color-sel-text`.

### Segmentado

**Role:** 2–4 opciones excluyentes (Gastos / Ingresos / Inversión, 3M / 6M / 1A)

Pista `display: flex; padding: 4px; gap: 4px; background: --color-panel2; border-radius: 999px`. Segmento `min-height: 36px; padding: 0 8px; border-radius: 999px`, Manrope 800 a 14px; activo con fondo `--color-sel-bg` y texto `--color-sel-text`. Con la letra ampliada, los segmentos que no caben bajan a otra línea en vez de cortarse; la pista pasa entonces a radio 1.625rem.

### Delta

**Role:** variación junto a una cifra

Texto sin fondo: Manrope 800 a 14px en `--color-gain` o `--color-loss`, con signo explícito (`+18,4 %`, `−2,1 %`). Va en la misma línea que la cifra, separado 12px. En los widgets del inicio (Patrimonio, Inversiones) el delta va en una pastilla tintada, para que se lea como un estado de un vistazo: radio 999px, `padding: 4px 8px`, texto del color del tono y fondo del mismo color (`bg-gain/8`, `bg-loss/12`; el neutro, `--color-text` al 8 %). La única excepción es la cifra protagonista del móvil, centrada en su diapositiva: ahí el delta va debajo, centrado, porque a 52px no caben los dos en una línea.

### Etiqueta

**Role:** encabezado de grupo y de columna, kicker sobre un título

Manrope 800 a 12px, `text-transform: uppercase; letter-spacing: 0.08em`, `color: --color-muted`. Las fechas sobre el H1 («Jueves, 9 de octubre») usan el mismo estilo.

### Ticker

**Role:** símbolo de un activo de inversión

Mono 700 a 13px, `letter-spacing: 0.04em`, `padding: 4px 8px`, `border-radius: 8px`, fondo `--color-panel2`.

### Fila de libro mayor

**Role:** cada elemento de una lista de datos (movimientos, cuentas, posiciones)

`min-height: 64px; padding: 8px 0; gap: 12px`, `border-top: 1px solid --color-line`. Izquierda: icono de categoría en círculo de 40px, texto de fila (Manrope 700 16px) y meta (13px muted, una línea con elipsis). Derecha: cifra de fila Unbounded 600, alineada a la derecha y `tabular-nums`. Seleccionada: `box-shadow: inset 3px 0 0 --color-accent`. Con la letra ampliada en un móvil (contenedor de menos de 16rem), el nombre se lee entero y la cifra baja a la línea de debajo; el icono no crece.

**Variante de tres líneas** (movimientos de inversión): flecha de compra o venta a la izquierda, grande y centrada en vertical, sustituye al círculo de categoría; en el centro, la operación con la fecha y la comisión debajo, todas pegadas al borde izquierdo; a la derecha, el importe en cifra de fila con «títulos × precio» debajo en 12px muted. Mantiene el `min-height: 64px` y crece con las tres líneas.

**Lista larga** (libro mayor de Movimientos): las filas salen de 100 en 100. Al final, un **Botón secundario** centrado dice cuántas faltan («Ver más · quedan 30 movimientos») y, al pulsarlo, el foco pasa a la primera fila nueva. Los recuentos, los netos y «Seleccionar todo» son siempre de todas las coincidencias. Con meses plegados, su botón sale cuando ya no quedan filas por ver.

### Campo

**Role:** entrada de texto en formularios

Caja `min-height: 46px; padding: 0 16px; border: 1px solid --color-ctrl-line; border-radius: 14px; background: --color-panel`, Manrope 700 a 16px; etiqueta encima en 13px 700 muted, separada 8px. La búsqueda es una pastilla de 46px (`padding: 0 16px; border-radius: 999px`) con icono a la izquierda. En el alta y la edición de «Apuntar» los campos son tonales (fondo `--color-panel2`, radio 16px, 48px de alto, sin borde; ver **Hoja / panel de alta**), y el importe se escribe en un recuadro con fondo carbón. En la revisión de pendientes se distingue con un subrayado.

**Error de un campo.** Al guardar, el primer campo que falla recibe el foco y su mensaje sale justo debajo, en 13px 700 `--color-loss` (`NeonFieldError`), solo mientras dure el error: se va al cambiar el valor. El borde del campo pasa a `--color-loss`. En las tablas de Configuración, que guardan al salir del campo, lo escrito se queda con su mensaje y el foco no vuelve atrás.

### Barra de progreso

**Role:** consumo frente a un límite, peso en una cartera

Pista `height: 6px; border-radius: 999px; background: --color-line`; relleno `--color-neutral-bar`. Solo pasa a `--color-loss` cuando se sale del límite.

### Gráfico de evolución

**Role:** serie temporal (patrimonio, cartera)

Línea `stroke-width: 2; stroke-linecap: round; stroke-linejoin: round` con `vector-effect: non-scaling-stroke`, en `--color-accent-bright`, el naranja de la lámpara subido de tono (`oklch(from var(--color-accent) calc(l + 0.07) calc(c * 1.2) h)` en oscuro suave, `+0.06` y `× 1.15` en oscuro fuerte; en los claros solo gana croma, `× 1.2`, para no perder contraste sobre el blanco). El punto de hoy y el del recorrido van en el mismo tono; la serie lila de Inversiones sigue en `--color-lilac`. Área con degradado vertical del color de la serie: `stop-opacity` `--area-opacity` × 1.5 arriba, × 0.5 al 60 %, 0 abajo (ligera, para que la línea mande). Rejilla horizontal en `--color-ctrl-line`, filete continuo de 1px (marcado, para leer el valor de cada marca) que solo cruza el área del gráfico y se corta donde acaba la línea; el importe de cada marca va en una columna lateral (`--chart-gutter`), a la derecha por defecto y a la izquierda con `axis="start"` (Patrimonio e Inversiones en el inicio de escritorio), centrado sobre el filete, con cifras tabulares, y ninguna línea pasa por debajo ni a través de las cifras. La línea de plan, de límite o de lo aportado es `1px dashed --color-faint`. Ejes en Manrope 12px `--color-muted`.

**Recorrido.** El gráfico se recorre con el ratón o el dedo. En reposo muestra el valor de hoy, sin línea vertical y sin fecha en el eje. Al recorrerlo aparece la fecha sobre el eje x, justo bajo el punto, y oculta las marcas cercanas para no solaparse; al salir se borra el punto y vuelve el valor de hoy.

**Cambio de periodo.** En el inicio, cambiar el periodo no redibuja los gráficos de Patrimonio e Inversiones: los reencuadra. Los dos marcos acaban hoy, a la derecha, así que cada punto viaja en 700ms con `--ease-out` desde donde estaba al sitio que le toca; los meses que solo tiene uno de los marcos entran o salen por la izquierda, y la escala vertical se ajusta a la vez. Las marcas del eje, las líneas de la rejilla y el punto de hoy viajan con la línea, y las que entran o salen se desvanecen en el camino; mientras dura, el gráfico recorta sus lados. La variación del periodo cambia con `anim-swap`. Sin movimiento (`prefers-reduced-motion`), el cambio es directo.

**Recorrido en el inicio de escritorio.** Los gráficos de Patrimonio e Inversiones del inicio se recorren con el ratón, el dedo (`touch-action: pan-y`, el scroll vertical sigue funcionando) o las flechas izquierda y derecha, Inicio, Fin y Escape con el foco en el gráfico. Un punto y un filete vertical de 1px (`--color-ctrl-line`) marcan el valor más cercano; la fecha sale en una píldora sobre el eje (`--color-panel2`, filete, texto `--color-text` en peso 800) justo bajo el punto, inclinada hacia dentro cerca de los bordes, y oculta las marcas vecinas. El importe no se dibuja sobre el gráfico: la cifra de la tarjeta pasa a ser el valor del punto y vuelve a la de hoy al salir; el punto de hoy se oculta mientras se recorre. En Patrimonio las dos variaciones siguen al punto: la del mes pasa a la de ese mes frente al anterior («en julio») y la del periodo a la del punto frente al inicio del rango («desde enero»); una fila sin dato en ese punto conserva su hueco para que la cifra no salte, y la columna de la cifra tiene ancho fijo para que el gráfico no se mueva bajo el puntero. Lo que acompaña a la cifra, es de hoy y no se puede recalcular por punto (la ganancia total de Inversiones) baja a `opacity: 0.4` mientras se recorre. Una variación de cero va en tono neutro. El área de recorrido es un `role="slider"` (`aria-valuenow` es el punto, `aria-valuetext` su fecha, su importe y, en Patrimonio, sus dos variaciones), así que no hay región `aria-live` aparte. La columna lateral para los importes de la rejilla (la derecha, o la izquierda con `axis="start"`) es una sola medida, `--chart-gutter` (3.5rem como mínimo, más ancha si el importe más largo de la rejilla lo pide, para que el punto de hoy no tape su texto con el eje a la derecha), que comparten la línea, el punto y el eje, y las marcas del eje se colocan cada una bajo su punto.

**Móvil.** Va de borde a borde, de 266px de alto, con el degradado bajo una línea gruesa, sin rejilla ni cifras al lado y con solo años o meses en el eje.

### Estado vacío

**Role:** bloque sin datos

`border: 1px dashed --color-line; border-radius: 22px; padding: 24px`, una nota en 14px muted y, si aplica, un botón secundario.

### Error de carga

Ocupa el sitio de la sección cuando sus datos o su código no llegan: tarjeta `--color-panel` con triángulo de aviso, una frase («No se han podido cargar tus datos. No se ha borrado nada.») y «Reintentar» como botón primario (`NeonLoadError.vue`). Se va solo al volver la conexión. Si lo que no llega es el código de la app o del acceso, `NeonStartupGuard.astro` pone la misma tarjeta («No se ha podido abrir la aplicación.») después de recargar la app una vez.

## Do's and Don'ts

### Do

- Usa `--color-bg` como lienzo y `--color-panel` para tarjetas: la profundidad sale del paso de un tono, con un filete de 1px en `--color-line`
- Reserva `--color-accent` para una acción principal por vista, la sección activa, la línea del gráfico y el foco; cuando el acento es texto, usa `--color-accent-text`
- Pon toda cifra en Unbounded con `tabular-nums`, formateada con `format.ts`: miles con punto, coma decimal, `−` tipográfico y espacio antes de `€` y `%`
- Aplica tracking negativo a Unbounded en proporción al tamaño (normal en cifras de fila, -0.02em en cifras de bloque, -0.03em en títulos, -0.035/-0.04em en cifras grandes); la cifra del alta móvil va a -0.06em para que una cuenta quepa en su línea; Manrope va a tracking normal salvo en etiquetas
- Mantén las formas en dos familias: pastilla (999px) para controles y radio 22px para contenedores
- Pinta ganancias y pérdidas con `--color-gain` / `--color-loss` solo en texto; las barras de dato van en `--color-neutral-bar`
- Da a botones y campos al menos 44px de alto
- Anima con `anim-rise` escalonado (70ms por bloque) al entrar y respeta `prefers-reduced-motion`
- Enseña solo lo que hace falta para decidir: una frase corta a la vista, y los recuentos, desgloses y explicaciones a demanda (desplegable, detalle de la fila, menú)
- En una lista densa, deja en reposo el nombre y la cifra; lo demás aparece al entrar en la fila o celda con el ratón o el foco (`on-demand` dentro de `data-demand`), con su hueco ya reservado para que nada salte. Sin ratón se ve siempre
- Escribe títulos en tipo frase («Gasto por categoría»); las mayúsculas son solo para etiquetas de 12px con tracking de 0.08em

### Don't

- No uses negro puro ni blanco puro como texto o lienzo oscuro: el lienzo es carbón cálido y el texto es hueso
- No añadas sombra a las tarjetas; la sombra es solo para lo que flota (popover, hoja, FAB, aviso)
- No uses el naranja como fondo de bloque ni para decorar: un segundo uso compite con la acción principal
- No pongas cifras en Manrope ni títulos de bloque en Unbounded: Unbounded es para H1 y números
- Fuera de los widgets del inicio, no metas la variación en una pastilla: el delta es texto de color junto a la cifra
- No uses rayas de días, barras de progreso de colores ni marcadores llamativos: el tono es de informe financiero
- No escribas párrafos en diálogos, avisos ni notas, ni repitas en texto lo que ya se ve en la pantalla
- No uses degradados de fondo; el único degradado del sistema es el área bajo la línea del gráfico

## Surfaces

Valores del tema por defecto; los demás temas mantienen los mismos niveles.

| Level | Name          | Value     | Purpose                                                       |
| ----- | ------------- | --------- | ------------------------------------------------------------- |
| -1    | Barra lateral | `#171614` | Navegación, un paso por debajo del lienzo                     |
| 0     | Lienzo        | `#1B1A18` | Fondo de la página                                            |
| 1     | Panel         | `#232220` | Tarjetas, popovers, hojas                                     |
| 2     | Panel hundido | `#2C2B28` | Pistas, tickers, tiles rellenos, nav activo                   |
| 3     | Selección     | `#E6E1D7` | Chip o segmento elegido: se invierte a hueso con texto carbón |

## Elevation

- **Popover / hoja:** `var(--shadow-float)` (oscuro suave: `0 24px 60px rgba(0, 0, 0, 0.5)`)
- **Hoja inferior (móvil):** `0 -20px 60px oklch(0% 0 none / 0.5)`
- **FAB y barra inferior móvil:** `0 10px 24px oklch(0% 0 none / 0.35)`
- **Aviso con deshacer:** `0 12px 30px -10px oklch(0% 0 none / 0.6)`
- **Fila seleccionada:** `inset 3px 0 0 var(--color-accent)`

## Iconografía

Iconos de línea propios, sin relleno: `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"` en todos los tamaños, `stroke-linecap="round"`, `stroke-linejoin="round"`, siempre `aria-hidden="true"` salvo que el icono sea el único contenido del botón. Tamaño por defecto 20px; chevrones a 14–18px; iconos de cabecera a 22–26px. Los iconos de categoría (Súper, Comer fuera, Transporte…) van dentro de un círculo de 40–44px en `--color-panel2`. No hay ilustraciones, fotos ni emoji.

## Layout

Escritorio (desde 981px, `--breakpoint-frame`): fila con la barra lateral fija de 236px (marca `finanzas.` con el punto en naranja, secciones arriba, Datos y Configuración abajo; al pie, el menú de usuario) y el área principal fluida con `max-width: 1640px` centrado. Cada sección abre con su H1 en Unbounded; la etiqueta de encima y la línea de lede son opcionales y solo van si dicen algo que la pantalla no enseña (una fecha, un aviso), nunca para describir la sección. Debajo, una rejilla de dos columnas (contenido principal y aside de resumen) con `gap: 24px`. La raíz es `container-type: inline-size` y los tamaños fluidos usan `cqi`. El marco (barra lateral o barras superior e inferior) cambia por ancho de ventana con **una sola media query**; el contenido no usa media queries, sino container queries sobre su propio contenedor; y el tamaño táctil de 44px va por `@media (pointer: coarse)` (`pointer-coarse:` en Tailwind), no por ancho. Nada se decide por user-agent ni por detección de dispositivo. Móvil: barra superior, contenido en una columna, barra inferior flotante en cápsula y, a su derecha, el FAB «Apuntar» (ver **Barra inferior móvil** y **FAB**). El alta ocupa toda la pantalla con teclado propio (ver **Alta desde «Apuntar» en móvil**). El detalle y «Por confirmar» usan hojas inferiores.

**Configuración en móvil.** El índice y, en su propia pantalla, el apartado que dice la URL: los avisos de otras secciones enlazan a él. «Atrás» vuelve a donde se estaba y «‹ Ajustes», al índice. Lo escrito sin guardar en una hoja o en una categoría espera a que se vuelva a abrir; se descarta al cerrar la hoja o plegar la categoría.

**Configuración en escritorio.** Enseña un apartado cada vez, el que dice la URL (`/configuracion#categorias`), con el índice a la izquierda. Al cambiar, el foco va a su título. Los demás siguen montados: lo que no se pudo guardar espera donde se escribió. Con una hoja abierta, «Atrás» cambia de apartado al cerrarla. En Categorías, un solo «Nueva categoría» despliega el nombre y su tipo. Cada conexión lleva una frase corta; el detalle está en su panel.

**Inicio en escritorio.** Los widgets se colocan en una rejilla de seis columnas de casillas cuadradas (la altura de fila es el ancho de columna: `--cell: calc((100cqw - 5 × --spacing-card) / 6)`, hueco de `--spacing-card`) y tantas filas como hagan falta. Cada widget ocupa un número entero de casillas (ancho × alto) y tiene un mínimo propio, el que necesita su contenido en el escritorio más estrecho (contenedor de 56rem, casillas de unos 134px). Nunca se solapan ni salen de las seis columnas; lo que queda debajo sube hasta que algo lo frena (sin filas vacías encima de un widget; los huecos a los lados valen). Por defecto, los widgets tienen dos casillas de alto, también al añadirlos desde el catálogo. Arriba van Patrimonio (4 × 2) y «Te quedan» (2 × 2). En medio van Movimientos (2 × 2) e Inversiones (4 × 2); y abajo, «Por confirmar», Gasto por categoría y Objetivos (2 × 2 cada uno). Con menos de 56rem de contenedor no hay casillas: los widgets se apilan de arriba abajo en el orden de lectura de la distribución (por filas, de izquierda a derecha), con la altura de su contenido. Un widget llena su caja: los gráficos se estiran y las listas (Movimientos, Gasto por categoría, Objetivos, Por confirmar) muestran las filas que caben, nunca media fila ni scroll interno; las que no caben salen del orden de lectura y del foco. En una pantalla más ancha las casillas crecen y las listas ganan filas para llenar el hueco, hasta el tope de datos de cada una; en una más estrecha pierden las últimas. Si en «Por confirmar» queda alguna fuera, aparece «Ver los N pendientes», que abre el panel «Por confirmar» con la lista completa. Cada fila de «Por confirmar» se pulsa para editarla antes de confirmar y lleva un solo botón, «Confirmar». Al confirmar uno, el botón da paso a «Confirmado» con una marca en `--color-gain` (`anim-swap`) durante 450ms, y luego la fila se pliega; el foco pasa al título de la tarjeta. Sin movimiento, se confirma y sale en el acto. «Te quedan» enseña siempre sus tres filas (ingresos, gastos e inversión) en una línea; la nota del ritmo de gasto se muestra solo si hay sitio. «Por confirmar» ya no queda a la vista sin desplazar en escritorio: en móvil sigue en la barra superior. Las filas de Movimientos, Gasto por categoría y Objetivos son botones de fila completa: `--color-panel2` al pasar el ratón, radio 14px que sobresale 12px a cada lado, y al pulsar bajan a `scale(0.985)` (160ms ease-out, solo sin `prefers-reduced-motion`). Un movimiento abre Movimientos con su detalle; una categoría lleva a Presupuesto y un objetivo a Objetivos.

**Cabecera del inicio en escritorio.** Una sola línea: a la izquierda, el título con el **Selector de periodo** dentro y el lápiz de edición (el título es «Dashboard», sin mes ni año, en Manrope 800 26px con `tracking-tight`: Unbounded, de letra muy ancha, se lee estirado a ese tamaño); a la derecha, la búsqueda y «Apuntar». Sin etiqueta de fecha ni lede, tampoco en móvil. El periodo manda sobre las gráficas de Patrimonio e Inversiones, que ya no llevan segmentado propio. En Patrimonio, bajo la cifra, van dos pastillas: el cambio del mes en importe y porcentaje («este mes»; «en diciembre 2024» si el año de trabajo no es el actual) y el cambio desde el inicio del periodo solo en porcentaje, con su etiqueta («en 3 meses», «en 6 meses», «en 12 meses»; «desde mayo» con una fecha a medida o si los datos no llegan tan atrás); con «Último mes» la segunda no aparece, porque repetiría la primera.

**Patrimonio en móvil.** Arriba, «Tienes» («A 31 dic 2024» con un año de trabajo pasado, «Según lo apuntado» con uno futuro) y el patrimonio neto (Unbounded 700 a 28px, con los céntimos a la mitad en `--color-muted`), y a su derecha el botón de acento «Cerrar {mes}» («Revisar {mes}» si ya está cerrado). Si el mes anterior tiene datos y sigue sin cerrar, el botón es el suyo, también en escritorio junto a su estado: el 1 de enero, «Cerrar diciembre», sin el año. Debajo, un segmentado en `--color-panel2` filtra por grupo (Todo, Efectivo, Inversión, Pasivos). Cada grupo con cuentas lleva su título y su total en una línea, y debajo sus cuentas en una rejilla de dos columnas con huecos de 8px. Cada celda es un botón `--color-panel` de radio 16px y al menos 86px de alto, con el nombre (13px 700 `--color-soft`), la cifra en euros enteros (Unbounded 600 a 18px) y lo que se movió desde el mes anterior; ese cambio solo toma `--color-gain` o `--color-loss` cuando es grande (50 € o más y al menos el 5 % de lo que había) y si no va en `--color-muted`. Al pie, «Balance por meses». La gráfica de evolución y el reparto quedan para el escritorio.

**Portada de Patrimonio en escritorio.** El patrimonio de hoy sale en grande una sola vez, en la barra de balance. «Evolución del patrimonio» lleva en la línea del título, a la derecha, las dos variaciones; a su izquierda aparece la cifra solo al recorrer la gráfica o fijar un mes anterior, con el hueco reservado para que nada salte. «Dónde está» es una línea por activo: nombre, barra y porcentaje. «Lo que tienes» da el nombre y el importe de cada cuenta, y bajo el nombre solo «Apuntado en {mes}»; la hora de las cotizaciones va una vez, bajo el título de Inversión. El peso en el grupo y la procedencia del saldo están en el detalle de la cuenta.

**Revisar el mes en móvil.** Una fila por categoría con sugerencia: el nombre y, a la derecha, el cambio («240 → 700 €»); que está por revisar solo lo oye el lector de pantalla, porque la barra ya lo cuenta. Solo hay una abierta, con lo gastado, «Otro importe» (abre la hoja) y «Dejar» y «Aceptar». La primera sin decidir ya está abierta; al decidir, su fila se pliega con un check y el resultado en `--color-accent-text`, y se abre la siguiente sin decidir, con el foco. Volver a pulsar la opción elegida la deja otra vez por revisar. Un importe no válido no decide nada. Lo decidido y sin aplicar espera al salir y volver, también en escritorio. La barra de «Aplicar» dice cuántas faltan («3 por revisar, sin cambios») o «Todo revisado».

**Balance por meses.** El H1 va solo, sin etiqueta ni lede, y lleva el año («Balance por meses de 2025») únicamente si no es el actual. En móvil, el patrimonio y el estado del mes caben en una línea, y el historial es una línea por mes: punto, nombre y neto, con «Sin cerrar» solo en los abiertos. El cuadrado de color va en el grupo, no en cada cuenta. En enero se suma diciembre del año anterior, siempre con su año («Cerrar diciembre 2026», «Dic 2026» en la tabla). Un mes cerrado se titula «Saldos de {mes}» y no tiene botón hasta que cambia un saldo. Mientras el mes no ha terminado, junto al botón de guardar va una frase en `--color-soft`: «El cierre no incluirá lo que apuntes después en {mes}; podrás corregirlo.» La tabla de escritorio abre desplazada hasta el mes elegido y explica los colores solo si hay alguno.

**Stock Events.** Es la única conexión con página propia (`/configuracion#stock-events`): «Conexiones › Stock Events» en escritorio y «‹ Conexiones» en móvil, con Conexiones marcada en el índice. Arriba, una frase con el estado («**Conectado.** Se envían las compras y ventas de 7 activos.»); si falla, el triángulo en `--color-loss`, qué pasa y el botón primario que lo resuelve. Debajo, los activos (nombre, lista y **Ticker**), y a su derecha la clave y las opciones a 420px; con menos de 1000px de contenedor van debajo. Una fila abre su **Popover junto a una fila**, o una hoja en móvil, donde cada cambio se guarda al hacerlo. Un ticker rechazado se queda escrito con su error y la fila conserva el guardado. Mientras no se conocen las listas, un activo que se envía dice «Se envía».

**Conexión que pide atención.** Con una clave rechazada u operaciones por revisar, y solo entonces: la tarjeta de Conexiones lo dice bajo su descripción en `--text-note` y `--color-loss` («Clave rechazada · 2 operaciones por revisar»); el panel añade «2 operaciones por revisar» como enlace subrayado a Datos; e Inversión lleva una sola línea subrayada de 44px («Bitvavo · 2 operaciones por revisar»), bajo el título en escritorio y sobre la lista de la hoja en móvil. Esa línea dice una cosa, la clave antes que las revisiones, y lleva a donde se resuelve.

**Compra que el proveedor ya trajo.** Guardar a mano una compra o una venta nueva igual a una importada abre un `NeonConfirmDialog` («Bitvavo ya trajo esta compra», «Si la apuntas, contará dos veces.») con «No apuntarla» como botón primario, que cierra la hoja, y «Apuntar igualmente». Escape vuelve a lo escrito. No sale al editar ni si la importada ya está vinculada a un movimiento apuntado a mano.

**Operación por revisar en Conciliación.** A la vista, el proveedor, la fecha, el título («Compra BTC»), las cifras («0,01 BTC por 501,25 €») y una frase con el motivo; el precio, la comisión y el identificador, en «Detalle». Debajo, los candidatos con su «Vincular» y «Crear movimiento nuevo». Si ya no queda ningún candidato, la frase es «Sin candidatos.».

**Posible repetida en Conciliación.** Lo apuntado sin conexión no se pudo preguntar al guardar: cuenta como una operación por revisar y lleva su fila en Conciliación, con la frase «Está a mano e importada: ¿es la misma?», las cifras y lo que queda en «Detalle» y dos `NeonButton` secundarios, «Es la misma» y «Son dos».

**Venta sin títulos.** Guardar una venta de más títulos de los que había ese día abre un `NeonConfirmDialog` con una frase («Tienes 6 títulos de VWCE el 12 de marzo.»), «Guardar igualmente» y, debajo de la frase, el enlace subrayado «Registrar la apertura que falta», que cambia la hoja a «Apertura» y, al guardarla, vuelve a la venta escrita. El enlace no sale si la cuenta tiene un saldo inicial o un cierre anterior sin apertura: esos títulos ya estaban dentro. Lo mismo al editar o eliminar un movimiento que deja sin títulos una venta posterior («Faltarían 4 títulos de…»); al eliminar varios, la frase va en su confirmación, sin enlace.

**Cambiar la moneda.** Con importes guardados, elegir otra moneda en Preferencias o en la puesta en marcha abre un `NeonConfirmDialog`: «¿Cambiar a US$?», «Tus importes no se convierten: 1.000 € pasan a ser 1.000 US$.» y «Cambiar moneda». Al cancelar, el campo vuelve a la moneda que había. Sin importes cambia sin preguntar.

**Split por revisar.** Si lo que se tiene se dividió o se agrupó después de comprarlo, su detalle lo dice en «Tu posición» (en el de un instrumento, bajo «Posiciones») sobre `--color-panel2` con radio de tile: una frase de `--text-note` («Tuvo un split 10:1 el 16 nov. Revisa tus títulos.»; «contrasplit 1:10» si se agrupan, con el símbolo delante si la cuenta tiene varios, y con las cuentas detrás si son varias, «Revisa tus títulos en Bróker y Fondos.», porque «Revisado» vale para todas), «Qué revisar» (`NeonDisclosure`) con lo que cambia y «Revisado» como botón secundario, que lo quita en todos los dispositivos hasta el siguiente split. Sin color de alerta. Nunca cambia títulos ni importes. Con varios, uno cada vez. El motivo del cierre lleva al detalle del instrumento.

**Cuenta en el saldo.** El saldo de una cuenta, al cerrar el mes, se puede escribir como una cuenta («1513,69 + 200 − 45,50»), con varios operadores y × y ÷ primero; en todo lo que se suma o se guarda cuenta ya su resultado. Al entrar está todo seleccionado: «+», «×» y «÷» siguen desde el saldo que hay (también el calculado, en `--color-muted`), y «-» empieza uno negativo; para restar, antes se lleva el cursor al final. La tecla − del móvil siempre resta. En escritorio el resultado («= 1.668,19 €») flota bajo el campo sobre `--color-panel2`, sin mover las filas, y el campo crece hacia la izquierda hasta 320px sobre el saldo del mes anterior, que se oculta mientras tanto. Enter, «=» y salir del campo dejan solo el resultado; en escritorio, Escape recupera lo que había al entrar. Una cuenta a medias vale lo que lleva; la que no se puede calcular sale en `--color-loss` con su motivo.

**Motivo en el cierre del mes.** La inversión «Por revisar» o «Pendiente» lleva debajo, a todo el ancho de la fila y nunca junto al importe, una línea de `--text-meta` con el primer motivo por resolver («2 compras sin títulos») como enlace subrayado al sitio donde se resuelve, y «y 1 más» en `--color-muted` si hay otros. Un motivo que nadie puede resolver en un sitio concreto (un precio sin confirmar, parte del saldo sin títulos) va sin subrayar. Al final de la línea, un chevron («Opciones de {cuenta}») despliega los demás motivos y el interruptor «Llevar {cuenta} a mano»; con él puesto, la línea dice solo «La llevas a mano». Sin color de alerta. El campo lee el motivo como descripción y recibe el foco al volver de resolverlo. La apertura abierta desde el motivo dice bajo los títulos cuáles pide («Los que tenías antes de 2026»). Con el dedo, el enlace y el chevron miden 44px de alto. Una cuenta a precio de mercado, con el saldo escrito o de un mes cerrado no lleva esta línea.

**Patrimonio en el inicio de escritorio.** La tarjeta se reparte en dos columnas: a la izquierda, la cifra y las dos pastillas; a la derecha, la evolución, que ocupa el resto. La columna de la izquierda va a ras del título de la tarjeta (sin padding izquierdo), se apoya abajo, a la altura del pie del área de trazado (`padding-bottom: 24px`, la fila de meses), y deja 32px a su derecha antes del hueco de 24px hasta el gráfico. La cifra es de `clamp(38px, 3.9cqi, 50px)`, un poco mayor que `--text-figure-lg`; las pastillas van una por línea, a 12px entre sí y a 16px de la cifra. El importe de cada marca de la rejilla va en una columna a la izquierda del gráfico, alineado a la derecha, y el punto de hoy queda en el borde derecho. Con la tarjeta estrecha (contenedor menor de 36rem) el gráfico baja debajo de la cifra y recupera el ancho completo.

**Inversiones en el inicio de escritorio.** La misma estructura que Patrimonio: columna izquierda a ras del título y apoyada abajo, con la cifra en el mismo `clamp`, y la evolución (lila) a la derecha con el eje a la izquierda. La tarjeta dice cuánto vale la cartera y, para que la pérdida o la ganancia no choque con una línea que sube con cada aportación, da su base: bajo la cifra, la pastilla de la ganancia con «sobre lo aportado» y, debajo, lo aportado en `--color-soft` peso 800 con «aportados». Las dos son de hoy y bajan a `opacity: 0.4` mientras se recorre el gráfico. Al pie de la columna, el reparto de la cartera en una barra de 6px, sin leyenda: la barra es una sola parada de teclado que se recorre con las flechas y, con el ratón o el foco encima, cada tramo nombra su posición y su peso en una píldora sobre la barra, invertida para que se despegue del texto de debajo (`--color-sel-bg` con texto `--color-sel-text`, sombra `--shadow-float`, Manrope 800 13px, el peso al 65 %), inclinada hacia dentro en los extremos; los demás tramos bajan a `opacity: 0.35` (160ms) para que se vea de cuál habla. Los tramos usan tonos que se distinguen de un vistazo (lila, melocotón, violeta oscuro, arena) y «Otros» siempre el gris neutro. La nota de las cotizaciones va junto al título, en 13px, con el día si no es de hoy y en `--color-soft` si van retrasadas. Si no hay meses anteriores que dibujar, el primer punto es lo que valía la cartera al empezar el año: no lleva marca en el eje y, al recorrerlo, la píldora dice «Inicio».

**Gráfica a la izquierda.** Patrimonio e Inversiones llevan por defecto la gráfica antes de las cifras; en la edición del inicio se puede pasar a la derecha, por widget. Las columnas se invierten y el eje de importes sigue a las cifras: va a la derecha de la gráfica, en el lado que da a ellas (con la gráfica a la derecha, a su izquierda). El título de la tarjeta se queda a la izquierda. La gráfica va a ras del borde izquierdo y empieza bajo la fila del título (no sube a ella, que la taparía); la columna de las cifras pasa a la derecha, apoyada abajo igual, con los 32px de aire a su izquierda. Con la tarjeta estrecha no cambia nada: la gráfica va siempre debajo.

**Edición del inicio.** Un botón de lápiz (círculo de 44px con filete `--color-ctrl-line`) a la derecha del título, solo con casillas (contenedor ≥ 56rem), entra y sale del modo edición; activo, es un círculo `--color-sel-bg` con una marca de «hecho» (`aria-pressed`, etiqueta «Editar distribución» / «Terminar de editar el inicio»). Mientras se edita: la rejilla dibuja las casillas con un filete discontinuo `--color-line` y una fila vacía más abajo para arrastrar; cada widget queda inerte bajo una capa con borde discontinuo `--color-ctrl-line` que se arrastra para moverlo (cursor `grab`, naranja mientras se arrastra), con una `×` arriba a la derecha que lo quita (y, a su izquierda, en los widgets con gráfica —Patrimonio, Inversiones—, un círculo igual con dos flechas que se cruzan que pasa la gráfica al otro lado de las cifras: «Gráfica a la derecha» / «a la izquierda», según donde esté, guardado en la distribución) y un tirador en la esquina inferior derecha que cambia su tamaño; la capa es enfocable y con las flechas se mueve el widget (hasta que algo cambie) y con Mayús y flechas se redimensiona, cada pulsación se guarda. Al arrastrar, los demás se apartan en vivo, la página se desplaza cerca de los bordes de la ventana y Escape descarta el gesto; al soltar, todo sube. Una barra (`--color-panel2`) bajo la cabecera explica el gesto y trae «Widgets» (si el panel está cerrado) y «Restablecer», que pide confirmar. Un cajón flotante a la derecha (`--color-panel`, 20rem, sobre el contenido, sin empujar la rejilla) ofrece los widgets que no están en el inicio, cada uno con un dibujo de su forma, su tamaño en casillas y «Añadir» (primer hueco libre, tamaño inicial) o se arrastra a la rejilla; debajo, un bloque discontinuo con «Próximamente». Cada cambio se anuncia en una región `aria-live` («Objetivos: columna 2, fila 1, 2 por 3 casillas»), y al quitar un widget el foco pasa a su entrada del cajón. Sin widgets, el inicio muestra un estado vacío con «Editar distribución».

**Cabecera de detalle.** Al abrir un elemento de una sección (un activo), la barra superior queda solo con la flecha y el símbolo («‹ VWCE»), en móvil y en escritorio; la flecha vuelve a la sección. No lleva título de sección ni controles a la derecha, ni dentro de la pantalla se repite la fila de volver, símbolo y nombre.

**Detalle de un activo en escritorio.** Bajo la cabecera de detalle, dos columnas de tarjetas (una sola si el contenedor mide menos de 80rem; `--color-panel`, filete `--color-line`, radio de tarjeta). En la principal, con un símbolo enlazado, «Cotización» con el ticker al lado: el precio en grande con su cambio en el periodo («+0,87 % en la semana», «−0,08 % hoy»; si la sesión no es de hoy, «en la última sesión»; 1A, «en 12 meses»), la hora del dato (o «Valor liquidativo del 27 nov 2026» para un fondo), a la derecha la etiqueta de su estado solo si es «Retrasado» (nunca con el mercado cerrado y el precio de su última sesión, si tiene menos de cinco días) o «Sin cotización», los periodos 1D · 1S · 1M · 6M · 1A · 5A en una píldora `--color-panel2` (`aria-pressed`; un fondo no tiene 1D) y el gráfico de evolución en acento, que al recorrerlo cambia el precio, el cambio y la fecha por los del punto; un periodo sin datos ocupa solo su mensaje (96px). Sin un símbolo único (varios instrumentos o ninguno), «Evolución de la cuenta»: el gráfico de evolución con lo que vale la cuenta a cada cierre y lo que has puesto en línea discontinua, desde el primer dinero. Su leyenda («Valor», «Has puesto») no lleva cifras en reposo, porque las de hoy están en la ficha, y toma las del punto al recorrerlo. Los precios de instrumentos distintos no comparten línea. Debajo, «Movimientos», con «Comprar» (píldora de acento) y «Vender» (píldora `--color-panel2`) en su cabecera. En «Posiciones», cada columna mide como mínimo lo que su cifra más larga, y con menos de 54rem la tabla prescinde de «Evolución». En la lateral, fija al desplazar (`position: sticky`), la ficha de la posición, «Tu posición»: «Vale hoy» en grande con el resultado y su porcentaje debajo, y la lista de cifras con «Marcar todas como declaradas» al final. Ninguna cifra se repite entre las dos columnas: «Posiciones» solo sale con dos o más, o con «Sin instrumento». Con una sola, la ficha suma «Títulos» y, si hace falta, «Sin cotización» o el cambio de divisa, y el ticker de «Cotización» enlaza a su instrumento. Cada movimiento es una fila de una línea cuando su lista mide ≥ 36rem (icono en círculo `--color-panel2`, «16 nov · 2,98 × 101,25 €», con «Venta ·» delante solo en una venta y la comisión solo si la hubo, un punto de acento si no está declarado, títulos × precio y el total); más estrecha, el día y la comisión bajan a una segunda línea y los títulos van bajo el total. El año más reciente está abierto; los anteriores, plegados en una fila que los abre («2025 · 13 operaciones» y lo comprado y vendido). En el móvil, la cotización ocupa el sitio de la gráfica de arriba, con el ticker encima: el precio (o lo que vale la cuenta) a 38px, los periodos a todo el ancho y el gráfico se recorre manteniendo el dedo. Debajo van «Tu posición», una fila por cifra a todo el ancho (también «Peso en la cartera»), «Posiciones» si las hay y el botón secundario «Movimientos»; esa vista abre con los títulos en grande y centrados (38px) y, debajo, «Comprar» y «Vender» como botones redondos de 64px con su nombre.

## Números

- Dinero: `−1.234,56 €` (U+2212, punto de miles, coma decimal, espacio y €, dos decimales siempre).
- Precio medio de compra, la excepción a los dos decimales por ser un cálculo: menos decimales cuanto mayor es. Sin decimales desde 1.000 € (`56.789 €`), 2 desde 100 € (`123,46 €`), entre 2 y 4 sin ceros sobrantes desde 1 € (`70,784 €`) y, por debajo, los que pidan 4 cifras significativas (`0,00001234 €`). El precio de cada operación es el dato registrado y conserva todos sus decimales.
- Títulos que se tienen de un instrumento: menos decimales cuantos más son, sin ceros sobrantes. Ninguno desde 1.000 (`12.345.678`), hasta 2 desde 100, hasta 4 desde 1 y hasta 8 por debajo (`0,12345678`). Los títulos de cada operación conservan los suyos.
- Porcentaje: `+18,4 %`, siempre con signo y un decimal.
- En cifras grandes los céntimos bajan a 0.42em en `--color-muted` (0.4em en la cifra protagonista del móvil, que lleva tracking -0.045em).
- Columnas de importes alineadas a la derecha con `tabular-nums`.
- Un importe nunca se corta ni pisa a otro: cuando varios no caben en la misma línea, se apilan.
- En la cuadrícula de «El año», cada mes mide lo que su cifra más larga: si no cabe, las cifras de los meses bajan de 16px hasta 13px y, a partir de ahí, la cuadrícula se desplaza. En las barras de una categoría, el importe del límite tiene su propio margen a la derecha y no tapa ninguna barra.
- Fecha en formularios: `DD/MM/AAAA` (`06/10/2026`).

## Agent Prompt Guide

### Quick Color Reference

- text: #E6E1D7 (secundario #C4BEB3, etiquetas #9B958A)
- background: #1B1A18
- card surface: #232220 (hundido #2C2B28)
- border: #33312E (controles #47443F)
- primary action: #E8703F con texto #1B1A18
- gain / loss: #86CFA5 / #E99383
- temas claros: ver **Temas**; el acento como texto pasa a #A8431A (hueso) o #A8401A (melocotón)

### Example Component Prompts

1. **Cabecera de sección**: sobre #1B1A18, H1 «Movimientos» en Unbounded 700 `clamp(30px, 3.2cqi, 44px)`, line-height 1.1, letter-spacing -0.03em, #E6E1D7, y a la derecha la acción primaria. Sin etiqueta de fecha ni lede.
2. **Tarjeta de bloque**: fondo #232220, borde 1px #33312E, radio 22px, padding 24px, gap 16px. Título «Gasto por categoría» en Manrope 800 22px (18px en móvil). Filas con barra de 6px (pista #33312E, relleno #6F6A62) e importe en Unbounded 600 16px alineado a la derecha.
3. **Cifra protagonista**: «148.320» en Unbounded 700 56px, line-height 1.05, letter-spacing -0.035em, #E6E1D7, con «,57 €» a 0.42em en #9B958A; en la misma línea, a 12px, el delta «+18,4 %» en Manrope 800 14px #86CFA5, sin fondo.
4. **Barra de acciones**: botón primario «Guardar» (fondo #E8703F, texto #1B1A18, Unbounded 700 14px, min-height 44px, padding 0 24px, radio 999px) y a su lado «Cancelar» como texto subrayado (Manrope 800 14px #E6E1D7, underline con offset 4px, sin fondo ni borde, mismo alto).
5. **Fila de movimiento**: min-height 64px, padding 8px 0, borde superior 1px #33312E; círculo de 40px #2C2B28 con icono de 20px trazo 2; «Mercadona» en Manrope 700 16px y «Súper · hoy» en 13px #9B958A; a la derecha «−64,32 €» en Unbounded 600 16px tabular.

## Motion

| Nombre              | De                                                     | Duración                                       | Curva                                                                   | Uso                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anim-rise`         | `opacity: 0; translateY(14px)`                         | 520ms                                          | `cubic-bezier(0.22, 1, 0.36, 1)`                                        | Entrada de bloques, `delay: calc(var(--i) * 70ms)`                                                                                                                                                                                                                                                                                                    |
| `anim-sheet`        | `opacity: 0; translateY(48px)`                         | 380ms                                          | `cubic-bezier(0.32, 0.72, 0, 1)`                                        | Hojas inferiores del móvil                                                                                                                                                                                                                                                                                                                            |
| `anim-panel`        | `translateX(100%)`, entero y sin fundido               | 400ms; sale en 240ms                           | `cubic-bezier(0.32, 0.72, 0, 1)`; sale con `cubic-bezier(0.4, 0, 1, 1)` | Paneles laterales de escritorio (detalle, «Por confirmar»): entran desde su borde y salen por él. El contenido del panel de detalle (cabecera, cada bloque, pie) llega detrás: `opacity: 0; translateX(16px)`, 320ms con `--ease-out`, desde 120ms y 45ms entre bloques                                                                               |
| `anim-pop`          | `opacity: 0; scale(0.96) translateY(-6px)`             | 220ms                                          | `cubic-bezier(0.22, 1, 0.36, 1)`                                        | Popovers, origen arriba a la derecha                                                                                                                                                                                                                                                                                                                  |
| `anim-pop-side`     | `opacity: 0; translateX(-12px) scale(0.92)`            | 260ms                                          | `cubic-bezier(0.22, 1, 0.36, 1)`                                        | Popover junto a una fila: sale de su flecha (el origen de la transformación), hacia el lado contrario a la fila; si va antes de la tarjeta, `translateX(12px)`                                                                                                                                                                                        |
| `anim-fade`         | `opacity: 0`                                           | 260ms                                          | `ease-out`                                                              | Velos (el del alta, 240ms en móvil; todos salen en 200ms)                                                                                                                                                                                                                                                                                             |
| `anim-draw`         | `clip-path: inset(-10% 100% -10% -10%)`                | 1500ms, 120ms de retardo                       | `--ease-out`                                                            | Gráfico de evolución al montarse: la línea y su área se dibujan de izquierda a derecha                                                                                                                                                                                                                                                                |
| `anim-dot`          | `opacity: 0; scale(0.4)`                               | 320ms, 1000ms de retardo                       | `cubic-bezier(0.22, 1, 0.36, 1)`                                        | Punto de hoy, que se enciende cuando la línea llega                                                                                                                                                                                                                                                                                                   |
| `anim-wipe`         | `clip-path: inset(0 100% 0 0 round 999px)`             | 1100ms                                         | `--ease-out`                                                            | Barras de progreso que se dibujan hasta su valor; las de una lista, 140ms después de su fila                                                                                                                                                                                                                                                          |
| `anim-grow`         | `scale: 1 0`, desde la base                            | 700ms, 300ms + 90ms por fila + 45ms por mes    | `--ease-out`                                                            | Columnas de los seis meses en «Te quedan»                                                                                                                                                                                                                                                                                                             |
| `anim-stretch`      | `scale: 0 1`, desde el inicio                          | 1100ms, 220ms de retardo                       | `--ease-out`                                                            | Barras de reparto (ingresos de «Te quedan», cartera de Inversiones): crecen enteras, cada tramo en su proporción                                                                                                                                                                                                                                      |
| `anim-row`          | `opacity: 0; translate: 0 6px`                         | 420ms, 260ms + 35ms por fila (hasta la novena) | `cubic-bezier(0.22, 1, 0.36, 1)`                                        | Filas de una lista al entrar (inicio y libro mayor)                                                                                                                                                                                                                                                                                                   |
| `anim-swap`         | `opacity: 0; translate: 0 3px; blur(2px)`              | 260ms                                          | `cubic-bezier(0.22, 1, 0.36, 1)`                                        | Cifra que cambia en su sitio: la variación del periodo al cambiarlo, «Confirmado»                                                                                                                                                                                                                                                                     |
| Vista de una hoja   | alto de la hoja y cifra desde su sitio anterior        | 380ms; el contenido, fundido en 120ms y 240ms  | `cubic-bezier(0.32, 0.72, 0, 1)`                                        | «Por confirmar» entre la lista y la revisión: la cifra de la fila crece hasta la grande. De una cifra a la siguiente (compras, y toda **Cifra grande**), la cifra se desliza 32px de lado y el teclado no se mueve ni se atenúa. Igual entre las categorías y la revisión del presupuesto, y al pasar de ver a editar un movimiento o una suscripción |
| Alta / baja de fila | alto, relleno y filete desde 0 (o hasta 0) y `opacity` | 320ms al abrir, 240ms al plegar                | `--ease-out`                                                            | Una fila que se añade abre su hueco y una que sale se pliega; con más de tres a la vez (un filtro, otro mes), la lista cambia sin movimiento                                                                                                                                                                                                          |
| Reencuadre          | cada punto de su sitio en el marco viejo al del nuevo  | 700ms                                          | `--ease-out`                                                            | Cambio de periodo en los gráficos del inicio (ver **Gráfico de evolución**)                                                                                                                                                                                                                                                                           |
| Deslizar widget     | `translate` desde su casilla anterior                  | 280ms                                          | `--ease-out`                                                            | Los widgets que cambian de casilla al mover, redimensionar o quitar otro; el que cambia de tamaño no se desliza                                                                                                                                                                                                                                       |
| `.press`            | `scale(0.96)` al pulsar                                | 140ms                                          | `ease-out`                                                              | Todo control pulsable                                                                                                                                                                                                                                                                                                                                 |

**Móvil nativo.** Curvas `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` y `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`. Pulsar: `scale(0.97)` en 160ms con `--ease-out`. Entrada de bloques: 420ms con 50ms de escalonado, solo la primera vez que se abre la pantalla. Hoja de alta: crece desde su botón en 380ms y vuelve en 260ms (ver **Hoja / panel de alta**); el resto de hojas entran con `anim-sheet` y salen en 200ms. Velo: 240ms al entrar, 200ms al salir. FAB: `clip-path` y `transform` en 260ms. Aviso: `opacity` 180ms y `transform` 260ms. Las salidas son más rápidas que las entradas.

Todo dentro de `@media (prefers-reduced-motion: no-preference)`. Foco: `outline: 2px solid var(--color-accent-text)` en `:focus-visible` (la utilidad `outline-accent`; en los temas oscuros es el mismo acento); los campos de texto (`input`, `select`, `textarea`) no llevan anillo: su borde pasa a `--color-text` (regla global en `neon.css`). Hover solo en `@media (hover: hover) and (pointer: fine)`.

**Barras de desplazamiento.** El navegador desplaza y su barra se oculta; encima se dibuja una propia que no ocupa sitio (`NeonScrollArea`, y `NeonScrollBar` para la página y el menú lateral). Sus medidas son píxeles reales: deshace el zoom de escritorio. Zona sensible de 16px en el borde; pulgar de 4px a `--spacing-bond` del borde, `--color-text` al 40%; con el puntero, 8px al 50% sobre un carril al 6%; al arrastrar, 60%. Largo entre 32px y el 40% del carril. Pulsar el carril avanza un 90% de la vista en 260ms.

- **Ajuste del sistema:** si el sistema muestra siempre las barras, el pulgar se queda; si no, aparece al desplazar o con el puntero en la zona, al 30%, y se va a los 800ms en 200ms.
- **Contenido ancho:** la barra horizontal se queda al final de la ventana mientras el final de la tabla no se ve, con el pulgar opaco en `--color-ctrl-line` y un anillo de 2px `--color-panel`.
- **Filas hasta el borde (menús, selectores):** `lane` les deja un hueco de `--spacing-sibling` cuando desbordan.
- **Movimientos:** al arrastrar la barra de la página, una pastilla `--color-text` con texto `--color-bg` de 15px dice el mes que queda a su altura (`data-scroll-group`); se va en 140ms.
- **Barra nativa:** en táctil y en alto contraste. Los `select`, los `textarea` y las cajas pequeñas llevan la nativa fina de `neon.css`; las tiras horizontales la ocultan con `[scrollbar-width:none]`.

## Tokens en el código

Los valores de todos los tokens, por tema, están en `src/neon/styles/neon.css`.

## Distribución del inicio

La distribución del inicio se guarda como `dashboardLayout` en los ajustes del usuario mediante sync, incluidos los cambios sin conexión. Solo se guarda al terminar un gesto o una acción; las previsualizaciones no se persisten. `null` usa la distribución por defecto y una lista vacía conserva el inicio sin widgets. Restablecer vuelve a `null`. La copia JSON incluye la distribución. En la demo, los cambios viven en memoria.
