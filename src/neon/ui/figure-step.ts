/** One of the figures `NeonFigureSheet` goes through. */
export interface FigureStep<Key extends string = string> {
  key: Key
  title: string
  /** The short line over the title. */
  kicker?: string
  /** Its accessible name. */
  label: string
  /** The short name over the figure. */
  caption: string
  text: string
  placeholder?: string
  currency?: string
  decimals?: number
  signed?: boolean
  invalid?: boolean
  describedBy?: string
}
