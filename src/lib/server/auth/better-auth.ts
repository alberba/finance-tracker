import { betterAuth, APIError } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { emailOTP } from 'better-auth/plugins'
import { passkey } from '@better-auth/passkey'
import { Resend } from 'resend'
import { eq } from 'drizzle-orm'
import type { Db } from '../../../db/client'
import * as schema from '../../../db/schema/authentication'
import {
  admitVerifiedUser,
  assertNewFinancialEmail,
  authenticatedPrincipal,
  registrationInvitation,
} from '../../../db/repositories/authentication'
import type { RuntimeEnv } from '../runtime-env'
import { DEMO_MODE_COOKIE } from '../demo-access'
import { withoutQueryParameters } from '../error-tracking'
import { accountCreatorPlugin } from './account-creator'
import { runWithDb } from '../../../db/database'

export interface AuthenticationEmail {
  email: string
  subject: string
  text: string
}
export type DeliverAuthenticationEmail = (message: AuthenticationEmail) => Promise<void>

function localAuthenticationTest(env: RuntimeEnv): boolean {
  return (
    env.TEST_AUTH_ENABLED === 'true' &&
    Boolean(env.BETTER_AUTH_URL) &&
    new Set(['localhost', '127.0.0.1', '[::1]']).has(new URL(env.BETTER_AUTH_URL!).hostname)
  )
}

/**
 * Header that carries the client IP, defaulting to `cf-connecting-ip`. A
 * self-hosted proxy must opt in through `CLIENT_IP_HEADER` (e.g. `x-real-ip`) and
 * overwrite that header, otherwise a client could forge its own rate-limit bucket.
 */
function clientIpHeader(env: RuntimeEnv): string {
  return env.CLIENT_IP_HEADER?.trim().toLowerCase() || 'cf-connecting-ip'
}

function localTestEmailEndpoint(env: RuntimeEnv): string | undefined {
  if (env.TEST_AUTH_ENABLED !== 'true' || !env.TEST_RESEND_URL || !env.BETTER_AUTH_URL)
    return undefined
  const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
  if (
    !loopback.has(new URL(env.BETTER_AUTH_URL).hostname) ||
    !loopback.has(new URL(env.TEST_RESEND_URL).hostname)
  )
    return undefined
  return env.TEST_RESEND_URL
}

/** A refusal in our own words, already in Spanish: `own` tells the client to show it as it comes. */
function ownRefusal(status: ConstructorParameters<typeof APIError>[0], message: string): APIError {
  return new APIError(status, { message, own: true })
}

/** Records level, message and errors; any other detail Better Auth attaches is left out. */
function logWithoutPersonalData(
  level: 'debug' | 'info' | 'warn' | 'error',
  message: unknown,
  ...details: unknown[]
): void {
  const errors = details.filter((detail) => detail instanceof Error)
  console[level](
    `[auth] ${level.toUpperCase()}`,
    withoutQueryParameters(message),
    ...errors.map(withoutQueryParameters),
  )
}

