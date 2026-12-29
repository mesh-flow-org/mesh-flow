/** The first letters of a person's first and last name, as Jira's avatars have them. */
export function initialsOf(name: string): string {
	const words = name.split(/\s+/).filter((word) => word !== '')
	const [first] = words
	const last = words.length > 1 ? words.at(-1) : undefined
	return [first, last]
		.map((word) => word?.match(/./u)?.[0] ?? '')
		.join('')
		.toUpperCase()
}
