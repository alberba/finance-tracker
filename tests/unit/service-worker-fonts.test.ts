import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The service worker serves the self-hosted fonts offline (#404). Static assets
 * may answer `Vary: Origin`; the request that fills the cache and the CORS font
 * fetch that reads it need not carry the same headers, so a plain `match` misses.
 * This runs public/sw.js with a cache that honours `Vary` like the real one.
 */

const serviceWorkerSource = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')
const ORIGIN = 'https://app.test'

type QueryOptions = { ignoreVary?: boolean }

class MemoryCache {
  private entries = new Map<string, { request: Request; response: Response }>()

  async match(request: Request, options: QueryOptions = {}): Promise<Response | undefined> {
    const entry = this.entries.get(request.url)
    if (!entry) return undefined
    if (!options.ignoreVary) {
      const vary = entry.response.headers.get('vary')
      for (const name of vary?.split(',').map((value) => value.trim().toLowerCase()) ?? []) {
        if (entry.request.headers.get(name) !== request.headers.get(name)) return undefined
      }
    }
    return entry.response.clone()
  }

  async put(request: Request, response: Response): Promise<void> {
    this.entries.set(request.url, { request, response: response.clone() })
  }

  async keys(): Promise<Request[]> {
    return [...this.entries.values()].map(({ request }) => request)
  }

  async delete(request: Request): Promise<boolean> {
    return this.entries.delete(request.url)
  }

  async addAll(requests: string[]): Promise<void> {
    for (const path of requests) {
      const request = new Request(new URL(path, ORIGIN))
      await this.put(request, await fetch(request))
    }
  }
}

type FetchEventLike = {
  request: Request
  respondWith: (response: Promise<Response>) => void
  waitUntil: (work: Promise<unknown>) => void
}

function startServiceWorker() {
  const listeners = new Map<string, (event: FetchEventLike) => void>()
  const cache = new MemoryCache()
  const client = { navigate: vi.fn() }

  vi.stubGlobal('self', {
    location: { origin: ORIGIN },
    registration: {},
    addEventListener: (type: string, handler: (event: FetchEventLike) => void) =>
      listeners.set(type, handler),
    skipWaiting: () => undefined,
    clients: { claim: () => undefined, get: async () => client },
  })
  vi.stubGlobal('caches', {
    open: async () => cache,
    keys: async () => [],
    delete: async () => true,
  })

  new Function(serviceWorkerSource)()
  return Object.assign(listeners, { client })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('service worker font cache', () => {
  it('returns a cached font when the stored response varies on Origin', async () => {
    const listeners = startServiceWorker()
    const url = `${ORIGIN}/fonts/unbounded-latin-wght.woff2`
    const cache = await caches.open('finance-tracker-v4')

    // `cache.addAll` stores a request without Origin; the page later fetches
    // the font in CORS mode with one.
    await cache.put(
      new Request(url),
      new Response('unbounded-bytes', {
        headers: { 'Content-Type': 'font/woff2', Vary: 'Origin' },
      }),
    )
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline')
    })

    let response: Promise<Response> | undefined
    listeners.get('fetch')?.({
      request: new Request(url, { headers: { Origin: ORIGIN } }),
      respondWith: (promise: Promise<Response>) => {
        response = promise
      },
      waitUntil: () => undefined,
    })

    expect(response).toBeDefined()
    await expect(response!.then((value) => value.text())).resolves.toBe('unbounded-bytes')
  })
})

