import type { BudgetType } from '../model'

const CATEGORY_EMOJI_MAP: Record<string, string> = {
  nomina: '💼',
  reventa: '🔁',
  extra: '✨',
  comida: '🍽️',
  coche: '🚗',
  comerfuera: '🍔',
  ocio: '🎉',
  ropa: '👕',
  suscripciones: '📺',
  deporte: '🏃',
  viajes: '✈️',
  transporte: '🚌',
  regalo: '🎁',
  salud: '🏥',
  otros: '📦',
  fondosindexados: '📈',
  oro: '🥇',
  etfplata: '🥈',
  etfaged: '📊',
  etfxdwh: '📊',
  etfsxrs: '📊',
  etfiqqi: '📊',
  acciones: '🏢',
  crypto: '₿',
  sincategoria: '🏷️',
}

const TYPE_FALLBACK_EMOJI: Record<BudgetType, string> = {
  income: '💰',
  expense: '💸',
  saving: '🐖',
  investment: '📈',
}

/**
 * The emoji of a category: the user's override stored on the category
 * itself (#607) when there is one, otherwise the built-in map by name and
 * the type's default. The defaults are unchanged by the id migration.
 */
export function getCategoryEmoji(
  type: BudgetType,
  category: string,
  override?: string | null,
): string {
  const cleanCategory = String(category || '').trim()
  if (override) {
    return override
  }
  if (!cleanCategory) {
    return TYPE_FALLBACK_EMOJI[type]
  }

  return CATEGORY_EMOJI_MAP[normalizeKey(cleanCategory)] || TYPE_FALLBACK_EMOJI[type]
}

export function decorateCategoryLabel(
  type: BudgetType,
  category: string,
  override?: string | null,
): string {
  const cleanCategory = String(category || '').trim()
  if (!cleanCategory) {
    return `${TYPE_FALLBACK_EMOJI[type]} Sin categoría`
  }

  return `${getCategoryEmoji(type, cleanCategory, override)} ${cleanCategory}`
}

function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}
