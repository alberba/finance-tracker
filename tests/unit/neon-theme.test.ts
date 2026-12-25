import { describe, expect, it } from 'vitest'

import {
  createNeonThemeController,
  type NeonThemeEnvironment,
} from '../../src/lib/client/neon-theme'

function fakeSystemScheme(prefersDark: boolean) {
  const listeners = new Set<(event: { matches: boolean }) => void>()
  const media = {
    matches: prefersDark,
    addEventListener: (_type: 'change', listener: (event: { matches: boolean }) => void) =>
      listeners.add(listener),
  }
  return {
    media,
    change(nextPrefersDark: boolean) {
      media.matches = nextPrefersDark
      listeners.forEach((listener) => listener({ matches: nextPrefersDark }))
    },
  }
}

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  }
}

function setup(
  options: {
    stored?: string
    prefersDark?: boolean
    storage?: NeonThemeEnvironment['storage']
  } = {},
) {
  const scheme = fakeSystemScheme(options.prefersDark ?? true)
  const storage =
    options.storage ??
    fakeStorage(options.stored === undefined ? {} : { 'neon-theme': options.stored })
  const root = { dataset: {} as DOMStringMap }
  const colorSchemeMeta = { content: 'light dark' }
  const controller = createNeonThemeController({
    storage,
    media: scheme.media,
    root,
    colorSchemeMeta,
  })
  return { controller, root, colorSchemeMeta, scheme, storage }
}

describe('theme controller', () => {
  it('keeps <meta name="color-scheme"> on the painted theme, so native UI is not left in the other scheme', () => {
    const { controller, colorSchemeMeta, scheme } = setup({ prefersDark: true })
    expect(colorSchemeMeta.content).toBe('dark')

    controller.setPreference('claro-hueso')
    expect(colorSchemeMeta.content).toBe('light')

    controller.setPreference('oscuro-fuerte')
    scheme.change(false)
    expect(colorSchemeMeta.content).toBe('dark')
  })
})
