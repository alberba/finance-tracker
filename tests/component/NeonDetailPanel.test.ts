import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NeonDetailPanel from '../../src/neon/ui/NeonDetailPanel.vue'
import { buttonByText } from '../helpers/buttons'

const cleanups: Array<() => void> = []

/** The panel with its model wired like a parent would, plus a button that «opens» it. */
function mountPanel(open = false, content = '<p>Vence mañana</p>') {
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
      default: content,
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
  })

  describe('cerrar sin querer con algo escrito', () => {
    const FORM = '<form><input name="nombre" /></form>'

    async function escape(dialog: HTMLDialogElement): Promise<void> {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
      await nextTick()
      await nextTick()
    }

    it('pregunta y, al seguir, deja lo escrito y el foco en su campo', async () => {
      const { wrapper, dialog } = mountPanel(true, FORM)
      const field = wrapper.get('input')
      field.element.focus()
      await field.setValue('Viaje')
      // As pressing the scrim does.
      field.element.blur()

      await escape(dialog)
      const question = wrapper.get<HTMLDialogElement>('[role="alertdialog"]')
      expect(question.element.open).toBe(true)
      expect(wrapper.emitted('update:open')).toBeUndefined()

      await buttonByText(wrapper, 'Seguir escribiendo').trigger('click')
      await nextTick()
      expect(question.element.open).toBe(false)
      expect(document.activeElement).toBe(field.element)
      expect(field.element.value).toBe('Viaje')

      await escape(dialog)
      await buttonByText(wrapper, 'Descartar').trigger('click')
      expect(wrapper.emitted('update:open')).toEqual([[false]])
    })

    it.each([
      [
        'tocar el velo',
        async (dialog: HTMLDialogElement) => {
          dialog.dispatchEvent(pointer('pointerdown', 500, 0))
          dialog.dispatchEvent(pointer('click', 500, 100))
          await nextTick()
        },
      ],
      [
        'arrastrar',
        (dialog: HTMLDialogElement) =>
          drag(dialog.querySelector('[data-sheet-handle]')!, [{ y: 200, at: 700 }]),
      ],
    ])('%s también pregunta, y la hoja vuelve a su sitio', async (_case, dismiss) => {
      stubFrame(false)
      const { wrapper, dialog } = mountPanel(true, FORM)
      await nextTick()
      stubHeight(dialog)
      await wrapper.get('input').setValue('Viaje')

      await dismiss(dialog)
      await nextTick()

      expect(wrapper.get<HTMLDialogElement>('[role="alertdialog"]').element.open).toBe(true)
      expect(wrapper.emitted('update:open')).toBeUndefined()
      expect(dialog.style.transform).not.toContain('200px')
    })

    it.each([
      ['no se ha tocado nada', FORM, false],
      ['lo cambiado se aplica al momento', '<input type="checkbox" />', true],
    ])('cierra sin preguntar si %s', async (_case, content, edit) => {
      const { wrapper, dialog } = mountPanel(true, content)
      if (edit) await wrapper.get('input').setValue(true)

      await escape(dialog)

      expect(wrapper.emitted('update:open')).toEqual([[false]])
    })
  })
})
