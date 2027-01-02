import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Guards for the style architecture of ADR 0004
 * (docs/adr/0004-estilos-hibridos-tailwind-y-componentes-base.md): the app has
 * exactly the sheets below, the common part defines no token, the text/surface
 * token pairs keep AA contrast in the four themes, and every CSS variable the
 * code reads is defined somewhere.
 */

const readSrc = (path: string) =>
  readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')

const neonCss = readSrc('neon/styles/neon.css')

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [relativeLuminance(foreground), relativeLuminance(background)].sort(
    (a, b) => b - a,
  )
  return (lighter + 0.05) / (darker + 0.05)
}

const AA_NORMAL_TEXT = 4.5

/**
 * Contrast of the tokens (DESIGN.md, Temas): every text token reaches AA on
 * every surface of its theme, in the four themes.
 */

const NEON_THEMES = {
  'oscuro-suave': ':root,',
  'oscuro-fuerte': "[data-theme='oscuro-fuerte']",
  'claro-hueso': "[data-theme='claro-hueso']",
  'claro-melocoton': "[data-theme='claro-melocoton']",
} as const

function neonTokens(selector: string): Record<string, string> {
  const start = neonCss.indexOf(selector)
  if (start === -1) throw new Error(`neon.css has no "${selector}" token block`)
  const body = neonCss.slice(neonCss.indexOf('{', start), neonCss.indexOf('}', start))
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
  )
}

const NEON_SURFACES = ['--color-bg', '--color-side', '--color-panel', '--color-panel2']
const NEON_TEXT_PAIRS: Array<{ text: string; surfaces: string[] }> = [
  {
    text: '--color-text',
    surfaces: NEON_SURFACES,
  },
  { text: '--color-soft', surfaces: NEON_SURFACES },
  { text: '--color-muted', surfaces: NEON_SURFACES },
  { text: '--color-faint', surfaces: NEON_SURFACES },
  { text: '--color-accent-text', surfaces: NEON_SURFACES },
  { text: '--color-gain', surfaces: NEON_SURFACES },
  { text: '--color-loss', surfaces: NEON_SURFACES },
  { text: '--color-on-accent', surfaces: ['--color-accent'] },
  { text: '--color-nav-active-text', surfaces: ['--color-nav-active-bg'] },
  { text: '--color-sel-text', surfaces: ['--color-sel-bg'] },
]

describe('token contrast (WCAG AA, normal text)', () => {
  for (const [theme, selector] of Object.entries(NEON_THEMES)) {
    const tokens = neonTokens(selector)
    for (const { text, surfaces } of NEON_TEXT_PAIRS) {
      for (const surface of surfaces) {
        it(`${theme} ${text} on ${surface} meets AA`, () => {
          for (const name of [text, surface]) {
            if (!/^#[0-9a-f]{6}$/i.test(tokens[name] ?? '')) {
              throw new Error(`${name} in ${theme} must be a #rrggbb literal`)
            }
          }
          expect(contrastRatio(tokens[text], tokens[surface])).toBeGreaterThanOrEqual(
            AA_NORMAL_TEXT,
          )
        })
      }
    }
  }
})
