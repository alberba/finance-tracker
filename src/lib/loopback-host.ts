/**
 * Whether a `URL` or `location` hostname is this same machine. Production is opened through its
 * domain or its Tailscale address, and neither matches; anything unrecognized is not local.
 */
export function isLoopbackHost(hostname: string | undefined): boolean {
  return /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])$/.test(hostname ?? '')
}
