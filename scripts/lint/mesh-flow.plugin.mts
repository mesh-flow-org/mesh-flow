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
	readonly name?: string
	readonly value?: unknown
	readonly id?: AstNode
	readonly key?: AstNode
	readonly computed?: boolean
	readonly shorthand?: boolean
	readonly params?: readonly AstNode[]
	readonly left?: AstNode
	readonly parameter?: AstNode
}

/** The part of oxlint's rule context this rule uses. */
interface RuleContext {
	readonly filename: string
	readonly report: (descriptor: { readonly node: AstNode; readonly message: string }) => void
}

/** The words of a name in camelCase, PascalCase or kebab-case, lowercased: `runAbortSignal` is run, abort, signal. */
function wordsOf(name: string): string[] {
	return name
		.split(/[-_.]|(?<=[a-z0-9])(?=[A-Z])/)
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

/** Whether `node`, an identifier, declares a name rather than reading one. */
function declaresName(node: AstNode): boolean {
	const parent = node.parent
	if (parent === undefined) return false
	switch (parent.type) {
		case 'VariableDeclarator':
		case 'FunctionDeclaration':
		case 'FunctionExpression':
		case 'ClassDeclaration':
		case 'ClassExpression':
		case 'TSInterfaceDeclaration':
		case 'TSTypeAliasDeclaration':
		case 'TSEnumDeclaration':
			return parent.id === node || isParameter(node, parent)
		case 'ArrowFunctionExpression':
		case 'TSDeclareFunction':
		case 'TSFunctionType':
		case 'TSMethodSignature':
		case 'TSCallSignatureDeclaration':
		case 'TSConstructSignatureDeclaration':
			return isParameter(node, parent) || (parent.type === 'TSMethodSignature' && parent.key === node && parent.computed !== true)
		case 'AssignmentPattern':
			return parent.left === node
		case 'ArrayPattern':
		case 'RestElement':
		case 'TSParameterProperty':
			return true
		case 'Property':
			// In a destructuring, the value is the name it declares: `{ signal }` or `{ signal: name }`.
			return parent.parent?.type === 'ObjectPattern' && parent.value === node
		case 'PropertyDefinition':
		case 'AccessorProperty':
		case 'MethodDefinition':
		case 'TSPropertySignature':
		case 'TSAbstractPropertyDefinition':
		case 'TSAbstractMethodDefinition':
			return parent.key === node && parent.computed !== true
		default:
			return false
	}
}

/**
 * An `AbortSignal` is an `abortSignal`, in every name of ours: variables, parameters, functions,
 * destructured names, members of our types and classes (private ones too) and file names, also as
 * a part of a longer name (`runAbortSignal`). A process signal is a `processSignal`. Only a platform
 * or package API's own option keeps `signal`; an object literal that passes ours on to it as
 * `{ signal: abortSignal }` isn't a name of ours, so this doesn't check it.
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
				message: `The ${kind} \`${name}\` says signal on its own: an AbortSignal is \`abortSignal\` (\`runAbortSignal\` in a longer name), a process signal \`processSignal\`. Only another API's own option is \`${platformOptionName}\`: pass ours as \`${platformOptionName}: abortSignal\`.`,
			})
		}
		const checkIdentifier = (node: AstNode) => {
			const name = node.name ?? ''
			if (lacksQualifier(name) && declaresName(node)) report(node, 'name', name)
		}
		const checkLiteralKey = (node: AstNode) => {
			if (typeof node.value !== 'string' || !lacksQualifier(node.value)) return
			const parent = node.parent
			const isMemberKey = parent?.key === node && (parent.type === 'TSPropertySignature' || parent.type === 'PropertyDefinition')
			if (isMemberKey) report(node, 'member', node.value)
		}
		return {
			Program: (node: AstNode) => {
				const fileName = path.basename(context.filename).replace(/\..*$/, '')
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
