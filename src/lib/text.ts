/** A text as searches compare it: without case or accents, so «nomina» finds «Nómina». */
export function foldText(text: string): string {
  return text.toLocaleLowerCase('es').normalize('NFD').replace(/\p{M}/gu, '')
}
