import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NeonDetailPanel from '../../src/neon/ui/NeonDetailPanel.vue'

const cleanups: Array<() => void> = []

/** The panel with its model wired like a parent would, plus a button that «opens» it. */
function mountPanel(open = false) {
  const opener = document.createElement('button')
  opener.textContent = 'Abrir detalle'
  document.body.append(opener)
  const wrapper = mount(NeonDetailPanel, {
    attachTo: document.body,
    props: {
      open,
      title: 'Alquiler',
      kicker: 'Pendiente',
      'onUpdate:open': (value: boolean) =>
        wrapper.setProps({ open: value } as Record<string, unknown>),
    },
    slots: {
      default: '<p>Vence mañana</p>',
      footer: '<button type="button">Confirmar</button>',
    },
  })
  cleanups.push(() => {
    wrapper.unmount()
    opener.remove()
  })
  const dialog = wrapper.get('dialog').element as HTMLDialogElement
  return { wrapper, dialog, opener }
}

/** A sheet 400px tall at the left of the viewport: happy-dom has no layout. */
function stubHeight(dialog: HTMLDialogElement, height = 400) {
  dialog.getBoundingClientRect = () =>
    ({
      left: 0,
      right: 360,
      top: 0,
      bottom: height,
      height,
      width: 360,
    }) as DOMRect
}

function pointer(
  type: string,
  clientY: number,
  timeStamp: number,
  { pointerId = 1, clientX = 0, button = 0 } = {},
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: clientX },
    clientY: { value: clientY },
    button: { value: button },
    pointerId: { value: pointerId },
    timeStamp: { value: timeStamp },
  })
  return event
}

function point(type: string, clientX: number, clientY: number): Event {
  return pointer(type, clientY, 0, { clientX })
}

async function drag(handle: Element, moves: Array<{ y: number; at: number }>): Promise<void> {
  handle.dispatchEvent(pointer('pointerdown', 100, 0))
  for (const move of moves) handle.dispatchEvent(pointer('pointermove', 100 + move.y, move.at))
  const last = moves[moves.length - 1]
  handle.dispatchEvent(pointer('pointerup', 100 + last.y, last.at))
  await nextTick()
}

