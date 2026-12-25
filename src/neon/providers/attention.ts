import type { ConnectionAttention } from '../../domain/integrations/attention'

/** «1 operación por revisar». */
export function reviewsText(reviews: number): string {
  return `${reviews} ${reviews === 1 ? 'operación' : 'operaciones'} por revisar`
}

/** «Clave rechazada · 2 operaciones por revisar». */
export function attentionText({
  keyRejected,
  reviews,
}: Pick<ConnectionAttention, 'keyRejected' | 'reviews'>): string {
  return [
    ...(keyRejected ? ['Clave rechazada'] : []),
    ...(reviews ? [reviewsText(reviews)] : []),
  ].join(' · ')
}
