import { useSectionNavigation } from './useSectionNavigation'

/** Takes the user to a setting that a section is missing. */
export function useSetupNavigation() {
  const { navigateTo } = useSectionNavigation()

  function editCategories(): void {
    navigateTo('settings', '#categorias')
  }

  return { editCategories }
}