/** Pretends the window is as wide as `frame` (desktop) or narrower (sheet). */
function stubFrame(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') ? desktop : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

describe('NeonDetailPanel', () => {
  it('cada panel se nombra por su título aunque viva en otra app de la página', () => {
    // Two islands are two Vue apps: ids generated in each one repeat.
    const first = mount(NeonDetailPanel, {
      attachTo: document.body,
      props: { open: false, title: 'Por confirmar' },
    })
    const second = mount(NeonDetailPanel, {
      attachTo: document.body,
      props: { open: false, title: 'Buscar movimientos' },
    })
    cleanups.push(
      () => first.unmount(),
      () => second.unmount(),
    )

    expect(first.get('dialog').attributes('aria-label')).toBe('Por confirmar')
    expect(second.get('dialog').attributes('aria-label')).toBe('Buscar movimientos')
  })

  it('es un diálogo modal con nombre que se abre al pedirlo', async () => {
    const { wrapper, dialog } = mountPanel()
    expect(dialog.open).toBe(false)

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()

    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('aria-label')).toBe('Alquiler')
  })

  it('pide cerrarse con su botón', async () => {
    const { wrapper } = mountPanel(true)
    await nextTick()

    await wrapper.get('button[aria-label="Cerrar"]').trigger('click')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('pide cerrarse con Escape sin dejar que el navegador la cierre por su cuenta', async () => {
    const { wrapper, dialog } = mountPanel(true)
    await nextTick()
    const cancel = new Event('cancel', { cancelable: true })

    dialog.dispatchEvent(cancel)

    expect(cancel.defaultPrevented).toBe(true)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('pide cerrarse al pulsar el velo y no al pulsar el contenido', async () => {
    const { wrapper, dialog } = mountPanel(true)
    await nextTick()
    stubHeight(dialog)

    await wrapper.get('p').trigger('click')
    expect(wrapper.emitted('update:open')).toBeUndefined()

    dialog.dispatchEvent(point('pointerdown', 500, 10))
    dialog.dispatchEvent(point('click', 500, 10))
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('no se cierra si la pulsación empieza dentro y termina en el velo', async () => {
    // Selecting text or dragging a control out of the panel: the browser
    // dispatches the click on the dialog, the common ancestor.
    const { wrapper, dialog } = mountPanel(true)
    await nextTick()
    stubHeight(dialog)

    wrapper.get('p').element.dispatchEvent(point('pointerdown', 100, 100))
    dialog.dispatchEvent(point('click', 500, 10))
    await nextTick()

    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('no se cierra si la pulsación empieza en el velo y termina dentro', async () => {
    const { wrapper, dialog } = mountPanel(true)
    await nextTick()
    stubHeight(dialog)

    dialog.dispatchEvent(point('pointerdown', 500, 10))
    dialog.dispatchEvent(point('click', 100, 100))
    await nextTick()

    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('devuelve el foco al elemento que lo abrió al cerrarse', async () => {
    const { wrapper, dialog, opener } = mountPanel()
    opener.focus()

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()
    expect(dialog.open).toBe(true)
    ;(wrapper.get('button[aria-label="Cerrar"]').element as HTMLElement).focus()

    await wrapper.setProps({ open: false } as Record<string, unknown>)
    // It slides out first (200ms), then closes and hands the focus back.
    await vi.waitFor(() => expect(dialog.open).toBe(false))

    expect(document.activeElement).toBe(opener)
  })

  it('reabrir mientras se está cerrando cancela la salida y no la deja a medias', async () => {
    stubFrame(false)
    const { wrapper, dialog } = mountPanel(true)
    await nextTick()
    // Paused, the exit cannot end by itself on a slow machine: only a cancel takes it away.
    const animate = dialog.animate.bind(dialog)
    dialog.animate = (...args) => {
      const animation = animate(...args)
      animation.pause()
      return animation
    }

    await wrapper.setProps({ open: false } as Record<string, unknown>)
    await nextTick()
    expect(dialog.open).toBe(true)
    expect(dialog.getAnimations().length).toBeGreaterThan(0)

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()
    await nextTick()

    expect(dialog.open).toBe(true)
    expect(dialog.getAnimations()).toHaveLength(0)
  })

  describe('arrastrar la hoja (móvil)', () => {
    beforeEach(() => stubFrame(false))

    it('cierra al arrastrar el agarre más del 30 % de su alto', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)

      await drag(wrapper.get('[data-sheet-handle]').element, [
        { y: 60, at: 300 },
        { y: 130, at: 700 },
      ])

      expect(wrapper.emitted('update:open')).toEqual([[false]])
    })

    it('cierra con un tirón rápido aunque recorra poco', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)

      // 40px in 100ms: 0,4 px/ms, far above 0,11, and only 10 % of the height.
      await drag(wrapper.get('[data-sheet-handle]').element, [{ y: 40, at: 100 }])

      expect(wrapper.emitted('update:open')).toEqual([[false]])
    })

    it('vuelve a su sitio si se suelta despacio y por debajo del 30 %', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)

      await drag(wrapper.get('[data-sheet-handle]').element, [{ y: 40, at: 2000 }])

      expect(wrapper.emitted('update:open')).toBeUndefined()
      expect(dialog.open).toBe(true)
    })

    it('un temblor corto al pulsar la cabecera no la mueve ni la cierra', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)
      const handle = wrapper.get('[data-sheet-handle]').element

      handle.dispatchEvent(pointer('pointerdown', 100, 0))
      handle.dispatchEvent(pointer('pointermove', 104, 20))
      handle.dispatchEvent(pointer('pointerup', 105, 30))
      await nextTick()

      expect(wrapper.emitted('update:open')).toBeUndefined()
      expect(dialog.style.transform).toBe('')
    })

    it('un dedo que se paró antes de levantarse no es un tirón', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)
      const handle = wrapper.get('[data-sheet-handle]').element

      handle.dispatchEvent(pointer('pointerdown', 100, 0))
      handle.dispatchEvent(pointer('pointermove', 140, 100)) // 0,4 px/ms…
      handle.dispatchEvent(pointer('pointerup', 140, 900)) // …but it lifted 800ms later
      await nextTick()

      expect(wrapper.emitted('update:open')).toBeUndefined()
    })

    it('un gesto cancelado por el sistema no la cierra', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)
      const handle = wrapper.get('[data-sheet-handle]').element

      handle.dispatchEvent(pointer('pointerdown', 100, 0))
      handle.dispatchEvent(pointer('pointermove', 300, 50))
      handle.dispatchEvent(pointer('pointercancel', 300, 60))
      await nextTick()

      expect(wrapper.emitted('update:open')).toBeUndefined()
    })

    it('arrastrar hacia arriba nunca la cierra', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)

      await drag(wrapper.get('[data-sheet-handle]').element, [{ y: -300, at: 50 }])

      expect(wrapper.emitted('update:open')).toBeUndefined()
    })

    it('el botón de cerrar de la cabecera no arranca un arrastre', async () => {
      const { wrapper, dialog } = mountPanel(true)
      await nextTick()
      stubHeight(dialog)

      await drag(wrapper.get('button[aria-label="Cerrar"]').element, [{ y: 300, at: 50 }])

      expect(wrapper.emitted('update:open')).toBeUndefined()
    })
  })

  it('como panel lateral de escritorio no se arrastra', async () => {
    stubFrame(true)
    const { wrapper, dialog } = mountPanel(true)
    await nextTick()
    stubHeight(dialog)

    await drag(wrapper.get('[data-sheet-handle]').element, [{ y: 300, at: 50 }])

    expect(wrapper.emitted('update:open')).toBeUndefined()
  })
})
