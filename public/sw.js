const CACHE_VERSION = 'finance-tracker-v8'
// The self-hosted faces are part of the shell: once installed, the app keeps
// Unbounded and Manrope offline even before the page requests them.
const APP_SHELL = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/apple-touch-icon.png',
  '/icons/pwa-192.png',
  '/icons/pwa-512.png',
  '/icons/pwa-maskable-192.png',
  '/icons/pwa-maskable-512.png',
  '/fonts/unbounded-latin-wght.woff2',
  '/fonts/manrope-latin-wght.woff2',
]

// What the installed app opens: the manifest's `start_url` and its shortcuts.
const LAUNCH_PAGES = ['/', '/movimientos', '/inversion']

// The name of every file in `/_astro/` (written by the build, in `astro.config.ts`).
const BUILD_FILES = '/build-files.json'

// On a stored page: the build it belongs to. Only a page stored with that whole build has it.
const BUILD_HEADER = 'X-Build'

// On a stored page: the server had another one, and its build could not be stored.
const BEHIND_HEADER = 'X-Behind'

// The proxy's answers while the app is down, and the maintenance notice.
const SERVER_DOWN = [502, 503, 504]

const SERVER_TIMEOUT_MS = 5000

// Another person's case, open only while the permission lasts: it never stays on this device.
const isSupportPage = (url) => url.pathname.startsWith('/soporte/')

// Cache reads ignore `Vary`: static assets can answer `Vary: Origin`, and the request that filled an entry need not carry
// the same headers as the CORS font request that reads it. Entries are keyed by
// URL.

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CACHE_VERSION).then((cache) => cache.addAll(APP_SHELL)),
      completeLaunchPages().catch(() => undefined),
    ]),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .keys()
        .then((keys) =>
          Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))),
        ),
      // Earlier workers stored them. A new CACHE_VERSION would also drop the pages the app opens offline.
      forgetSupportPages(),
      // The browser asks for the page while this worker is still starting up.
      self.registration.navigationPreload?.enable(),
    ]),
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  if (request.mode === 'navigate' && url.pathname === '/login') {
    // Whoever signs in next must not get, offline, a page rendered for the previous user.
    event.waitUntil(forgetPages())
  }

  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (url.pathname.startsWith('/api/') || isNeverKept(url)) {
    // Never cached. A navigation still takes the preloaded answer: left alone, the
    // browser asks again, and an OAuth callback or a mailed link only works once.
    if (request.mode === 'navigate') event.respondWith(fromNetwork(event))
    return
  }

  if (request.mode === 'navigate') {
    // Android covers the launch with the app's icon until the page paints. A reload
    // (`no-cache`) asks for what the server has now.
    const launch = LAUNCH_PAGES.includes(url.pathname) && !url.search && request.cache === 'default'
    event.respondWith(launch ? launchPage(event) : networkFirst(event))
    return
  }

  // A build file never changes under its name, so its copy needs no second look.
  event.respondWith(
    url.pathname.startsWith('/_astro/') ? cacheFirst(event) : staleWhileRevalidate(event),
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'CACHE_RESOURCE_URLS' || !Array.isArray(event.data.urls)) {
    return
  }

  event.waitUntil(cacheResourceUrls(event.data.urls))
})

function isNeverKept(url) {
  return url.pathname === '/login' || isSupportPage(url)
}

async function cacheResourceUrls(urls) {
  const cache = await caches.open(CACHE_VERSION)
  const sameOriginUrls = [...new Set(urls)]
    .slice(0, 100)
    .map((value) => new URL(value, self.location.origin))
    .filter(
      (url) =>
        url.origin === self.location.origin &&
        !url.pathname.startsWith('/api/') &&
        !isNeverKept(url) &&
        !url.searchParams.has('invitation'),
    )

  await Promise.allSettled(
    sameOriginUrls.map(async (url) => {
      const request = new Request(url, { credentials: 'same-origin' })
      const cached = await cache.match(request, { ignoreVary: true })
      if (cached && (!isPage(cached) || isComplete(cached))) return
      const forgotten = pagesForgotten
      const response = await fetch(request)
      if (response.ok && !response.redirected) {
        await store(cache, request, response, forgotten)
      }
    }),
  )
}

