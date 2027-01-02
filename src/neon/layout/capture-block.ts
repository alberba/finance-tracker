/** What is drawn over the page while reporting: it is not part of what is shown. */
const OWN_UI = '[data-report-tool], [data-report-highlight], #global-report-trigger'

/** Every figure of the copy, charts included: the picture is published on GitHub. */
export function hideFigures(root: Node): void {
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const text = texts.currentNode as Text
    if (text.parentElement?.tagName !== 'STYLE') text.data = text.data.replace(/\d/g, '•')
  }
  if (!(root instanceof Element)) return
  root.querySelectorAll('input, textarea').forEach((field) => {
    for (const name of ['value', 'placeholder']) {
      const value = field.getAttribute(name)
      if (value) field.setAttribute(name, value.replace(/\d/g, '•'))
    }
  })
}

/**
 * A picture of a block as it is on screen; of one taller than the window, the
 * part in view. Redrawn from the page's own elements, so no permission is asked.
 */
export async function captureBlock(
  element: HTMLElement,
  name: string,
  options: { hideFigures: boolean },
): Promise<File> {
  const { domToBlob } = await import('modern-screenshot')
  const zoom = Number(getComputedStyle(element).getPropertyValue('--ui-zoom')) || 1
  const rect = element.getBoundingClientRect()
  const tall = rect.height > window.innerHeight
  const blob = await domToBlob(element, {
    width: rect.width,
    height: tall ? window.innerHeight : rect.height,
    scale: Math.min(2, window.devicePixelRatio),
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    // The copy has no page around it: without the page's zoom its text would wrap elsewhere.
    style: {
      zoom: String(zoom),
      margin: '0',
      width: `${rect.width / zoom}px`,
      height: `${rect.height / zoom}px`,
      transform: tall ? `translateY(${Math.min(0, rect.top / zoom)}px)` : 'none',
    },
    filter: (node) => !(node instanceof Element && node.matches(OWN_UI)),
    onCloneNode: options.hideFigures ? hideFigures : null,
  })
  return new File([blob], `${name}.png`, { type: 'image/png' })
}

/** Something drawn over the picture, in percentages of it. */
export interface ShotMark {
  tool: 'ring' | 'cover'
  x: number
  y: number
  width: number
  height: number
}

/** The picture with its marks burnt in: what was covered is no longer in the file. */
export async function drawMarks(file: File, marks: readonly ShotMark[]): Promise<File> {
  if (marks.length === 0) return file
  const picture = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = picture.width
  canvas.height = picture.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No se pudo dibujar la captura.')
  context.drawImage(picture, 0, 0)
  const colors = getComputedStyle(document.documentElement)
  context.fillStyle = colors.getPropertyValue('--color-text')
  context.strokeStyle = colors.getPropertyValue('--color-accent')
  context.lineWidth = Math.max(3, picture.width / 200)
  for (const mark of marks) {
    const box = [
      (mark.x / 100) * picture.width,
      (mark.y / 100) * picture.height,
      (mark.width / 100) * picture.width,
      (mark.height / 100) * picture.height,
    ] as const
    if (mark.tool === 'cover') {
      context.fillRect(...box)
    } else {
      context.beginPath()
      context.roundRect(...box, context.lineWidth * 4)
      context.stroke()
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('No se pudo dibujar la captura.')
  return new File([blob], file.name, { type: 'image/png' })
}
