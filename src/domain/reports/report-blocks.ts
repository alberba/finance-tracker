import { reportScreenLabels, type ReportScreen } from './diagnostic'

/**
 * Los bloques que se pueden señalar al reportar. La plantilla los marca con
 * `data-report-block="<id>"`. El nombre sale siempre de aquí y nunca del texto
 * de la pantalla, que puede llevar importes o cuentas: se publica en GitHub.
 */
export const reportBlocks = {
  'dashboard-month': 'Te quedan',
  'dashboard-wealth': 'Patrimonio',
  'dashboard-investments': 'Inversiones',
  'dashboard-recent': 'Movimientos',
  'dashboard-pending': 'Por confirmar',
  'dashboard-categories': 'Gasto por categoría',
  'dashboard-goals': 'Objetivos',
  'transactions-filters': 'Filtros',
  'transactions-ledger': 'Lista de movimientos',
  'transactions-summary': 'Resumen del filtro',
  'transactions-subscriptions': 'Suscripciones',
  'transactions-subscriptions-summary': 'Resumen de suscripciones',
  'budget-categories': 'Por categoría',
  'budget-remaining': 'Lo que queda',
  'budget-spent': 'Gastado',
  'budget-review': 'Cierre del mes',
  'budget-year': 'El año',
  'wealth-balance': 'Balance del mes',
  'wealth-evolution': 'Evolución',
  'wealth-mix': 'Dónde está',
  'wealth-holdings': 'Lo que tienes',
  'wealth-close': 'Cierre del mes',
  'wealth-history': 'Saldos por mes',
  'investment-figures': 'Rentabilidad',
  'investment-chart': 'Evolución',
  'investment-accounts': 'Cuentas',
  'investment-cards': 'Peor caída y comisiones',
  'investment-positions': 'Posiciones',
  'investment-movements': 'Operaciones',
  'investment-quote': 'Cotización',
  'goals-columns': 'Objetivos',
  'goals-selected': 'Objetivo seleccionado',
  'settings-cuentas': 'Cuentas',
  'settings-categorias': 'Categorías',
  'settings-recurrentes': 'Recurrentes',
  'settings-activos': 'Activos',
  'settings-pasivos': 'Pasivos',
  'settings-conexiones': 'Conexiones',
  'settings-preferencias': 'Preferencias',
  'settings-seguridad': 'Acceso y seguridad',
  'settings-cuenta': 'Cuenta',
  'settings-stock-events': 'Stock Events',
  'data-sync': 'Sincronización',
  'data-transfer': 'Entrada y salida',
  'data-import': 'Importación',
  'data-reconciliation': 'Conciliación',
  'data-danger': 'Borrar datos',
} as const

export type ReportBlock = keyof typeof reportBlocks

export function isReportBlock(value: string | undefined): value is ReportBlock {
  return value !== undefined && Object.hasOwn(reportBlocks, value)
}

/** «Dashboard › Inversiones», o solo la pantalla si no se señaló un bloque. */
export function reportPlace(screen: ReportScreen, block?: ReportBlock): string {
  const label = reportScreenLabels[screen]
  return block ? `${label} › ${reportBlocks[block]}` : label
}
