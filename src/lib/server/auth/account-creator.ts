import { APIError, type AuthContext, type BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { parseCookies } from 'better-auth/cookies'
import { symmetricDecodeJWT, symmetricEncodeJWT } from 'better-auth/crypto'
import { revokeUnprovenAccountAccess } from 'better-auth/db'
import type { Db } from '../../../db/client'
import { runWithDb } from '../../../db/database'
import { assertAdmissible } from '../../../db/repositories/authentication'
import { publicOrigin } from '../public-origin'
import type { RuntimeEnv } from '../runtime-env'

const COOKIE = 'finance-account-creator'
/** As long as the verification link. */
const LIFETIME_SECONDS = 3600
const RECOVERY_PATH = '/email-otp/reset-password'
const VERIFICATION_PATHS = new Set([
  '/verify-email',
  '/email-otp/verify-email',
  '/sign-in/email-otp',
])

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
export function accountCreatorPlugin(db: Db, env: RuntimeEnv) {
  const revoked = new Set<string>()
  /** Nothing about the account changes if the verification is going to be refused. */
  async function requireAdmission(userId: string, headers?: Headers) {
    const invitation = parseCookies(headers?.get('cookie') ?? '').get('finance-invitation')
    try {
      await runWithDb(db, assertAdmissible(userId, invitation))
    } catch {
      throw new APIError('FORBIDDEN', {
        message: 'La invitación ya no está disponible. Solicita otra.',
      })
    }
  }
  return {
    id: 'account-creator',
    init: (context) => ({
      options: {
        emailVerification: {
          beforeEmailVerification: async (user, request) => {
            // The code endpoint also accepts users who are already verified.
            if (user.emailVerified) return
            await requireAdmission(user.id, request?.headers)
            if (await isCreator(context, user.id, request?.headers)) return
            await revokeUnprovenAccountAccess(
              { context } as Parameters<typeof revokeUnprovenAccountAccess>[0],
              user.id,
            )
          },
        },
        databaseHooks: {
          user: {
            update: {
              // Recovering the access verifies the email too; the password is already the new one.
              // `onPasswordReset` is too late: it receives the user already verified.
              before: async ({ emailVerified }, ctx) => {
                if (!emailVerified || ctx?.path !== RECOVERY_PATH) return
                const found = await context.internalAdapter.findUserByEmail(ctx.body.email)
                if (!found || found.user.emailVerified) return
                const userId = found.user.id
                if (await isCreator(context, userId, ctx.headers)) return
                for (const account of await context.internalAdapter.findAccounts(userId))
                  if (account.providerId !== 'credential')
                    await context.internalAdapter.deleteAccount(account.id)
                // A provider sign-in already under way may have opened a session after they were closed.
                await context.internalAdapter.deleteUserSessions(userId)
              },
            },
          },
          account: {
            delete: {
              before: async ({ userId }, ctx) => {
                if (!ctx || !VERIFICATION_PATHS.has(ctx.path)) return
                // The sign-in code drops the accounts on its own, without asking first.
                await requireAdmission(userId, ctx.headers)
                if (await isCreator(context, userId, ctx.headers)) return false
                revoked.add(userId)
              },
            },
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
          matcher: ({ path }) => VERIFICATION_PATHS.has(path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const userId = ctx.context.newSession?.user.id
            if (!userId && ctx.path === '/verify-email') {
              // A valid link of an email that was already verified, maybe by a mail scanner.
              const target = (ctx.context.returned as APIError).headers
              const location = new Headers(target).get('location')
              if (!location || new URL(location, ctx.context.baseURL).searchParams.has('error'))
                return
              if (!(await getSessionFromCtx(ctx))) throw ctx.redirect('/login?verified=1')
            }
            if (!userId || !revoked.delete(userId)) return
            if (ctx.path === '/verify-email') throw ctx.redirect('/login?choose-password=1')
            return ctx.json({ ...(ctx.context.returned as object), passwordRevoked: true })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
