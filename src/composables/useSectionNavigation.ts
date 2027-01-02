import { getPathFromSection } from '../scripts/app/dashboard-section-routing'
import type { SectionId } from '../config/app-sections'

/**
 * Moves the app to another section the way a nav click does: pushes its
 * route and lets the shell's popstate listener switch the section.
 */
export function useSectionNavigation() {
  /** `part` names a part of the section («#categorias», «?instrumento=…»). */
  function navigateTo(sectionId: SectionId, part = ''): void {
    window.history.pushState(null, '', getPathFromSection(sectionId) + part)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  /** «Tus reportes» vive fuera de `APP_SECTIONS`: su ruta la resuelve el shell. */
  function navigateToReports(issueNumber?: number): void {
    const query = issueNumber ? `?reporte=${issueNumber}` : ''
    window.history.pushState(null, '', `/reportes${query}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  return { navigateTo, navigateToReports }
}
