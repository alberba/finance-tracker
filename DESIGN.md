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

**Fuera de la escala.** Los pasos numéricos, desde 40px, reservan el sitio de un control superpuesto (`pe-12` con un icono dentro del campo, `inset-e-24` junto al botón de reportes). `px` solapa un filete. `em` separa cifras según su tipografía. La posición de una flecha o un punto es geometría. Los tamaños (alto de fila, de control, radios) no son espaciado. El lint (`spacing/no-loose-spacing`) rechaza cualquier otro valor y los nombres que no son un token.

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

Cápsula flotante de 64px de alto, a 12px de los lados y 16px del borde inferior, con fondo `--color-panel`, borde `--color-line`, radio completo y sombra `0 10px 24px oklch(0% 0 none / 0.35)`. Lleva las cuatro entradas (tres secciones y «Más») como iconos de 22px dentro de una píldora de 52×40px, repartidos a partes iguales; el nombre de cada sección va solo para lectores de pantalla. En reposo, icono `--color-muted`; el activo va en `--color-text` con `aria-current="page"` y su píldora se pinta con `color-mix(in oklch, var(--color-accent) 24%, transparent)`. Esa píldora es una sola marca que se desliza al ítem activo al cambiar de sección (`translate` en 420ms, `cubic-bezier(0.32, 0.72, 0, 1)`), mientras el icono pasa a `--color-text`; sin ítem activo (Tus reportes) se desvanece, y sin movimiento cambia de sitio en el acto. Los ítems se pulsan con `scale(0.97)`. La cápsula deja a su derecha el hueco del FAB; cuando el FAB se oculta, ocupa todo el ancho. Sus medidas no crecen con el tamaño de letra, para que las cuatro entradas quepan a 320px.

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

Todo es suave: superficies tonales, sin filetes marcados. Los campos van en `--color-panel2`, radio 16px, sin borde, con la etiqueta encima. La hoja o el modal crece desde el botón que lo abre, con su forma y su color, y vuelve a él al cerrarse; sin botón de origen entra con un fundido, sin imitar uno. Las medidas y los tiempos están en `src/neon/entry/`.

**Alta desde «Apuntar» en escritorio.** Modal de hasta 480px junto al botón, con velo ligero. El importe recibe el foco al abrir. El pie queda siempre a la vista, con «Guardar movimiento» y, como texto, «Guardar y añadir otro»; no hay «Cancelar», porque ya cierran el botón, Escape y el velo. Lo que viene puesto de la última operación (cuentas, categoría, hora) va plegado en una fila que lo resume y que se abre sola si falta algo. La fecha y el mes contable están siempre a la vista; si ese mes cae en otro año que la fecha, lo dice. En táctil, el desplegable de categorías no abre el teclado, que taparía la lista.

**Operación en otra divisa.** Con la moneda base no aparece nada más. Con otra, el total enseña siempre el importe en la moneda base y, debajo, la cuenta en la divisa. Nada cambia de sitio al llegar el cambio; si no se encuentra, se pide escribirlo.

**Alta de inversión sin lo necesario.** Si falta la cuenta o la categoría de inversión, la hoja no enseña los campos de la operación: pide ahí mismo lo que falta, una fila por requisito, y al crear el último aparecen los campos con lo creado ya elegido.

**Alta desde «Apuntar» en móvil.** Ocupa toda la pantalla y el importe se teclea en un teclado propio, no en el del sistema, para que nada tape los campos. Por eso sus medidas no crecen con el tamaño de letra. Todo va pegado al teclado, al alcance del pulgar. Una fila de operadores deja escribir una cuenta con un solo operador: al pulsar otro se resuelve la pendiente, y guardar usa el resultado aunque no se pulse «=». Ni la cifra ni el día cambian de sitio por haber cuenta. La edición de un pendiente y la inversión desde Inversión siguen en la hoja inferior.

**Editar y confirmar un pendiente.** Panel lateral en escritorio y hoja inferior arrastrable en móvil. Arrastrar más del 30 % de su alto, o un tirón, la cierra.

**Por confirmar.** Una sola hoja con dos vistas, la lista y la revisión de una fila. El único botón de la lista confirma lo que no necesita nada. Una compra enseña sus títulos y el precio que sale, en `--color-loss` si no cuadra con el mercado. Tras confirmar una compra pasa a la siguiente sin títulos. Si un proveedor ya la trajo, «Confirmar todo» la deja fuera y se pregunta antes de contarla dos veces. «Confirmar» está activo aunque falten los títulos: pulsarlo lleva el foco a lo que falta.

