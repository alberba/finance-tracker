// Order matters: Edge and Opera also say «Chrome», Chrome says «Safari», and
// Android says «Linux».
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/Edg(?:e|A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/(?:Firefox|FxiOS)\//, 'Firefox'],
  [/(?:Chrome|CriOS)\//, 'Chrome'],
  [/Safari\//, 'Safari'],
]
const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X/, 'Mac'],
  [/Linux/, 'Linux'],
]

/** «Chrome en Linux» from a session's user agent, as far as it can tell. */
export function sessionDevice(userAgent: string | null | undefined): string {
  const find = (names: typeof BROWSERS) => names.find(([pattern]) => pattern.test(userAgent ?? ''))
  const browser = find(BROWSERS)?.[1] ?? 'Navegador desconocido'
  const system = find(SYSTEMS)?.[1]
  return system ? `${browser} en ${system}` : browser
}
