import type { Rule } from 'eslint'
import ts from 'typescript'

import { ACCOUNT_KINDS, TRANSACTION_TYPES } from '../../src/scripts/types'
import { SHARED_LITERAL } from './typed-lint-files.mjs'

/**
 * Keeps the decisions by movement type in tables (#629). What depends on the
 * type is declared once per type, in `MOVEMENT_TYPES`
 * (`src/domain/transactions/movement-types.ts`) or in a
 * `Record<TransactionType, …>`, so a new type does not compile until every
 * table has its entry. A comparison with a type literal (`type === 'saving'`)
 * compiles silently and sends the new type down the wrong branch, so it is
 * rejected:
 *
 * - `income`, `expense` and `saving` name only movement types, so any
 *   comparison with them is rejected;
 * - `investment` is also an account kind, so it is rejected only when the
 *   other side decides by movement type: its type is made only of movement
 *   types (`TransactionType`, `BudgetType` or a narrowing of them, so
 *   `account.kind === 'investment'` (`AccountKind`) passes), or it is named
 *   as a type (`type`, `*.type`, `newType`, …), whatever its type, because
 *   the wire and storage carry the movement type as a plain string — casts
 *   and `String(…)` wraps around it do not hide it;
 * - without types (Vue files: loading them into the TypeScript program
 *   makes the lint nine times slower) only the name test applies.
 */

const MOVEMENT_TYPES: ReadonlySet<string> = new Set(TRANSACTION_TYPES)
/** Literals that also name something else (`investment` is an account kind too). */
const SHARED_LITERALS: ReadonlySet<string> = new Set(
  TRANSACTION_TYPES.filter((type) => (ACCOUNT_KINDS as readonly string[]).includes(type)),
)
if ([...SHARED_LITERALS].join() !== SHARED_LITERAL) {
  throw new Error('Actualiza SHARED_LITERAL en scripts/lib/typed-lint-files.mjs.')
}
const EQUALITY = new Set(['===', '!==', '==', '!='])

const MESSAGE =
  'No compares el tipo de movimiento con un literal: lee un rasgo de MOVEMENT_TYPES ' +
  '(src/domain/transactions/movement-types.ts) o declara un Record<TransactionType, …>, ' +
  'para que un tipo nuevo no compile hasta tener su entrada.'

interface Node {
  type: string
  value?: unknown
  name?: string
  computed?: boolean
  property?: Node
  expression?: Node
  callee?: Node
  arguments?: Node[]
  left?: Node
}

interface TypedServices {
  program: ts.Program
  esTreeNodeToTSNodeMap: { get(node: unknown): ts.Node }
}

interface VueServices {
  defineTemplateBodyVisitor?: (
    templateVisitor: Rule.RuleListener,
    scriptVisitor?: Rule.RuleListener,
  ) => Rule.RuleListener
}

function isMovementLiteral(node: Node): boolean {
  return node.type === 'Literal' && typeof node.value === 'string' && MOVEMENT_TYPES.has(node.value)
}

function unwrap(node: Node): Node {
  let target = node
  for (;;) {
    if (
      (target.type === 'ChainExpression' ||
        target.type === 'TSAsExpression' ||
        target.type === 'TSSatisfiesExpression') &&
      target.expression
    ) {
      target = target.expression
    } else if (target.type === 'LogicalExpression' && target.left) {
      target = target.left
    } else if (
      target.type === 'CallExpression' &&
      target.callee?.type === 'Identifier' &&
      target.callee.name === 'String' &&
      target.arguments?.length === 1
    ) {
      target = target.arguments[0]
    } else {
      return target
    }
  }
}

/** Whether an identifier or property name says it holds a movement type. */
function isTypeName(name: string | undefined): boolean {
  return name === 'type' || /Type$/.test(name ?? '') || /_type$/.test(name ?? '')
}

function namedAsType(node: Node): boolean {
  const target = unwrap(node)
  if (target.type === 'Identifier') return isTypeName(target.name)
  return (
    target.type === 'MemberExpression' &&
    !target.computed &&
    target.property?.type === 'Identifier' &&
    isTypeName(target.property.name)
  )
}

export const noTypeLiteralComparison: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    docs: {
      description: 'Forbid comparing a movement type with a literal outside the type tables',
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices as Partial<TypedServices> & VueServices
    const typed = services.program && services.esTreeNodeToTSNodeMap ? services : undefined
    const checker = typed?.program?.getTypeChecker()

    /** Whether every member of the node's type is a movement type literal. */
    function isMovementTyped(node: Node): boolean {
      if (!typed || !checker) return false
      const tsNode = typed.esTreeNodeToTSNodeMap!.get(node)
      if (!tsNode) return false
      const type = checker.getTypeAtLocation(tsNode)
      const members = (type.isUnion() ? type.types : [type]).filter(
        (member) => !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
      )
      return (
        members.length > 0 &&
        members.every((member) => member.isStringLiteral() && MOVEMENT_TYPES.has(member.value))
      )
    }

    function check(node: Node & { left: Node; right: Node; operator: string }) {
      if (!EQUALITY.has(node.operator)) return
      const pairs: Array<[Node, Node]> = [
        [node.left, node.right],
        [node.right, node.left],
      ]
      for (const [literal, other] of pairs) {
        if (!isMovementLiteral(literal)) continue
        const hit =
          !SHARED_LITERALS.has(literal.value as string) ||
          namedAsType(other) ||
          isMovementTyped(other)
        if (hit) {
          context.report({ node: node as unknown as Rule.Node, message: MESSAGE })
          return
        }
      }
    }

    const scriptVisitor: Rule.RuleListener = {
      BinaryExpression(node) {
        check(node as unknown as Parameters<typeof check>[0])
      },
    }
    if (!services.defineTemplateBodyVisitor) return scriptVisitor
    return services.defineTemplateBodyVisitor(
      {
        BinaryExpression(node: unknown) {
          check(node as Parameters<typeof check>[0])
        },
      },
      scriptVisitor,
    )
  },
}

export const movementType = {
  rules: { 'no-type-literal-comparison': noTypeLiteralComparison },
}
