/**
 * Lint rules of this repository's own, loaded by oxlint as a JS plugin (`jsPlugins` in `.oxlintrc.json`).
 */

/** The name an `AbortSignal` has in our own types, where platform APIs say `signal`. */
const abortSignalName = 'abortSignal'
const platformName = 'signal'

interface Node {
	readonly type: string
	readonly key?: Node
	readonly parameter?: Node
	readonly name?: string
	readonly computed?: boolean
}

interface RuleContext {
	readonly report: (descriptor: { readonly node: Node; readonly message: string }) => void
}

const declaredName = (node: Node) => {
	const key = node.key ?? node.parameter
	if (!key || node.computed === true) return undefined
	return key.type === 'Identifier' ? key.name : undefined
}

/**
 * unicorn's `name-replacements` checks variables and parameters, but not the members of a type,
 * because most short property names come from other APIs. This checks the members we declare:
 * a field `signal` in an interface, type or class of ours is `abortSignal`. Passing it on to a
 * platform API as `{ signal: abortSignal }` is an object literal, which this doesn't check.
 */
const abortSignalMember = {
	meta: {
		type: 'suggestion',
		docs: { description: `Name an AbortSignal member of our own types ${abortSignalName}, not ${platformName}.` },
	},
	create: (context: RuleContext) => {
		const check = (node: Node) => {
			if (declaredName(node) !== platformName) return
			context.report({
				node,
				message: `Name this member \`${abortSignalName}\`. Only a platform API's own option is called \`${platformName}\`; pass it as \`${platformName}: ${abortSignalName}\`.`,
			})
		}
		return {
			TSPropertySignature: check,
			PropertyDefinition: check,
			TSParameterProperty: check,
		}
	},
}

export default {
	meta: { name: 'mesh-flow' },
	rules: { 'abort-signal-member': abortSignalMember },
}
