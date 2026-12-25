// Preloaded (`node --import`) in the server under test: Google and GitHub answer from the simulated
// provider of `server.mjs`. The rest of the network is untouched.
const endpoints = new Set([
  'https://github.com/login/oauth/access_token',
  'https://api.github.com/user',
  'https://api.github.com/user/emails',
  'https://oauth2.googleapis.com/token',
  'https://www.googleapis.com/oauth2/v3/certs',
])
const provider = `http://127.0.0.1:${Number(process.env.AUTH_TEST_PORT ?? 4466) + 1}/oauth`
const network = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (!endpoints.has(url)) return network(input, init)
  const simulated = `${provider}?endpoint=${encodeURIComponent(url)}`
  return network(input instanceof Request ? new Request(simulated, input) : simulated, init)
}
