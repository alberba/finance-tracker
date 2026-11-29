import { onMounted, onUnmounted, ref } from 'vue'

export function useEntryShortcut(enabled: () => boolean, openEntry: () => void) {
  const modifier = ref('')

  function dismiss(): void {
    modifier.value = ''
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') dismiss()
    const modifierKey = event.key === 'Meta' || event.key === 'Control'
    const shortcut = event.key === 'Enter' && (event.metaKey || event.ctrlKey)
    if (!modifierKey && !shortcut) return
    if (
      !enabled() ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      (event.metaKey && event.ctrlKey) ||
      (event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.matches('input, textarea, select'))) ||
      document.querySelector('dialog:modal, [popover="auto"]:popover-open')
    ) {
      return
    }

    if (modifierKey && !event.repeat) {
      modifier.value =
        event.key === 'Meta' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
    }
    if (shortcut) {
      event.preventDefault()
      if (event.repeat) return
      dismiss()
      openEntry()
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Meta' || event.key === 'Control') dismiss()
  }

  onMounted(() => {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', dismiss)
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', dismiss)
  })

  return modifier
}
