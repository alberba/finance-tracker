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
})
