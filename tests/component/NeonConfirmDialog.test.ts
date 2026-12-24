import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import NeonConfirmDialog from '../../src/neon/ui/NeonConfirmDialog.vue'

function mountDialog() {
  return mount(NeonConfirmDialog, {
    props: { open: true, title: '¿Eliminar esta cuenta?', confirmLabel: 'Eliminar cuenta' },
    slots: { default: 'Cuenta Vacaciones. No se puede deshacer.' },
  })
}

describe('NeonConfirmDialog', () => {
  it('es un alertdialog con el título, la consecuencia y las dos acciones', () => {
    const wrapper = mountDialog()
    const dialog = wrapper.get('dialog')

    expect(dialog.attributes('role')).toBe('alertdialog')
    expect(dialog.text()).toContain('¿Eliminar esta cuenta?')
    expect(dialog.text()).toContain('Cuenta Vacaciones. No se puede deshacer.')
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
      'Cancelar',
      'Eliminar cuenta',
    ])
  })

  it('confirma y se cierra con la acción', async () => {
    const wrapper = mountDialog()

    await wrapper.findAll('button')[1].trigger('click')

    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('con otro paso detrás sigue abierto, y no se cierra mientras trabaja', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ staysOpen: true })

    await wrapper.findAll('button')[1].trigger('click')
    await wrapper.setProps({ busy: true })
    await wrapper.get('dialog').trigger('cancel')

    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('cancela sin confirmar', async () => {
    const wrapper = mountDialog()

    await wrapper.findAll('button')[0].trigger('click')

    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})

function point(type: string, clientX: number, clientY: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: clientX },
    clientY: { value: clientY },
    button: { value: 0 },
    pointerId: { value: 1 },
  })
  return event
}

describe('NeonConfirmDialog: velo', () => {
  it('solo cierra si la pulsación empieza y termina en el velo', async () => {
    const wrapper = mountDialog()
    await nextTick()
    const dialog = wrapper.get('dialog').element as HTMLDialogElement
    dialog.getBoundingClientRect = () =>
      ({ left: 100, right: 500, top: 100, bottom: 300, width: 400, height: 200 }) as DOMRect

    wrapper.get('p').element.dispatchEvent(point('pointerdown', 200, 150))
    dialog.dispatchEvent(point('click', 600, 10))
    await nextTick()
    expect(wrapper.emitted('update:open')).toBeUndefined()

    dialog.dispatchEvent(point('pointerdown', 600, 10))
    dialog.dispatchEvent(point('click', 600, 10))
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
