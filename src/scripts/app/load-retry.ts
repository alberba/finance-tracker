/** Loads the data again; `app.ts`, which starts the app, sets it. */
let load: () => Promise<void> = async () => {}

export function setLoad(next: () => Promise<void>): void {
  load = next
}

/** «Reintentar» on the screen shown when no data could be loaded. */
export function retryLoad(): Promise<void> {
  return load()
}
