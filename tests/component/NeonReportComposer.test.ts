import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { REPORTER_COMMENT_MAX_LENGTH } from '../../src/domain/reports/reporter-comment'
import NeonReportComposer from '../../src/neon/sections/reports/NeonReportComposer.vue'

describe('NeonReportComposer', () => {
  it('avisa del límite de caracteres solo al acercarse', async () => {
    const wrapper = mount(NeonReportComposer, { props: { pending: false, error: '' } })
    const limit = `/${REPORTER_COMMENT_MAX_LENGTH}`

    await wrapper.get('textarea').setValue('Ocurre solo en móvil.')
    expect(wrapper.text()).not.toContain(limit)

    await wrapper.get('textarea').setValue('a'.repeat(REPORTER_COMMENT_MAX_LENGTH - 10))
    expect(wrapper.text()).toContain(limit)
  })
})
