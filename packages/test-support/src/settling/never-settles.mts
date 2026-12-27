/**
 * A promise that never settles: stands in for work that hangs, such as a model that never answers
 * or a tool that ignores its abort signal.
 */
export function neverSettles<Value = never>(): Promise<Value> {
	return new Promise<Value>(() => undefined)
}
