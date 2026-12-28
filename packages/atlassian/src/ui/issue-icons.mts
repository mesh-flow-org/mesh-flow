/** The types Jira ships with, by the names it gives them, and the icon of each. */
const typeIcons: ReadonlyMap<string, string> = new Map([
	['bug', 'bug'],
	['epic', 'epic'],
	['story', 'story'],
	['sub-task', 'subtask'],
	['subtask', 'subtask'],
])

/** The priorities Jira ships with, whose names are also the names of their icons. */
const priorityIcons: ReadonlySet<string> = new Set(['highest', 'high', 'medium', 'low', 'lowest'])

/** The icon of an issue type: its own for a type Jira ships with, a task's for any other. */
export function typeIconOf(type: string): string {
	return typeIcons.get(type.toLowerCase()) ?? 'task'
}

/** The icon of a priority, or `undefined` for one a site named itself, which shows as its name only. */
export function priorityIconOf(priority: string): string | undefined {
	const name = priority.toLowerCase()
	return priorityIcons.has(name) ? name : undefined
}
