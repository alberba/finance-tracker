import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NeonConfirmDialog from '../../src/neon/ui/NeonConfirmDialog.vue'

function mountDialog() {
  return mount(NeonConfirmDialog, {
    props: { open: true, title: '¿Eliminar esta cuenta?', confirmLabel: 'Eliminar cuenta' },
    slots: { default: 'Cuenta Vacaciones. No se puede deshacer.' },
  })
}

describe('NeonConfirmDialog', () => {
  it('no se cierra mientras la acción trabaja', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ busy: true })

    await wrapper.get('dialog').trigger('cancel')

    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('cancela sin confirmar', async () => {
    const wrapper = mountDialog()

    await wrapper.findAll('button')[0].trigger('click')

    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
