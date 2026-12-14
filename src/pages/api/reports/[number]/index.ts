import { Effect } from 'effect'
import type { APIRoute } from 'astro'

import { jsonResponse } from '../../../../lib/server/api-auth'
import { getRuntimeEnv } from '../../../../lib/server/runtime-env'
import {
  invalidParam,
  ISSUE_NUMBER_PATTERN,
  parseNumericParam,
  runReportsRoute,
} from '../../../../lib/server/issue-reports/route'
import { getReportDetail } from '../../../../lib/server/issue-reports/service'

/** `GET /api/reports/:number` — estado e hilo del reporte propio. */
export const GET: APIRoute = ({ locals, params }) =>
  runReportsRoute('/api/reports/[number]', locals, (principal) => {
    const issueNumber = parseNumericParam(params.number, ISSUE_NUMBER_PATTERN)
    if (issueNumber === null) return Effect.fail(invalidParam('number'))
    return Effect.gen(function* () {
      const detail = yield* getReportDetail(principal.userId, issueNumber, getRuntimeEnv(locals))
      return jsonResponse({ ok: true, detail }, 200)
    })
  })