/**
 * The previous version of this worker stored pages without checking their files. Done on install,
 * while that one still answers, so that nobody waits for it.
 */
async function completeLaunchPages() {
  const cache = await caches.open(CACHE_VERSION)
  const stored = await Promise.all(LAUNCH_PAGES.map((path) => cache.match(path)))
  await cacheResourceUrls(LAUNCH_PAGES.filter((_path, index) => stored[index]))
}

function isPage(response) {
  return Boolean(response.headers.get('Content-Type')?.includes('text/html'))
}

function isComplete(page) {
  return page.headers.has(BUILD_HEADER)
}

function store(cache, request, response, forgotten) {
  return isPage(response)
    ? storePage(cache, request, response, forgotten)
    : cache.put(request, response)
}

let pagesForgotten = 0
let lastPageStored = Promise.resolve()

/**
 * One page at a time: during a deploy, two launches can bring different builds.
 * `forgotten` is the value of `pagesForgotten` when the page was requested.
 */
function storePage(cache, request, response, forgotten) {
  const stored = lastPageStored.then(async () => {
    const html = await response.text()
    const build = await (await fetch(BUILD_FILES, { cache: 'no-cache' })).json()
    await cacheBuild(cache, build, html)
    await keepBuild(cache, build)
    // The login opened meanwhile: this page is the previous user's.
    if (forgotten !== pagesForgotten) return
    const headers = new Headers(response.headers)
    headers.set(BUILD_HEADER, build.build)
    await cache.put(request, new Response(html, { headers }))
  })
  lastPageStored = stored.catch(() => undefined)
  return stored
}

