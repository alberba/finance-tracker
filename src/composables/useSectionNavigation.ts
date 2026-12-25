import { getPathFromSection } from '../scripts/app/dashboard-section-routing'
import type { SectionId } from '../scripts/types'

/**
 * Moves the app to another section the way a nav click does: pushes its
 * route and lets the shell's popstate listener switch the section.
 */
export function useSectionNavigation() {
  /** `hash` names a part of the section («#categorias»). */
  function navigateTo(sectionId: SectionId, hash = ''): void {
    window.history.pushState(null, '', getPathFromSection(sectionId) + hash)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  /** «Mis reportes» vive fuera de `APP_SECTIONS`: su ruta la resuelve el shell. */
  function navigateToReports(issueNumber?: number): void {
    const query = issueNumber ? `?reporte=${issueNumber}` : ''
    window.history.pushState(null, '', `/reportes${query}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  return { navigateTo, navigateToReports }
}