describe('service worker page cache', () => {
  it('forgets the rendered pages when the login opens, so the next user never gets them offline', async () => {
    const listeners = startServiceWorker()
    vi.stubGlobal('fetch', async () => new Response('login'))
    const cache = await caches.open('any')
    const page = new Request(`${ORIGIN}/movimientos`)
    const script = new Request(`${ORIGIN}/_astro/app.js`)
    await cache.put(
      page,
      new Response('<html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    )
    await cache.put(script, new Response('js', { headers: { 'Content-Type': 'text/javascript' } }))

    let work: Promise<unknown> | undefined
    listeners.get('fetch')?.({
      // A navigation request cannot be built by hand.
      request: { url: `${ORIGIN}/login`, method: 'GET', mode: 'navigate' } as Request,
      respondWith: () => undefined,
      waitUntil: (promise) => {
        work = promise
      },
    })
    await work

    expect(await cache.match(page)).toBeUndefined()
    expect(await cache.match(script)).toBeDefined()
  })
})

describe('launch of the installed app', () => {
  const HTML = { headers: { 'Content-Type': 'text/html; charset=utf-8' } }

  async function launch(network: () => Promise<Response>, mode: RequestCache = 'default') {
    const worker = startServiceWorker()
    vi.stubGlobal('fetch', network)
    const cache = await caches.open('any')
    await cache.put(new Request(`${ORIGIN}/`), new Response('stored', HTML))
    let response: Promise<Response> | undefined
    const work: Promise<unknown>[] = []
    worker.get('fetch')?.({
      request: { url: `${ORIGIN}/`, method: 'GET', mode: 'navigate', cache: mode } as Request,
      respondWith: (promise) => {
        response = promise
      },
      waitUntil: (promise) => {
        work.push(promise)
      },
    })
    return { cache, client: worker.client, page: await (await response!).text(), work }
  }

  it('opens on the stored page while the server has not answered, so the icon does not stay up', async () => {
    const { page } = await launch(() => new Promise(() => undefined))

    expect(page).toBe('stored')
  })

  it('a reload shows what the server has now, not the stored page', async () => {
    const { page } = await launch(async () => new Response('fresh', HTML), 'no-cache')

    expect(page).toBe('fresh')
  })

  it('with the session over, forgets the stored page and takes the open one to the server', async () => {
    const redirect = { type: 'opaqueredirect', ok: false, redirected: false } as Response
    const { cache, client, work } = await launch(async () => redirect)
    await Promise.all(work)

    expect(await cache.match(new Request(`${ORIGIN}/`))).toBeUndefined()
    expect(client.navigate).toHaveBeenCalledWith(`${ORIGIN}/`)
  })
})

describe('private support cases', () => {
  const CASE = `${ORIGIN}/soporte/reportes?numero=12`
  const HTML = { headers: { 'Content-Type': 'text/html; charset=utf-8' } }

  it('never keeps a case, neither when it opens nor when the page asks to store it', async () => {
    const listeners = startServiceWorker()
    vi.stubGlobal('fetch', async () => new Response('caso privado', HTML))
    const work: Promise<unknown>[] = []
    let response: Promise<Response> | undefined
    listeners.get('fetch')?.({
      request: { url: CASE, method: 'GET', mode: 'navigate', cache: 'default' } as Request,
      respondWith: (promise) => {
        response = promise
      },
      waitUntil: (promise) => {
        work.push(promise)
      },
    })
    expect(await (await response!).text()).toBe('caso privado')
    listeners.get('message')?.({
      data: { type: 'CACHE_RESOURCE_URLS', urls: ['/soporte/reportes', '/movimientos'] },
      waitUntil: (promise: Promise<unknown>) => {
        work.push(promise)
      },
    } as unknown as FetchEventLike)
    await Promise.all(work)

    const kept = (await (await caches.open('any')).keys()).map(({ url }) => url)
    expect(kept).toEqual([`${ORIGIN}/movimientos`])
  })

  it('an update deletes the cases already stored and keeps the pages that open offline', async () => {
    const listeners = startServiceWorker()
    // What browsers hold today. A new version name would open an empty store in its place,
    // and the installed app would not start offline until the next visit.
    const stores = new Map([['finance-tracker-v8', new MemoryCache()]])
    vi.stubGlobal('caches', {
      open: async (name: string) => {
        if (!stores.has(name)) stores.set(name, new MemoryCache())
        return stores.get(name)
      },
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    })
    const current = await caches.open('finance-tracker-v8')
    await current.put(new Request(CASE), new Response('caso privado', HTML))
    await current.put(new Request(`${ORIGIN}/`), new Response('inicio', HTML))

    const work: Promise<unknown>[] = []
    listeners.get('activate')?.({
      waitUntil: (promise: Promise<unknown>) => {
        work.push(promise)
      },
    } as unknown as FetchEventLike)
    await Promise.all(work)

    const kept = await Promise.all([...stores.values()].map((store) => store.keys()))
    expect(kept.flat().map(({ url }) => url)).toEqual([`${ORIGIN}/`])
  })
})
