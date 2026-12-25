/**
 * Who signed out while this page was open, here or in another tab. What was still on its way when
 * they left must not be noted in `localStorage`; the page reloads and starts over.
 */
const signedOut = new Set<string>()

export const markSignedOut = (userId: string): void => void signedOut.add(userId)

export const hasSignedOut = (userId: string): boolean => signedOut.has(userId)