export function createAuthentication(
  db: Db,
  env: RuntimeEnv,
  deliver?: DeliverAuthenticationEmail,
) {
  if (!env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL)
    throw new Error('Better Auth no está configurado.')
  const deliverEmail =
    deliver ??
    (async (message: AuthenticationEmail) => {
      if (!env.RESEND_API_KEY || !env.RESEND_FROM)
        throw new Error('El correo de acceso no está configurado.')
      const { error } = await new Resend(env.RESEND_API_KEY, {
        baseUrl: localTestEmailEndpoint(env),
      }).emails.send({
        from: env.RESEND_FROM,
        to: message.email,
        subject: message.subject,
        text: message.text,
      })
      if (error) throw new Error('No se pudo enviar el correo. Inténtalo de nuevo.')
    })
  const send: DeliverAuthenticationEmail = async (message) => {
    try {
      await deliverEmail(message)
    } catch {
      throw ownRefusal('SERVICE_UNAVAILABLE', 'No se pudo enviar el correo. Inténtalo de nuevo.')
    }
  }
  // Better Auth logs and swallows a failed sign-up verification email; the caller must see it.
  const undeliveredSignUps = new Set<string>()
  return betterAuth({
    appName: 'Finanzas',
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [new URL(env.BETTER_AUTH_URL).origin],
    logger: { log: logWithoutPersonalData },
    // Thrown to the route, which records it like any other failure of the app.
    onAPIError: { errorURL: new URL('/login', env.BETTER_AUTH_URL).href, throw: true },
    advanced: {
      ipAddress: {
        ipAddressHeaders: localAuthenticationTest(env)
          ? ['X-Test-Client-IP', clientIpHeader(env)]
          : [clientIpHeader(env)],
      },
    },
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      transaction: false,
      schema: {
        user: schema.authUser,
        session: schema.authSession,
        account: schema.authAccount,
        verification: schema.authVerification,
        passkey: schema.authPasskey,
        rateLimit: schema.authRateLimit,
      },
    }),
    user: {
      additionalFields: {
        // Not returned: a sign-up for an existing email cannot answer with the same value.
        invitationId: { type: 'string', required: false, input: false, returned: false },
      },
    },
    session: { expiresIn: 30 * 86400, updateAge: 3600, cookieCache: { enabled: false } },
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        trustedProviders: [],
        allowDifferentEmails: false,
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      requireEmailVerification: true,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }, request) => {
        try {
          await send({
            email: user.email,
            subject: 'Verifica tu correo de Finanzas',
            text: `Verifica tu correo: ${url}`,
          })
        } catch (error) {
          if (request && new URL(request.url).pathname.endsWith('/sign-up/email'))
            undeliveredSignUps.add(user.email)
          throw error
        }
      },
    },
    socialProviders: {
      ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            },
          }
        : {}),
      ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
        ? {
            github: {
              clientId: env.GITHUB_CLIENT_ID,
              clientSecret: env.GITHUB_CLIENT_SECRET,
            },
          }
        : {}),
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/*': { window: 60, max: 10 },
        '/email-otp/*': { window: 60, max: 5 },
      },
    },
    plugins: [
      {
        id: 'await-transactional-delivery',
        init: () => ({
          context: {
            // Delivery failures must reach the caller, rather than being swallowed as background work.
            runInBackgroundOrAwait: async (promise: void | Promise<unknown>) => {
              await promise
            },
          },
        }),
        hooks: {
          after: [
            {
              matcher: (context) => context.path === '/sign-up/email',
              handler: createAuthMiddleware(async (context) => {
                const email = (context.body as { email?: string }).email?.trim().toLowerCase()
                if (email && undeliveredSignUps.delete(email))
                  throw ownRefusal(
                    'SERVICE_UNAVAILABLE',
                    'No se pudo enviar el correo. Inténtalo de nuevo.',
                  )
              }),
            },
          ],
        },
      },
      {
        // Whoever signs in, by any way, gets their own data and not the demo they were looking at.
        id: 'leave-demo',
        hooks: {
          after: [
            {
              matcher: () => true,
              handler: createAuthMiddleware(async (context) => {
                // Any endpoint that reads the session may renew it: that is nobody signing in.
                const { newSession, session } = context.context
                if (newSession && newSession.session.token !== session?.session.token)
                  context.setCookie(DEMO_MODE_COOKIE, '', { path: '/', maxAge: 0, sameSite: 'lax' })
              }),
            },
          ],
        },
      },
      accountCreatorPlugin(db, env),
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        storeOTP: 'hashed',
        sendVerificationOTP: async ({ email, otp, type }) =>
          send({
            email,
            subject:
              type === 'forget-password'
                ? 'Recupera tu acceso a Finanzas'
                : 'Tu código de Finanzas',
            text: `Tu código es ${otp}. Caduca en 10 minutos.`,
          }),
      }),
      passkey({
        rpName: 'Finanzas',
        rpID: new URL(env.BETTER_AUTH_URL).hostname,
        origin: new URL(env.BETTER_AUTH_URL).origin,
        authenticatorSelection: { userVerification: 'required' },
        registration: {
          afterVerification: async ({ user, verification }) => {
            if (
              !verification.registrationInfo?.userVerified ||
              !(await runWithDb(db, authenticatedPrincipal(user.id)))
            ) {
              throw ownRefusal(
                'FORBIDDEN',
                'Verifica tu identidad y completa el registro antes de añadir una passkey.',
              )
            }
          },
        },
        authentication: {
          afterVerification: async ({ verification }) => {
            if (!verification.authenticationInfo.userVerified)
              throw ownRefusal('UNAUTHORIZED', 'La passkey requiere verificar al usuario.')
          },
        },
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            const token = invitationToken(context?.headers)
            try {
              await runWithDb(db, assertNewFinancialEmail(user.email))
              const invitationId = await runWithDb(db, registrationInvitation(token))
              return { data: { ...user, email: user.email.trim().toLowerCase(), invitationId } }
            } catch (error) {
              throw ownRefusal(
                'FORBIDDEN',
                error instanceof Error ? error.message : 'Registro no disponible.',
              )
            }
          },
        },
        update: {
          after: async (user) => {
            if (user.emailVerified) {
              try {
                await runWithDb(db, admitVerifiedUser(user.id))
              } catch {
                throw ownRefusal('FORBIDDEN', 'La invitación ya no está disponible. Solicita otra.')
              }
            }
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            const [user] = await db
              .select()
              .from(schema.authUser)
              .where(eq(schema.authUser.id, session.userId))
              .limit(1)
            if (user?.emailVerified) {
              try {
                const [admission] = await db
                  .select()
                  .from(schema.authAdmission)
                  .where(eq(schema.authAdmission.userId, session.userId))
                  .limit(1)
                if (!admission) {
                  const token = invitationToken(context?.headers)
                  if (token) {
                    const invitationId = await runWithDb(db, registrationInvitation(token))
                    await db
                      .update(schema.authUser)
                      .set({ invitationId })
                      .where(eq(schema.authUser.id, session.userId))
                  }
                }
                await runWithDb(db, admitVerifiedUser(session.userId))
              } catch {
                throw ownRefusal('FORBIDDEN', 'La invitación ya no está disponible. Solicita otra.')
              }
            }
          },
        },
      },
    },
  })
}

function invitationToken(headers?: Headers) {
  return headers
    ?.get('cookie')
    ?.split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith('finance-invitation='))
    ?.slice('finance-invitation='.length)
}