**Fila que se desliza** (`NeonSwipeRow`, en «Por confirmar»). A la derecha, «Confirmar» o «Revisar»; a la izquierda, «Saltar». Flojo, la fila se queda abierta con la acción como botón; pasada la mitad, o con un tirón, se hace al soltar, y volver atrás antes lo anula. El movimiento es un muelle que sigue al dedo y se puede agarrar a medias. Es solo un atajo: todo sigue estando al pulsar la fila. Saltar deja un **Aviso con deshacer**.

**Cerrar sin querer con algo escrito.** En cualquier hoja con formulario, si se ha escrito algo, Escape, «Atrás», el velo y el arrastre preguntan antes de descartar. La X, «Cancelar» y guardar no preguntan, porque son intencionados. Tampoco el buscador ni la puesta en marcha, que conservan el texto. Con un menú o un calendario abierto, Escape cierra primero ese. La regla vive en `useDiscardGuard`.

**Edición de un movimiento.** En móvil abre esta misma hoja como formulario; el detalle no se despliega en la lista. En una inversión, lo que se consulta poco (categoría, comisión, cambio, declarado) va en «Más datos», cerrado al abrir.

**Compras recurrentes.** Sus reglas se abren desde Inversión con las mismas filas y el mismo formulario que en Ajustes.

**Portada de Inversión en escritorio.** Tiene su propio **Selector de periodo** en el título, que cruza enero, y todo lo de la página es de ese periodo: la ganancia descuenta lo aportado desde que empezó, las cifras de arriba suman lo mismo que la tabla y, al recorrer el gráfico, pasan a ser las de ese mes. Cada etiqueta dice de qué periodo es. En la tabla, la línea de cada cuenta dibuja su ganancia desde cero, no su valor: así una aportación no parece una ganancia, y el color y la dirección dicen lo mismo. Las caídas y las comisiones solo salen cuando las hay. En móvil no hay selector ni comparación con el índice, y la ganancia es la total.

**Agrupación de la portada de Inversión.** Por cuenta, instrumento o tipo; se recuerda y se sincroniza. Por instrumento y por tipo la ganancia es la total y no hay línea, porque un instrumento sumado entre cuentas no tiene cierres propios en la portada.

**Hoja arrastrable.** La hoja que lleva una lista (Inversión) se arrastra por el borde superior: hacia arriba oculta el gráfico y deja la lista a toda altura, hacia abajo vuelve; tocar el agarre también alterna. La lista hace scroll dentro de la hoja.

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

Diálogo a pantalla completa, sin velo, con una pantalla por paso: la lista de pasos al lado en escritorio y una barra de progreso en móvil. Los pasos opcionales lo dicen y se pueden saltar. «Ahora no» está siempre a la vista, porque lo creado se guarda; cerrado antes de terminar, deja una línea para retomarlo. «Siguiente» no deja atrás una cuenta o inversión escrita sin añadir, y al volver a un paso lo escrito sigue ahí. El foco va al H1 de cada paso.

### Recorrido guiado

**Role:** enseñar dónde está cada cosa, distinto en escritorio y en móvil

Burbujas ancladas al control real, con el resto de la página bajo un velo y sin cambiar de sección. La burbuja lleva el estilo del **Popover**, una o dos frases y una flecha al control; si no cabe a un lado, pasa al otro. El foco va a cada burbuja y no sale de ella; Escape salta el recorrido y las flechas avanzan y retroceden. Un paso cuyo control no está en pantalla se salta.

### Señalar y reportar

**Role:** enviar un error o una mejora desde la pantalla donde se ve (`NeonReportPicker.vue`, `NeonReportForm.vue`)

«Reportar» es una pastilla flotante abajo a la derecha en escritorio; en móvil, «Reportar esta pantalla» en la hoja «Más». Al pulsarla, el bloque bajo el puntero o el foco queda recortado con un filete de acento de 2px y el resto de la página se oscurece. Una pastilla arriba dice qué se está señalando y ofrece «Toda la pantalla» y «Cancelar». Pulsar un bloque lo elige y no lo usa; el menú sigue funcionando para ir a señalar a otra sección. Escape cancela.

