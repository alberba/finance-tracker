import type { App } from 'vue'

import { pinia } from './stores/pinia'

let islands = 0

export default function setupVueApp(app: App): void {
  // Astro gives no prefix to a `client:only` island: without one, the `useId` of two islands repeat
  // and a dialog takes its name from another's element.
  app.config.idPrefix ??= `island${islands++}`
  app.use(pinia)
}
