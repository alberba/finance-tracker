export function normalizeText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim()
}

const TITLE_MIN_LENGTH = 5
const TITLE_MAX_LENGTH = 140

/**
 * El título de la issue sale de la primera frase de lo escrito. Si es demasiado
 * corta para decir algo («No va.»), sale del texto seguido.
 */
export function reportTitle(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const first = (text.trim().split(/\n|(?<=[.!?…])\s/)[0] ?? '').trim().replace(/\.$/, '')
  const title = first.length > 2 * TITLE_MIN_LENGTH ? first : flat
  if (title.length <= TITLE_MAX_LENGTH) return title
  const cut = title.slice(0, TITLE_MAX_LENGTH - 1)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : undefined)}…`
}

export function getValidationError(text: string): string | null {
  return text.trim().length < TITLE_MIN_LENGTH ? 'Cuéntalo con algo más de detalle.' : null
}
