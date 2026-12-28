/** `$NAME` and `${NAME}` in `text` replaced with their values, and with nothing when there is none, as a Docker build does. */
export function expandVariables(text: string, variables: Readonly<Record<string, string>>): string {
	return text.replaceAll(/\\\$|\$\{(\w+)\}|\$(\w+)/g, (match, braced: string | undefined, bare: string | undefined) => {
		if (match === '\\$') return '$'
		const name = braced ?? bare ?? ''
		return Object.hasOwn(variables, name) ? (variables[name] ?? '') : ''
	})
}