/** Rejects unless the page is from this build and all its files, lazy sections too, end up in the cache. */
async function cacheBuild(cache, build, html) {
  for (const file of html.match(/\/_astro\/[^"'\s?&)]+\.(?:js|css)/g) ?? []) {
    if (!build.files.includes(file)) throw new Error(`${file} is not from the build ${build.build}`)
  }

  const cached = new Set((await cache.keys()).map(({ url }) => new URL(url).pathname))
  await Promise.all(
    build.files
      .filter((file) => !cached.has(file))
      .map(async (file) => {
        const request = new Request(new URL(file, self.location.origin))
        // The page that brought this build is still opening: its own requests go first.
        const response = await fetch(request, { priority: 'low' })
        if (!response.ok || response.redirected) throw new Error(`${file}: ${response.status}`)
        await cache.put(request, response)
      }),
  )
}

/**
 * Keeps a new build's file list, and drops the files that neither it nor the build of any stored
 * page uses. A build is kept whole: open tabs still load its chunks.
 */
async function keepBuild(cache, build) {
  const requests = await cache.keys()
  const known = requests
    .map(({ url }) => new URL(url))
    .filter(({ pathname }) => pathname === BUILD_FILES)
    .map(({ searchParams }) => searchParams.get('build'))
  if (known.includes(build.build)) return
  await cache.put(buildKey(build.build), new Response(JSON.stringify(build)))
  // Files from before the first known build may belong to an open tab: they wait for the next one.
  if (!known.length) return

  // The page about to be replaced is still stored, so the previous build is one of the kept.
  const kept = new Set([build.build])
  for (const request of requests) {
    const response = await cache.match(request, { ignoreVary: true })
    if (!response || !isPage(response)) continue
    if (isComplete(response)) kept.add(response.headers.get(BUILD_HEADER))
    else await cache.delete(request, { ignoreVary: true })
  }

  const used = new Set()
  for (const id of kept) {
    const list = await cache.match(buildKey(id))
    for (const file of (await list.json()).files) used.add(file)
  }
  await Promise.all(
    requests
      .filter(({ url }) => {
        const { pathname, searchParams } = new URL(url)
        return pathname === BUILD_FILES
          ? !kept.has(searchParams.get('build'))
          : pathname.startsWith('/_astro/') && !used.has(pathname)
      })
      .map((request) => cache.delete(request, { ignoreVary: true })),
  )
}

function buildKey(id) {
  return new Request(new URL(`${BUILD_FILES}?build=${id}`, self.location.origin))
}

async function forgetPages() {
  pagesForgotten += 1
  const cache = await caches.open(CACHE_VERSION)
  const requests = await cache.keys()
  await Promise.all(
    requests.map(async (request) => {
      const response = await cache.match(request, { ignoreVary: true })
      if (response && isPage(response)) await cache.delete(request)
    }),
  )
}

async function forgetSupportPages() {
  const cache = await caches.open(CACHE_VERSION)
  const requests = await cache.keys()
  await Promise.all(
    requests
      .filter((request) => isSupportPage(new URL(request.url)))
      .map((request) => cache.delete(request)),
  )
}

/** Stores a copy without holding the response back until it is written. */
function keepCopy(event, cache, response, forgotten) {
  if (response.ok && !response.redirected) {
    event.waitUntil(store(cache, event.request, response.clone(), forgotten).catch(() => undefined))
  }
}

async function fromNetwork(event) {
  return (await event.preloadResponse) || fetch(event.request)
}

/**
 * The stored copy of the page is for when the server is down, hung or out of reach; any other answer
 * is shown. A section opened from the menu has no copy: `/` carries the same app, which opens it.
 */
async function networkFirst(event) {
  const { request } = event
  const forgotten = pagesForgotten
  const network = fromNetwork(event)
  const timeout = new Promise((resolve) => setTimeout(resolve, SERVER_TIMEOUT_MS))
  const response = await Promise.race([network, timeout]).catch(() => undefined)
  const cache = await caches.open(CACHE_VERSION)

  if (!response || SERVER_DOWN.includes(response.status)) {
    const stored = (await cache.match(request, { ignoreVary: true })) ?? (await cache.match('/'))
    if (stored) {
      event.waitUntil(refreshPage(event, cache, network, forgotten).catch(() => undefined))
      return stored
    }
  }

  const answer = await network
  keepCopy(event, cache, answer, forgotten)
  return answer
}

/** Opens on the stored copy, without waiting for the server, and refreshes it for the next launch. */
async function launchPage(event) {
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(event.request, { ignoreVary: true })
  // A copy that may lack files, or that is behind the server, is only for when there is no network.
  if (!cached || !isComplete(cached) || cached.headers.has(BEHIND_HEADER))
    return networkFirst(event)
  event.waitUntil(
    refreshPage(event, cache, fromNetwork(event), pagesForgotten).catch(() => undefined),
  )
  return cached
}

/** Updates the copy of a page already shown from that copy. */
async function refreshPage({ request }, cache, network, forgotten) {
  const response = await network
  if (response.type === 'opaqueredirect') {
    // The session is over: whoever signs in next must not get these pages. The open one stays, since
    // it may hold a half-written form; its data requests get a 401 and it shows the notice.
    await forgetPages()
    return
  }
  if (!response.ok || response.redirected) return
  await store(cache, request, response, forgotten).catch(() => markBehind(cache, request))
}

/** A file that never arrives must not hold the app on an old version. */
async function markBehind(cache, request) {
  const page = await cache.match(request, { ignoreVary: true })
  if (!page) return
  const headers = new Headers(page.headers)
  headers.set(BEHIND_HEADER, '1')
  await cache.put(request, new Response(page.body, { headers }))
}

async function cacheFirst(event) {
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(event.request, { ignoreVary: true })
  if (cached) return cached
  const forgotten = pagesForgotten
  const response = await fetch(event.request)
  keepCopy(event, cache, response, forgotten)
  return response
}

async function staleWhileRevalidate(event) {
  const { request } = event
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(request, { ignoreVary: true })
  const forgotten = pagesForgotten
  const network = fetch(request)
    .then((response) => {
      keepCopy(event, cache, response, forgotten)
      return response
    })
    .catch(() => null)
  // The copy may answer first; the refresh still has to finish.
  event.waitUntil(network)

  return cached || (await network) || Response.error()
}
