/** A stylesheet as a string: tsdown puts it in the bundle. */
declare module '*.css?inline' {
	const css: string
	export default css
}
