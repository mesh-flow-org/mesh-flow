/**
 * Lint rules of this repository's own, loaded by oxlint as a JS plugin (`jsPlugins` in `.oxlintrc.json`).
 */
import path from 'node:path'

/** What platform and package APIs call their `AbortSignal` option, a word a name of ours never has on its own. */
const platformOptionName = 'signal'

/** Words that make `signal` say what it is: an `AbortSignal`, or a process signal such as `SIGTERM`. */
const qualifyingWords = new Set(['abort', 'process'])

/** The part of an oxlint (ESTree) node this rule reads. */
interface AstNode {
	readonly type: string
	readonly parent?: AstNode
	/** An identifier's name, or for a type parameter its identifier. */
	readonly name?: unknown
	readonly value?: unknown
	readonly id?: AstNode
	readonly key?: AstNode
	readonly computed?: boolean
	readonly params?: readonly AstNode[]
	readonly parameters?: readonly AstNode[]
	readonly label?: AstNode
	readonly exported?: AstNode
	readonly left?: AstNode
	readonly parameter?: AstNode
	readonly param?: AstNode
	readonly local?: AstNode
	readonly imported?: AstNode
	readonly method?: boolean
	readonly kind?: string
}

/** The part of oxlint's rule context this rule uses. */
interface RuleContext {
	readonly filename: string
	readonly report: (descriptor: { readonly node: AstNode; readonly message: string }) => void
}

/** The words of a name in camelCase, PascalCase or kebab-case, lowercased: `runAbortSignal` is run, abort, signal. */
function wordsOf(name: string): string[] {
	return name
		.split(/[-_.]|(?<=[a-z0-9])(?=[A-Z])|(?<=[a-zA-Z])(?=[0-9])/)
		.filter((word) => word !== '')
		.map((word) => word.toLowerCase())
}

/** Whether `name` has the word signal (or signals) without abort or process right in front of it. */
function lacksQualifier(name: string): boolean {
	const words = wordsOf(name)
	return words.some(
		(word, index) => (word === platformOptionName || word === `${platformOptionName}s`) && !qualifyingWords.has(words[index - 1] ?? ''),
	)
}

/** Whether `node` is one of the parameters of `parent`, a function. */
function isParameter(node: AstNode, parent: AstNode): boolean {
	return parent.params?.includes(node) ?? false
}

/** The extension of a source file, which isn't part of its name. */
const sourceExtension = /\.[cm]?[jt]sx?$/

/** Members whose key is a name of ours, unless it is computed. */
const memberTypes = new Set([
	'PropertyDefinition',
	'AccessorProperty',
	'MethodDefinition',
	'TSPropertySignature',
	'TSMethodSignature',
	'TSAbstractPropertyDefinition',
	'TSAbstractMethodDefinition',
	'TSAbstractAccessorProperty',
])

/** Functions and function types, whose parameters are names of ours. */
const functionTypes = new Set([
	'FunctionDeclaration',
	'FunctionExpression',
	'ArrowFunctionExpression',
	'TSDeclareFunction',
	'TSEmptyBodyFunctionExpression',
	'TSFunctionType',
	'TSConstructorType',
	'TSMethodSignature',
	'TSCallSignatureDeclaration',
	'TSConstructSignatureDeclaration',
])

/** Declarations whose `id` is a name of ours. */
const declarationTypes = new Set([
	'VariableDeclarator',
	'FunctionDeclaration',
	'FunctionExpression',
	'TSDeclareFunction',
	'ClassDeclaration',
	'ClassExpression',
	'TSInterfaceDeclaration',
	'TSTypeAliasDeclaration',
	'TSEnumDeclaration',
	'TSEnumMember',
	'TSModuleDeclaration',
	'TSImportEqualsDeclaration',
])

/** Whether `key` is the key of `member`, written as a name rather than computed. */
function isMemberKey(key: AstNode, member: AstNode): boolean {
	return member.key === key && member.computed !== true
}

/** Whether `key` names a method or accessor of an object literal: ours, where a plain key may be another API's option. */
function isObjectMethodKey(key: AstNode, property: AstNode): boolean {
	return (
		property.type === 'Property' &&
		isMemberKey(key, property) &&
		(property.method === true || property.kind === 'get' || property.kind === 'set')
	)
}

/** Nodes a destructuring pattern is built from. */
const patternTypes = new Set(['ArrayPattern', 'ObjectPattern', 'Property', 'RestElement', 'AssignmentPattern'])

/** Statements and expressions whose left side can assign to names declared elsewhere. */
const assignmentTypes = new Set(['AssignmentExpression', 'ForOfStatement', 'ForInStatement'])

/**
 * Whether `node`, in a destructuring pattern, is the target of an assignment to names declared
 * elsewhere (`[a, b] = pair`), which reads those names rather than declaring them.
 */
