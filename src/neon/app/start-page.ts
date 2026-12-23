import { getSectionFromPath, isReportsPath } from '../../scripts/app/dashboard-section-routing'
import { reportsLoader, sectionLoaders } from './section-loaders'

// The first render waits for the chunk of the page it opens: the shell asks for
// it first thing, not once the workspace has downloaded and mounted.
const { pathname } = window.location
const load = isReportsPath(pathname) ? reportsLoader : sectionLoaders[getSectionFromPath(pathname)]
void load().catch(() => undefined)