El formulario se abre al lado del bloque en escritorio, sin velo propio, y como hoja inferior en móvil. Es una nota: se escribe en la propia tarjeta, sin recuadro, con la captura del bloque ya puesta al lado. «Marcar» ensancha la misma tarjeta para rodear lo que falla o tapar lo que no se quiera enseñar; «Hecho» o Escape devuelven a la nota. Cada bloque nuevo de una página que se pueda señalar lleva `data-report-block` con un nombre fijo de `report-blocks.ts`: los reportes son públicos, así que nunca se manda el texto de la pantalla por sí solo. La captura se ve siempre antes de enviar, sale con las cifras tapadas y se puede quitar.

### Tus reportes

**Role:** seguimiento de lo enviado (`/reportes`), desde el menú de usuario o la hoja «Más»

Una bandeja de solo texto: una columna centrada de filas separadas por filetes, sin tarjetas, miniaturas ni panel lateral, en los grupos «Novedades», «En marcha» y «Cerrados» (solo los que tienen algo), cada uno con lo último primero. La fila lleva un signo, el título, lo último que se dijo en una línea y su fecha. El signo es un punto `--color-accent` si hay novedades, un aro `--color-muted` en marcha, un visto `--color-gain` al resolverse y un aspa `--color-muted` al descartarse; la palabra va en su `title` y para lectores de pantalla. Cada fila se abre en su sitio y solo hay una abierta; leerla o contestar no la mueve. Abierta, la conversación empieza por lo que envió la persona y los mensajes del mantenedor van sobre `--color-panel2`; la captura enviada va a la derecha con el sitio debajo, y en móvil, encima.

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

Escritorio (desde 981px, `--breakpoint-frame`): barra lateral fija de 236px y área principal fluida con `max-width: 1640px` centrado. Cada sección abre con su H1; una etiqueta encima o una línea debajo solo van si dicen algo que la pantalla no enseña (una fecha, un aviso), nunca para describir la sección. Móvil: barra superior, contenido en una columna, barra inferior flotante y, a su derecha, el FAB.

El marco cambia por ancho de ventana con **una sola media query**; el contenido no usa media queries, sino container queries sobre su contenedor (`container-type: inline-size`, tamaños fluidos en `cqi`); el tamaño táctil de 44px va por `pointer-coarse:`, no por ancho. Nada se decide por user-agent ni por detección de dispositivo.

Lo que sigue son decisiones de cada pantalla que el código no explica. Sus medidas, textos y orden están en los componentes.

**Configuración.** Enseña un apartado cada vez, el que dice la URL, para que los avisos de otras secciones puedan enlazar a él. Lo escrito sin guardar en un apartado espera a que se vuelva. Cada conexión lleva una frase corta; el detalle está en su panel.

**Stock Events.** Es la única conexión con página propia. Arriba, una frase con el estado y, si falla, el botón que lo resuelve. Un ticker rechazado se queda escrito con su error y la fila conserva el guardado.

**Conexión que pide atención.** Solo cuando la clave se rechaza o hay operaciones por revisar lo dicen su tarjeta, su panel e Inversión. En Inversión es una sola línea que dice una cosa, la clave antes que las revisiones, y lleva a donde se resuelve.

**Inicio en escritorio.** Los widgets ocupan casillas cuadradas enteras de una rejilla de seis columnas, con un mínimo propio, sin solaparse ni dejar filas vacías encima. Cada widget llena su caja: los gráficos se estiran y las listas muestran las filas que caben, nunca media fila ni scroll interno; las que no caben salen también del orden de lectura y del foco. Con un contenedor de menos de 56rem no hay casillas: se apilan en el orden de lectura. Cada fila es un botón completo que abre su detalle o su sección.

**Cabecera del inicio en escritorio.** Una sola línea, con el **Selector de periodo** dentro del título, que manda sobre las gráficas de Patrimonio e Inversiones. El título va en Manrope: Unbounded, de letra muy ancha, se lee estirado a ese tamaño. Con «Último mes» Patrimonio enseña solo una variación, porque la del periodo repetiría la del mes.

**Patrimonio en el inicio de escritorio.** La cifra y sus variaciones en una columna, apoyada en el pie del gráfico, y la evolución en el resto. Con la tarjeta estrecha, el gráfico baja debajo.

**Inversiones en el inicio de escritorio.** La misma estructura. La ganancia lleva siempre su base («sobre lo aportado») para que no choque con una línea que sube con cada aportación. El reparto de la cartera es una barra sin leyenda: cada tramo se nombra al señalarlo o con las flechas, en tonos que se distinguen de un vistazo y «Otros» siempre en gris.

