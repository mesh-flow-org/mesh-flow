/** Makes a value once per key, and gives the same one after that. */
export function oncePerKey<Value>(): (key: string, make: () => Value) => Value {
	const made = new Map<string, Value>()
	return (key, make) => {
		const known = made.get(key)
		if (known !== undefined) return known
		const value = make()
		made.set(key, value)
		return value
	}
}
