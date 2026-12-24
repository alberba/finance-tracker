import type { AuthContext, BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { parseCookies } from 'better-auth/cookies'
import { symmetricDecodeJWT, symmetricEncodeJWT } from 'better-auth/crypto'
import { revokeUnprovenAccountAccess } from 'better-auth/db'
import { publicOrigin } from '../public-origin'
import type { RuntimeEnv } from '../runtime-env'

const COOKIE = 'finance-account-creator'
/** As long as the verification link. */
const LIFETIME_SECONDS = 3600

async function isCreator(context: AuthContext, userId: string, headers?: Headers) {
  const cookie = parseCookies(headers?.get('cookie') ?? '').get(COOKIE)
  const creator = await symmetricDecodeJWT<{ userId: string }>(
    cookie ?? '',
    context.secretConfig,
    COOKIE,
  )
  return creator?.userId === userId
}

/**
 * Whatever gave access to an account before its email was verified (password, provider, sessions)
 * survives the verification only in the browser that created the account, which holds a cookie
 * bound to that user. Anyone else starts clean and is asked to choose a password.
 */
export function accountCreatorPlugin(env: RuntimeEnv) {
  const revoked = new Set<string>()
  return {
    id: 'account-creator',
    init: (context) => ({
      options: {
        emailVerification: {
          beforeEmailVerification: async (user, request) => {
            // The code endpoint also accepts users who are already verified.
            if (user.emailVerified || (await isCreator(context, user.id, request?.headers))) return
            await revokeUnprovenAccountAccess(
              { context } as Parameters<typeof revokeUnprovenAccountAccess>[0],
              user.id,
            )
            revoked.add(user.id)
          },
        },
        emailAndPassword: {
          enabled: true,
          // Recovering the access verifies the email too; the password is already the new one.
          onPasswordReset: async ({ user }, request) => {
            if (user.emailVerified || (await isCreator(context, user.id, request?.headers))) return
            for (const account of await context.internalAdapter.findAccounts(user.id))
              if (account.providerId !== 'credential')
                await context.internalAdapter.deleteAccount(account.id)
          },
        },
      },
    }),
    hooks: {
      after: [
        {
          matcher: ({ path }) => path === '/sign-up/email' || path === '/callback/:id',
          handler: createAuthMiddleware(async (ctx) => {
            // A repeated sign-up answers with the id of a user that does not exist, so its cookie
            // looks like any other and proves nothing.
            const signedUp = (ctx.context.returned as { user?: { id: string } } | undefined)?.user
            const signedIn = ctx.context.newSession?.user
            const userId = signedUp?.id ?? (signedIn?.emailVerified === false && signedIn.id)
            if (!userId) return
            ctx.setCookie(
              COOKIE,
              await symmetricEncodeJWT(
                { userId },
                ctx.context.secretConfig,
                COOKIE,
                LIFETIME_SECONDS,
              ),
              {
                httpOnly: true,
                sameSite: 'lax',
                secure: publicOrigin(env)?.startsWith('https:') ?? false,
                path: '/',
                maxAge: LIFETIME_SECONDS,
              },
            )
          }),
        },
        {
          matcher: ({ path }) => path === '/verify-email' || path === '/email-otp/verify-email',
          handler: createAuthMiddleware(async (ctx) => {
            const userId = ctx.context.newSession?.user.id
            if (!userId || !revoked.delete(userId)) return
            if (ctx.path === '/verify-email') throw ctx.redirect('/login?choose-password=1')
            return ctx.json({ ...(ctx.context.returned as object), passwordRevoked: true })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
