# El Instrumento es símbolo y mercado, y la Cuenta va en cada movimiento

Un Instrumento vivía en dos sitios: el catálogo compartido, identificado por proveedor y ticker, y
la ficha de cada persona, que guardaba en un JSON una copia del símbolo, el tipo, la divisa y la
fuente de precio, además de los títulos iniciales y una Cuenta fija (`alias`). Las copias
divergían, «BTC en Yahoo» y «BTC en CoinGecko» eran dos Instrumentos, Bitvavo no casaba `BTC` con
`BTC-EUR` y una compra podía quedarse con solo el texto del símbolo (#558).

Decidimos (#622):

- **Identidad.** Un Instrumento se identifica por su símbolo visible y su mercado (XDWH en Xetra
  no es XDWH en Londres; las criptos usan el mercado «cripto»). Proveedor y ticker no forman parte
  de la identidad.
- **Fuente de precio.** Proveedor y ticker se guardan una sola vez, en el catálogo. No hay fuente
  por persona: un ticker mal puesto se corrige en el catálogo para todos. Un Instrumento puede no
  tener fuente; entonces se valora al precio de su última compra o venta (en el
  mes en curso, por el cierre de su cuenta:
  [ADR 0013](0013-la-inversion-del-mes-en-curso-vale-lo-que-dice-el-mercado.md)).
- **Toda Operación apunta a un Instrumento.** Teclear un símbolo nuevo crea el Instrumento sin
  comprobar nada fuera, así que no hace falta que ningún proveedor lo conozca. Ya guardada
  la Operación, si el Instrumento no tiene fuente se busca su cotización y, si llega en su divisa, se
  queda con ella. Solo rellena un hueco del catálogo: nunca cambia la fuente que otra persona eligió. Una
  moneda sin su par («BTC») no la busca, porque Yahoo devuelve un valor de bolsa.
- **La Cuenta va en cada Operación, obligatoria.** Desaparece la Cuenta fija del Instrumento; un
  Instrumento puede tener Posiciones en varias Cuentas. El formulario propone la última Cuenta
  usada con ese Instrumento. Esto sustituye el orden de atribución del ADR 0011 (cuenta destino →
  cuenta del instrumento → categoría): ahora solo cuenta la del movimiento.
- **La Posición sale solo de movimientos.** Los títulos que ya se tenían antes de empezar a apuntar
  son un movimiento de apertura: fecha, títulos y precio de coste, sin dinero que salga de ninguna
  cuenta. Desaparecen los títulos iniciales y manuales de la ficha.

Las alternativas eran mantener la fuente de precio privada por persona (la copia que divergía) o
permitir Operaciones sin Instrumento (el texto suelto que había que vincular a mano). Las
cotizaciones manuales quedan fuera, y la tabla `market_quotes`, que nadie llenaba, se elimina.