**Gráfica a la izquierda.** Por defecto la gráfica va antes de las cifras y se puede cambiar por widget. El eje de importes sigue a las cifras: va en el lado que da a ellas.

**Edición del inicio.** Se entra y se sale con el lápiz del título. Los widgets quedan inertes y se mueven o redimensionan arrastrando o con las flechas (con Mayús, el tamaño); los demás se apartan en vivo y Escape descarta el gesto. Los que no están en el inicio esperan en un cajón que flota sin empujar la rejilla. Cada cambio se anuncia en una región `aria-live`.

**Patrimonio en móvil.** El patrimonio y el botón de cerrar el mes arriba; debajo, las cuentas por grupo en dos columnas. El cambio de una cuenta solo toma color cuando es grande (50 € o más y al menos el 5 % de lo que había). Si el mes anterior sigue sin cerrar, el botón es el suyo. La evolución y el reparto quedan para el escritorio.

**Portada de Patrimonio en escritorio.** El patrimonio de hoy sale en grande una sola vez. La gráfica enseña su cifra solo al recorrerla o al fijar un mes, con el hueco reservado para que nada salte. El peso y la procedencia de cada saldo están en el detalle de la cuenta.

**Balance por meses.** El año solo sale si no es el actual; en enero, diciembre lleva siempre el suyo. Un mes cerrado no tiene botón hasta que cambia un saldo. Mientras el mes no ha terminado, se avisa de que el cierre no incluirá lo que se apunte después. El color va en el grupo, no en cada cuenta.

**Motivo en el cierre del mes.** Una inversión sin resolver lleva debajo, nunca junto al importe, el primer motivo como enlace al sitio donde se resuelve; los demás y «Llevar a mano» se despliegan. Un motivo que nadie puede resolver en un sitio concreto va sin subrayar. Sin color de alerta. Al volver de resolverlo, el foco va al campo.

**Cuenta en el saldo.** El saldo de una cuenta se puede escribir como una cuenta, con varios operadores y × y ÷ primero; en todo lo que se suma o se guarda vale ya su resultado. El resultado flota bajo el campo sin mover las filas. Con el campo recién seleccionado, «+», «×» y «÷» siguen desde el saldo que hay, y «-» empieza uno negativo.

**Revisar el mes en móvil.** Una fila por categoría con sugerencia y solo una abierta. Al decidir se pliega y se abre la siguiente, con el foco. Un importe no válido no decide nada. Lo decidido y sin aplicar espera al salir y volver.

**Cabecera de detalle.** Al abrir un elemento de una sección, la barra superior queda solo con la flecha y el símbolo, en móvil y en escritorio. Dentro de la pantalla no se repiten.

**Detalle de un activo en escritorio.** Dos columnas: la cotización y los movimientos, y la ficha de la posición, fija al desplazar. Ninguna cifra se repite entre las dos. El estado de la cotización solo se etiqueta si es «Retrasado» o «Sin cotización», nunca por tener el mercado cerrado. Sin un símbolo único se dibuja la evolución de la cuenta, porque los precios de instrumentos distintos no comparten línea. El año más reciente está abierto y los anteriores, plegados con su resumen. En el móvil, la cotización ocupa el sitio de la gráfica de arriba.

**Split por revisar.** Un aviso en «Tu posición», sin color de alerta, con qué revisar y «Revisado», que lo quita en todos los dispositivos hasta el siguiente split. Nunca cambia títulos ni importes. Con varios, uno cada vez.

**Venta sin títulos.** Vender más títulos de los que había ese día se pregunta con la cifra, y ofrece registrar la apertura que falta y volver a la venta escrita. El enlace no sale si la cuenta tiene un saldo inicial o un cierre sin apertura: esos títulos ya estaban dentro.

**Compra que el proveedor ya trajo.** Apuntar a mano una operación igual a una importada se pregunta, con «No apuntarla» como botón primario, porque contaría dos veces.

**Conciliación.** A la vista, lo que identifica la operación y el motivo; el precio, la comisión y el identificador, en «Detalle». Lo apuntado sin conexión que puede estar repetido no se pudo preguntar al guardar, así que se pregunta aquí: «Es la misma» o «Son dos».

**Cambiar la moneda.** Con importes guardados se pregunta, con un ejemplo de que los importes no se convierten. Sin importes cambia sin preguntar.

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
