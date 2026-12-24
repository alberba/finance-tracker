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

  async match(target: Request | string, options: QueryOptions = {}): Promise<Response | undefined> {
    const request = typeof target === 'string' ? new Request(new URL(target, ORIGIN)) : target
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

  async put(target: Request | string, response: Response): Promise<void> {
    const request = typeof target === 'string' ? new Request(new URL(target, ORIGIN)) : target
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
    await cache.put(
      new Request(`${ORIGIN}/`),
      new Response('stored', { headers: { ...HTML.headers, 'X-Build': 'stored' } }),
    )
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

describe('launches around a deploy', () => {
  /** A build of the app: the page names its entry; the rest it imports or loads on demand. */
  function build(id: string) {
    const file = (name: string) => `/_astro/${name}.${id}.js`
    const all = ['entry', 'shared', 'dashboard', 'chart', 'pdfmake'].map(file)
    return {
      file,
      all,
      page: `<script src="${file('entry')}"></script>`,
      list: { build: id, files: all },
    }
  }
  type Build = ReturnType<typeof build>

  /** A server that a deploy replaces whole: the previous build's files are gone. */
  function startApp(installed: Build) {
    const listeners = startServiceWorker()
    const server = { build: installed, online: true, missing: new Set<string>() }
    vi.stubGlobal('fetch', async (target: Request | string) => {
      if (!server.online) throw new TypeError('offline')
      const { pathname } = new URL(target instanceof Request ? target.url : target, ORIGIN)
      if (server.missing.has(pathname)) return new Response('', { status: 404 })
      if (pathname === '/build-files.json') return Response.json(server.build.list)
      if (pathname.startsWith('/_astro/')) {
        return new Response('js', { status: server.build.all.includes(pathname) ? 200 : 404 })
      }
      return new Response(server.build.page, { headers: { 'Content-Type': 'text/html' } })
    })

    async function dispatch(type: string, event: object) {
      const work: Promise<unknown>[] = []
      let response: Promise<Response> | undefined
      listeners.get(type)?.({
        ...event,
        respondWith: (promise: Promise<Response>) => {
          response = promise
        },
        waitUntil: (promise: Promise<unknown>) => {
          work.push(promise)
        },
      } as FetchEventLike)
      const answer = await response
      // Work may add more work while it runs.
      for (const promise of work) await promise
      return answer
    }

    const open = async (path = '/', mode: RequestCache = 'default') => {
      const request = { url: `${ORIGIN}${path}`, method: 'GET', mode: 'navigate', cache: mode }
      return (await dispatch('fetch', { request }))!.text()
    }
    const cachedFiles = async () =>
      (await (await caches.open('any')).keys())
        .map(({ url }) => new URL(url).pathname)
        .filter((path) => path.startsWith('/_astro/'))
        .sort()
    return { server, dispatch, open, cachedFiles }
  }

  it('after a deploy, the next launch opens the new version without network', async () => {
    const [a, b] = [build('a'), build('b')]
    const { server, open, cachedFiles } = startApp(a)
    await open()
    server.build = b

    expect(await open()).toBe(a.page)
    server.online = false

    expect(await open()).toBe(b.page)
    // The other sections and the report's PDF too: they open without network or after another deploy.
    expect(await cachedFiles()).toEqual(expect.arrayContaining(b.all))
  })

  it.each([
    ['a launch', 'default'],
    ['a reload', 'no-cache'],
  ] as const)(
    '%s that cannot bring every file of the new version keeps the complete one',
    async (_name, mode) => {
      const [a, b] = [build('a'), build('b')]
      const { server, open, cachedFiles } = startApp(a)
      await open()
      server.build = b
      server.missing.add(b.file('pdfmake'))
      await open('/', mode)
      server.online = false

      expect(await open()).toBe(a.page)
      expect(await cachedFiles()).toEqual(expect.arrayContaining(a.all))
    },
  )

  it('a file that never arrives does not hold the old version while there is network', async () => {
    const [a, b] = [build('a'), build('b')]
    const { server, open } = startApp(a)
    await open()
    server.build = b
    server.missing.add(b.file('pdfmake'))
    await open()

    expect(await open()).toBe(b.page)
    server.missing.clear()
    await open()
    server.build = build('c')
    // Complete again: it opens on the stored page.
    expect(await open()).toBe(b.page)
  })

  it('a page and a file list from different deploys do not replace the stored page', async () => {
    const [a, b, c] = [build('a'), build('b'), build('c')]
    const { server, open } = startApp(a)
    await open()
    server.build = { ...c, page: b.page }
    await open()
    server.online = false

    expect(await open()).toBe(a.page)
  })

  it('a page stored by the previous worker, maybe incomplete, is completed when this one installs', async () => {
    const [a, b] = [build('a'), build('b')]
    const { server, dispatch, open } = startApp(b)
    const cache = await caches.open('any')
    await cache.put(
      `${ORIGIN}/`,
      new Response(a.page, { headers: { 'Content-Type': 'text/html' } }),
    )

    await dispatch('install', {})
    server.online = false

    expect(await open()).toBe(b.page)
  })

  it('a page never checked waits for the server instead of opening on missing files', async () => {
    const [a, b] = [build('a'), build('b')]
    const { open } = startApp(b)
    const cache = await caches.open('any')
    await cache.put(
      `${ORIGIN}/`,
      new Response(a.page, { headers: { 'Content-Type': 'text/html' } }),
    )

    expect(await open()).toBe(b.page)
  })

  it('what the previous worker left goes with the second deploy, and its pages do not open blank', async () => {
    const [b, c] = [build('b'), build('c')]
    const { server, open, cachedFiles } = startApp(b)
    const cache = await caches.open('any')
    const unlisted = '/_astro/entry.old.js'
    await cache.put(`${ORIGIN}${unlisted}`, new Response('js'))
    await cache.put(
      `${ORIGIN}/presupuesto`,
      new Response('old', { headers: { 'Content-Type': 'text/html' } }),
    )

    await open()
    // An open tab may still use it.
    expect(await cachedFiles()).toContain(unlisted)
    server.build = c
    await open()
    expect(await cachedFiles()).not.toContain(unlisted)
    server.online = false

    // `/` answers for the page whose files are gone.
    expect(await open('/presupuesto')).toBe(c.page)
  })

  it('a page still being stored when the login opens is not kept for the next user', async () => {
    const { server, dispatch, open } = startApp(build('a'))
    await open()
    server.build = build('b')
    const fetchNow = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let downloading = false
    vi.stubGlobal('fetch', async (target: Request | string) => {
      if (target instanceof Request && target.url.includes('/_astro/')) {
        downloading = true
        await held
      }
      return fetchNow(target)
    })

    const launch = open()
    await vi.waitFor(() => expect(downloading).toBe(true))
    await dispatch('fetch', {
      request: { url: `${ORIGIN}/login`, method: 'GET', mode: 'navigate' },
    })
    release()
    await launch

    expect(await (await caches.open('any')).match('/')).toBeUndefined()
  })

  it('deletes the files of old builds, but not those of the previous one, which open tabs still use', async () => {
    const [a, b, c] = [build('a'), build('b'), build('c')]
    const { server, open, cachedFiles } = startApp(a)
    await open()
    server.build = b
    await open()
    server.build = c
    await open()

    expect(await cachedFiles()).toEqual([...b.all, ...c.all].sort())
  })

  it('keeps the files of an old build while another stored page starts with them', async () => {
    const [a, b, c] = [build('a'), build('b'), build('c')]
    const { server, open, cachedFiles } = startApp(a)
    await open('/movimientos')
    for (const next of [b, c]) {
      server.build = next
      await open()
    }

    expect(await cachedFiles()).toEqual(expect.arrayContaining([a.file('entry'), a.file('shared')]))
  })

  it('opening the new version again does not delete the files of the previous one', async () => {
    const [a, b] = [build('a'), build('b')]
    const { server, open, cachedFiles } = startApp(a)
    await open()
    server.build = b
    await open()
    await open()

    expect(await cachedFiles()).toEqual(expect.arrayContaining(a.all))
  })

  it('two pages stored during a deploy do not delete each other files', async () => {
    const [a, b, c] = [build('a'), build('b'), build('c')]
    const { server, open, cachedFiles } = startApp(a)
    await open()
    await open('/movimientos')
    server.build = b
    const answer = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let downloading = false
    vi.stubGlobal('fetch', async (target: Request | string) => {
      const response = await answer(target)
      if (target instanceof Request && target.url.endsWith(b.file('chart'))) {
        downloading = true
        await held
      }
      return response
    })

    const first = open('/movimientos')
    await vi.waitFor(() => expect(downloading).toBe(true))
    server.build = c
    const second = open()
    // Everything the second page can do while the first one waits for its file.
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    await Promise.all([first, second])
    server.online = false

    expect(await open('/movimientos')).toBe(b.page)
    expect(await cachedFiles()).toEqual(expect.arrayContaining(b.all))
  })
})
