import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Code points at a section of DESIGN.md by its name: «DESIGN.md, «Cifra grande»».
// Renaming or pruning a section must not leave those pointers behind.
const NAME = String.raw`«((?:[^«»]|«[^»]*»)+)»`
const CITATION = new RegExp(String.raw`DESIGN\.md, ${NAME}`, 'g')

function citedSections(source: string): string[] {
  const unwrapped = source.replace(/\n\s*(?:\/\/|\*|#)?\s*/g, ' ')
  return [...unwrapped.matchAll(CITATION)].map((match) => match[1]!)
}

function designSections(design: string): Set<string> {
  const headings = [...design.matchAll(/^#{2,3} (.+?)(?: —.*)?$/gm)]
  const paragraphs = [...design.matchAll(/^(?:- )?\*\*(.+?)\.?\*\*/gm)]
  return new Set([...headings, ...paragraphs].map((match) => match[1]!))
}

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.(ts|vue|astro|css|mjs)$/.test(path))
    .map((path) => join(directory, path))
}

describe('secciones de DESIGN.md citadas en el código', () => {
  it('existen con ese nombre', () => {
    const sections = designSections(readFileSync('DESIGN.md', 'utf8'))
    const citations = ['src', 'scripts']
      .flatMap(sources)
      .flatMap((file) => citedSections(readFileSync(file, 'utf8')).map((name) => ({ file, name })))
    const missing = citations.filter(({ name }) => !sections.has(name))

    expect(citations).not.toEqual([])
    expect(missing).toEqual([])
  })
})
