/** Keys that are held a number of times, each until its last hold is let go. */
export interface CountedKeys {
	/** Holds `key` once more. The function it returns lets this hold go, and says whether it was the last one. */
	readonly hold: (key: string) => () => boolean
	/** Whether anything holds `key`. */
	readonly has: (key: string) => boolean
	/** The keys something holds. */
	readonly keys: () => IterableIterator<string>
}

/** Keys with no holds yet. */
export function countedKeys(): CountedKeys {
	const counts = new Map<string, number>()
	return {
		hold: (key) => {
			counts.set(key, (counts.get(key) ?? 0) + 1)
			let released = false
			return () => {
				if (released) return false
				released = true
				const remaining = (counts.get(key) ?? 1) - 1
				if (remaining > 0) counts.set(key, remaining)
				else counts.delete(key)
				return remaining <= 0
			}
		},
		has: (key) => counts.has(key),
		keys: () => counts.keys(),
	}
}
