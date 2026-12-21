import path from 'node:path'
import { parseAst } from 'rolldown/parseAst'

/** A call of `mount` in a source file. */
export interface MountCall {
	/** The path it mounts, or nothing when it isn't a string literal. */
	readonly specifier: string | undefined
	readonly start: number
	/** Where what the build packed goes in: after the path. */
	readonly end: number
	/** The call as written, for an error. */
	readonly text: string
}

/** The package `mount` comes from. */
const corePackage = '@mesh-flow/core'

/** A node of the syntax tree, as far as finding calls goes. */
interface SyntaxNode {
	readonly type: string
	readonly start: number
	readonly end: number
	readonly [field: string]: unknown
}

/**
 * The calls of `mount` from `@mesh-flow/core` in `code`: by its imported name, or as a property of
 * the package imported whole (`core.mount`).
 */
export function mountCalls(code: string, file: string): readonly MountCall[] {
	const program = parseAst(code, { lang: languageOf(file) }, file)
	const names = new Set<string>()
	const namespaces = new Set<string>()
	for (const statement of program.body) {
		if (statement.type !== 'ImportDeclaration' || statement.source.value !== corePackage) continue
		for (const specifier of statement.specifiers) {
			if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(specifier.local.name)
			else if (specifier.type === 'ImportSpecifier' && nameOf(specifier.imported) === 'mount') names.add(specifier.local.name)
		}
	}
	if (names.size === 0 && namespaces.size === 0) return []
	const calls: MountCall[] = []
	for (const node of nodesIn(program)) {
		if (node.type !== 'CallExpression' || !isMountCallee(node.callee, names, namespaces)) continue
		const argumentNodes = Array.isArray(node.arguments) ? node.arguments.filter(isSyntaxNode) : []
		const [first] = argumentNodes
		calls.push({
			specifier: argumentNodes.length === 1 && first !== undefined ? literalText(first) : undefined,
			start: node.start,
			end: first?.end ?? node.end,
			text: code.slice(node.start, node.end),
		})
	}
	return calls
}

function languageOf(file: string): 'js' | 'jsx' | 'ts' | 'tsx' {
	const extension = path.extname(file)
	if (extension === '.tsx') return 'tsx'
	if (extension === '.jsx') return 'jsx'
	return ['.ts', '.mts', '.cts'].includes(extension) ? 'ts' : 'js'
}

function nameOf(node: { readonly type: string; readonly name?: string; readonly value?: unknown }): string | undefined {
	if (node.type === 'Identifier') return node.name
	return typeof node.value === 'string' ? node.value : undefined
}

function isMountCallee(callee: unknown, names: ReadonlySet<string>, namespaces: ReadonlySet<string>): boolean {
	if (!isSyntaxNode(callee)) return false
	if (callee.type === 'Identifier') return names.has(String(callee.name))
	if (callee.type !== 'MemberExpression' || callee.computed === true) return false
	const { object, property } = callee
	return (
		isSyntaxNode(object) &&
		object.type === 'Identifier' &&
		namespaces.has(String(object.name)) &&
		isSyntaxNode(property) &&
		property.name === 'mount'
	)
}

/** The text of a string literal, or of a template literal without values in it. */
function literalText(node: SyntaxNode): string | undefined {
	if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : undefined
	if (node.type !== 'TemplateLiteral' || !Array.isArray(node.quasis) || node.quasis.length !== 1) return undefined
	const [quasi] = node.quasis.filter(isSyntaxNode)
	const value = quasi?.value
	return typeof value === 'object' && value !== null && 'cooked' in value && typeof value.cooked === 'string' ? value.cooked : undefined
}

/** Every node in the tree under `root`, `root` first. */
function* nodesIn(root: unknown): Generator<SyntaxNode> {
	const pending: unknown[] = [root]
	while (pending.length > 0) {
		const value: unknown = pending.pop()
		if (Array.isArray(value)) pending.push(...(value as unknown[]))
		else if (isSyntaxNode(value)) {
			yield value
			pending.push(...Object.values(value))
		}
	}
}

function isSyntaxNode(value: unknown): value is SyntaxNode {
	return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string' && 'start' in value
}
