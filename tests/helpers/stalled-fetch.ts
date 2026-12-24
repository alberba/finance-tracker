/** A `fetch` that answers the headers and half a JSON body, and then stalls until it is aborted. */
export const stalledFetch: typeof fetch = async (_input, init) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'))
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
          once: true,
        })
      },
    }),
  )
