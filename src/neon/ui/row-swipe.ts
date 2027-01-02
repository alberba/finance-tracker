/**
 * Rules of a row that is swiped sideways (DESIGN.md, «Fila que se desliza»):
 * a soft swipe leaves the action of that side open as a button; a long or a
 * hard one does it on release.
 */

/** Where the finger went: swiping `right` uncovers the action on the left edge. */
export type SwipeSide = 'left' | 'right'

/** Width (px) of the button a soft swipe leaves open. */
export const OPEN_WIDTH = 136

/** Share of the row that, once swiped, does the action on release. */
const ACT_FRACTION = 0.5
/** Release speed (px/ms) of a hard swipe, and the travel (px) it needs. */
const ACT_VELOCITY = 0.8
const ACT_MIN_TRAVEL = 72
/** Travel (px) that leaves the button open, and the speed back that closes it. */
const OPEN_TRAVEL = 40
const CLOSE_VELOCITY = 0.2

export const sideOf = (offset: number): SwipeSide => (offset > 0 ? 'right' : 'left')

/** Whether releasing here does the action, however slow the finger. */
export function swipedFar(offset: number, width: number): boolean {
  return width > 0 && Math.abs(offset) >= width * ACT_FRACTION
}

/** What releasing does. `offset` (px) and `velocity` (px/ms) are positive to the right. */
export function swipeOutcome(
  offset: number,
  width: number,
  velocity: number,
): 'act' | 'open' | 'close' {
  const travel = Math.abs(offset)
  const outward = velocity * Math.sign(offset)
  // Pulled back at the last moment: the person changed their mind.
  if (outward < -CLOSE_VELOCITY) return 'close'
  if (swipedFar(offset, width)) return 'act'
  if (travel >= ACT_MIN_TRAVEL && outward >= ACT_VELOCITY) return 'act'
  return travel >= OPEN_TRAVEL ? 'open' : 'close'
}
