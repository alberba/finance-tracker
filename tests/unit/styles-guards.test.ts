import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { NEON_THEME_BACKGROUNDS } from '../../src/lib/client/neon-theme'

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

const srcDir = new URL('../../src/', import.meta.url)
const sourcePaths = readdirSync(srcDir, { recursive: true }) as string[]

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

const sourceFiles = sourcePaths
  .filter((path) => /\.(vue|astro|ts|js|css)$/.test(path))
  .map((path) => ({ path, text: readFileSync(new URL(path, srcDir), 'utf8') }))

describe('CSS variables', () => {
  it('only reads variables that some source defines', () => {
    const defined = new Set<string>()
    for (const { text } of sourceFiles) {
      // Declarations (`--x: …`) and names set from code (`'--x'`).
      for (const [, name] of text.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g)) defined.add(name)
      for (const [, name] of text.matchAll(/['"`](--[a-zA-Z][\w-]*)['"`]/g)) defined.add(name)
    }

    const undefinedReads = sourceFiles.flatMap(({ path, text }) =>
      // `var(--x)` in CSS and scoped styles, `bg-(--x)` in Tailwind classes.
      [...text.matchAll(/var\(\s*(--[a-zA-Z][\w-]*)|[a-z]-\((--[a-zA-Z][\w-]*)/g)]
        .map((match) => match[1] ?? match[2])
        .filter((name) => !name.startsWith('--tw-') && !defined.has(name))
        .map((name) => `${path}: ${name}`),
    )

    expect(undefinedReads).toEqual([])
  })
})

/**
 * Spacing (DESIGN.md, Espaciado): a margin, padding, gap or offset names the
 * relation it expresses with a token, so the same relation never gets two
 * sizes. Bare steps are left for the room an overlaid control takes (40px or
 * more) and `px` for overlapping a hairline.
 */
describe('spacing', () => {
  const SPACING =
    /(?<=^|[\s"'`:!])-?(?:gap(?:-[xy])?|space-[xy]|(?:scroll-)?[pm](?:[xytrblse]|bs|be)?|(?:top|right|bottom|left|start|end|inset)(?:-(?:x|y|s|e|bs|be))?)-(\d[\d.]*|\[[^\]\s]+\])(?=!?(?:["'`\s]|$))/g

  /** Fractions of a rem step and raw lengths; `em` follows the type and variables carry a token. */
  function isLoose(utility: string, value: string): boolean {
    if (value.startsWith('[')) {
      const lengths = [...value.matchAll(/([\d.]+)(px|rem)\b/g)].map(
        ([, size, unit]) => Number(size) * (unit === 'rem' ? 16 : 1),
      )
      // An arrow's half side and the like are geometry, only as an offset.
      if (/^-?(?:top|right|bottom|left|start|end|inset)/.test(utility)) return false
      return lengths.some((size) => size > 1 && size % 4 !== 0) || /\dv[wh]|\dcq|%/.test(value)
    }
    const step = Number(value)
    return step !== 0 && (step < 10 || !Number.isInteger(step))
  }

  it('names a relation in every spacing utility', () => {
    const loose = sourceFiles
      .filter(({ path }) => /\.(vue|astro|ts)$/.test(path))
      .flatMap(({ path, text }) =>
        [...text.matchAll(SPACING)]
          .filter(([utility, value]) => isLoose(utility, value))
          .map(([utility]) => `${path}: ${utility}`),
      )

    expect(loose).toEqual([])
  })
})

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

it.each(Object.entries(NEON_THEMES))(
  'the status bar of %s has the color of its background',
  (theme, selector) => {
    expect(NEON_THEME_BACKGROUNDS[theme as keyof typeof NEON_THEMES]).toBe(
      neonTokens(selector)['--color-bg'],
    )
  },
)

it.each(Object.entries(NEON_THEMES))(
  'the focus ring of %s stands out 3:1 from every surface',
  (_theme, selector) => {
    const [, ring] = /--outline-color-accent: var\((--[\w-]+)\)/.exec(neonCss) ?? []
    const tokens = neonTokens(selector)
    const low = NEON_SURFACES.filter(
      (surface) => contrastRatio(tokens[ring ?? '--color-accent'], tokens[surface]) < 3,
    )

    expect(low).toEqual([])
  },
)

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
