/** A text as searches compare it: without case or accents, so «nomina» finds «Nómina». */
export function foldText(text: string): string {
  return text.toLocaleLowerCase('es').normalize('NFD').replace(/\p{M}/gu, '')
}

/** Whether two names say the same: only case and spaces do not tell them apart. */
export function isSameName(a: string, b: string): boolean {
  const written = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
  return written(a) === written(b)
}
