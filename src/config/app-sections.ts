export const SECTION_ROUTE_MAP = {
  dashboard: '/dashboard',
  transactions: '/movimientos',
  budget: '/presupuesto',
  wealth: '/patrimonio',
  investment: '/inversion',
  goals: '/objetivos',
  settings: '/configuracion',
  data: '/datos',
} as const

export type SectionId = keyof typeof SECTION_ROUTE_MAP

export const ROUTE_SECTION_MAP: Record<string, SectionId> = Object.fromEntries(
  Object.entries(SECTION_ROUTE_MAP).map(([sectionId, routePath]) => [routePath, sectionId]),
) as Record<string, SectionId>

export function isSectionId(value: string): value is SectionId {
  return Object.prototype.hasOwnProperty.call(SECTION_ROUTE_MAP, value)
}

export interface AppSectionConfig {
  id: SectionId
  label: string
}

export const APP_SECTIONS: AppSectionConfig[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'transactions', label: 'Movimientos' },
  { id: 'budget', label: 'Presupuesto' },
  { id: 'wealth', label: 'Patrimonio' },
  { id: 'investment', label: 'Inversión' },
  { id: 'goals', label: 'Objetivos' },
  { id: 'settings', label: 'Configuración' },
  { id: 'data', label: 'Datos' },
]

/** The browser tab's title: «Movimientos · Finance Tracker». */
export function pageTitle(page: SectionId | 'reports'): string {
  const label = APP_SECTIONS.find((section) => section.id === page)?.label ?? 'Mis reportes'
  return `${label} · Finance Tracker`
}
