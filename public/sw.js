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

// Another person's case, open only while the permission lasts: it never stays on this device.
const isSupportPage = (url) => url.pathname.startsWith('/soporte/')

// Cache reads ignore `Vary`: static assets can answer `Vary: Origin`, and the request that filled an entry need not carry
// the same headers as the CORS font request that reads it. Entries are keyed by
// URL.

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_VERSION).then((cache) => cache.addAll(APP_SHELL)))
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

  if (url.pathname.startsWith('/api/') || url.pathname === '/login' || isSupportPage(url)) {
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

async function cacheResourceUrls(urls) {
  const cache = await caches.open(CACHE_VERSION)
  const sameOriginUrls = [...new Set(urls)]
    .slice(0, 100)
    .map((value) => new URL(value, self.location.origin))
    .filter(
      (url) =>
        url.origin === self.location.origin &&
        !url.pathname.startsWith('/api/') &&
        url.pathname !== '/login' &&
        !isSupportPage(url) &&
        !url.searchParams.has('invitation'),
    )

  await Promise.allSettled(
    sameOriginUrls.map(async (url) => {
      const request = new Request(url, { credentials: 'same-origin' })
      if (await cache.match(request, { ignoreVary: true })) {
        return
      }
      const response = await fetch(request)
      if (response.ok && !response.redirected) {
        await cache.put(request, response)
      }
    }),
  )
}

async function forgetPages() {
  const cache = await caches.open(CACHE_VERSION)
  const requests = await cache.keys()
  await Promise.all(
    requests.map(async (request) => {
      const response = await cache.match(request, { ignoreVary: true })
      if (response?.headers.get('Content-Type')?.includes('text/html')) await cache.delete(request)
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
function keepCopy(event, cache, response) {
  if (response.ok && !response.redirected) {
    event.waitUntil(cache.put(event.request, response.clone()).catch(() => undefined))
  }
}

async function fromNetwork(event) {
  return (await event.preloadResponse) || fetch(event.request)
}

async function networkFirst(event) {
  const { request } = event
  const cache = await caches.open(CACHE_VERSION)
  try {
    const response = await fromNetwork(event)
    keepCopy(event, cache, response)
    return response
  } catch {
    return (await cache.match(request)) || (await cache.match('/'))
  }
}

/** Opens on the stored copy, without waiting for the server, and refreshes it for the next launch. */
async function launchPage(event) {
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(event.request, { ignoreVary: true })
  if (!cached) return networkFirst(event)
  event.waitUntil(refreshLaunchPage(event, cache).catch(() => undefined))
  return cached
}

async function refreshLaunchPage(event, cache) {
  const { request } = event
  const response = await fromNetwork(event)
  if (response.type === 'opaqueredirect') {
    // The session is over: drop the copy and let the open page follow the server to the login.
    await cache.delete(request, { ignoreVary: true })
    const client = await self.clients.get(event.resultingClientId)
    await client?.navigate(request.url)
    return
  }
  if (!response.ok || response.redirected) return
  // After a deploy the new page names new files: bring them before the page that needs them.
  const html = await response.clone().text()
  await cacheResourceUrls(html.match(/\/_astro\/[^"'\s?&)]+\.(?:js|css)/g) ?? [])
  await cache.put(request, response)
}

async function cacheFirst(event) {
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(event.request, { ignoreVary: true })
  if (cached) return cached
  const response = await fetch(event.request)
  keepCopy(event, cache, response)
  return response
}

async function staleWhileRevalidate(event) {
  const { request } = event
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(request, { ignoreVary: true })
  const network = fetch(request)
    .then((response) => {
      keepCopy(event, cache, response)
      return response
    })
    .catch(() => null)
  // The copy may answer first; the refresh still has to finish.
  event.waitUntil(network)

  return cached || (await network) || Response.error()
}
