/** Answer to a request the app cannot serve: JSON for API callers, a small page for navigations. */

interface StatusAnswer {
  status: number
  /** `error` of the JSON answer. */
  error: string
  title: string
  message: string
  headers?: Record<string, string>
}

const page = (title: string, message: string) => `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${title}</title>
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px;
        font: 16px/1.5 system-ui, sans-serif; }
      main { max-width: 28rem; }
      h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
      p { margin: 0; opacity: 0.75; }
    </style>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <p>${message}</p>
    </main>
  </body>
</html>
`

export function statusResponse(request: Request, answer: StatusAnswer): Response {
  const isApi = new URL(request.url).pathname.startsWith('/api/')
  return new Response(
    isApi ? JSON.stringify({ error: answer.error }) : page(answer.title, answer.message),
    {
      status: answer.status,
      headers: {
        'Cache-Control': 'no-store',
        ...answer.headers,
        'Content-Type': isApi ? 'application/json' : 'text/html; charset=utf-8',
      },
    },
  )
}
