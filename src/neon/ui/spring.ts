/** Motion that a finger hands over: it starts at the finger's speed and can be caught midway. */

function reducedMotion(): boolean {
  return typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches
}

interface SpringOptions {
  from: number
  to: number
  /** Starting speed, in units per ms. */
  velocity?: number
  stiffness?: number
  damping?: number
}

/** Steps per frame, so a stiff spring stays stable when a frame is late. */
const SUBSTEPS = 4
const MAX_FRAME_S = 0.032

/** Moves a value with a spring, calling `set` each frame. Returns what stops it where it is. */
export function spring(options: SpringOptions, set: (value: number) => void): () => void {
  const { from, to, velocity = 0, stiffness = 380, damping = 28 } = options
  if (reducedMotion()) {
    set(to)
    return () => undefined
  }
  const rest = Math.abs(to - from) / 500 || 0.001
  let value = from
  let speed = velocity * 1000
  let last: number | null = null
  let frame = requestAnimationFrame(function step(now) {
    const elapsed = Math.min(MAX_FRAME_S, last === null ? 0 : (now - last) / 1000)
    last = now
    for (let i = 0; i < SUBSTEPS; i++) {
      const dt = elapsed / SUBSTEPS
      speed += (-stiffness * (value - to) - damping * speed) * dt
      value += speed * dt
    }
    if (elapsed > 0 && Math.abs(value - to) <= rest && Math.abs(speed) <= rest * 30) return set(to)
    set(value)
    frame = requestAnimationFrame(step)
  })
  return () => cancelAnimationFrame(frame)
}