function isAssignmentTarget(node: AstNode): boolean {
	let child = node
	let parent = node.parent
	while (parent !== undefined && patternTypes.has(parent.type)) {
		child = parent
		parent = parent.parent
	}
	if (parent === undefined) return false
	return assignmentTypes.has(parent.type) && parent.left === child
}

/** Whether `node`, an identifier, declares a name of ours rather than reading one. */
function declaresName(node: AstNode): boolean {
	const parent = node.parent
	if (parent === undefined) return false
	if (memberTypes.has(parent.type) && isMemberKey(node, parent)) return true
	if (functionTypes.has(parent.type) && isParameter(node, parent)) return true
	if (declarationTypes.has(parent.type)) return parent.id === node
	switch (parent.type) {
		case 'AssignmentPattern':
			return parent.left === node && !isAssignmentTarget(node)
		case 'ArrayPattern':
		case 'RestElement':
			return !isAssignmentTarget(node)
		case 'TSParameterProperty':
			return parent.parameter === node
		case 'TSIndexSignature':
			return parent.parameters?.includes(node) ?? false
		case 'TSMappedType':
			return parent.key === node
		case 'TSNamedTupleMember':
			return parent.label === node
		case 'ExportSpecifier':
			// `export { abortSignal as signal }` publishes a name of ours; `export { signal } from 'x'` passes another package's on.
			return parent.exported === node && parent.local?.name !== node.name
		case 'ExportAllDeclaration':
			return parent.exported === node
		case 'CatchClause':
			return parent.param === node
		case 'TSTypeParameter':
			return parent.name === node
		case 'ImportSpecifier':
			// `import { signal }` takes another package's name as it is; `import { x as signal }` names it ourselves.
			return parent.local === node && parent.imported?.name !== node.name
		case 'ImportDefaultSpecifier':
		case 'ImportNamespaceSpecifier':
			return parent.local === node
		case 'Property':
			// In a destructuring, the value is the name it declares: `{ signal }` or `{ signal: name }`.
			if (parent.parent?.type === 'ObjectPattern') return parent.value === node && !isAssignmentTarget(node)
			return isObjectMethodKey(node, parent)
		default:
			return false
	}
}

/**
 * An `AbortSignal` is an `abortSignal`, in every name of ours: variables, parameters, functions,
 * types, destructured, imported and exported names, catch and type parameters, index and
 * mapped-type keys (`[key: string]`, `[key in Keys]`), tuple labels, members of our types,
 * classes and enums (private ones too), methods and accessors of object literals and file
 * names, also as a part of a longer name (`runAbortSignal`). A process signal is a
 * `processSignal`. Only a platform or package API's own option or export keeps `signal`: a
 * plain key of an object literal (`{ signal: abortSignal }`) may be one, and so may
 * `import { signal }`, so this doesn't check those.
 */
const abortSignalName = {
	meta: {
		type: 'suggestion',
		docs: { description: 'Name an AbortSignal abortSignal and a process signal processSignal, never a bare signal.' },
	},
	create: (context: RuleContext) => {
		const report = (node: AstNode, kind: string, name: string) => {
			context.report({
				node,
				message: `The ${kind} \`${name}\` says signal on its own: an AbortSignal is \`abortSignal\` (\`runAbortSignal\` in a longer name), a process signal \`processSignal\`. Only another API's own option or export is \`${platformOptionName}\`: pass ours as \`${platformOptionName}: abortSignal\`.`,
			})
		}
		const checkIdentifier = (node: AstNode) => {
			const name = typeof node.name === 'string' ? node.name : ''
			if (lacksQualifier(name) && declaresName(node)) report(node, 'name', name)
		}
		/**
		 * Checks a quoted name of ours: a member's key (`'closeSignal'() {}`), an enum member's
		 * (`'closeSignal' = 1`) or an export's (`export { value as 'closeSignal' }`).
		 */
		const checkLiteralKey = (node: AstNode) => {
			const parent = node.parent
			if (parent === undefined) return
			const isKey =
				(memberTypes.has(parent.type) && isMemberKey(node, parent)) ||
				isObjectMethodKey(node, parent) ||
				(parent.type === 'TSEnumMember' && parent.id === node) ||
				(parent.type === 'ExportSpecifier' && parent.exported === node && parent.local?.value !== node.value) ||
				(parent.type === 'ExportAllDeclaration' && parent.exported === node)
			if (!isKey) return
			if (typeof node.value === 'string' && lacksQualifier(node.value)) report(node, 'name', node.value)
		}
		return {
			Program: (node: AstNode) => {
				const fileName = path.basename(context.filename).replace(sourceExtension, '')
				if (lacksQualifier(fileName)) report(node, 'file', fileName)
			},
			Identifier: checkIdentifier,
			PrivateIdentifier: checkIdentifier,
			Literal: checkLiteralKey,
		}
	},
}

export default {
	meta: { name: 'mesh-flow' },
	rules: { 'abort-signal-name': abortSignalName },
}
