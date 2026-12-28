import { describe, expect, test } from 'vitest'
import { initialsOf, priorityIconOf, typeIconOf } from '../src/ui/issue-look.mts'

describe('typeIconOf', () => {
	test.each([
		{ type: 'Bug', icon: 'bug' },
		{ type: 'Sub-task', icon: 'subtask' },
		{ type: 'Subtask', icon: 'subtask' },
		{ type: 'Task', icon: 'task' },
		{ type: 'Spike', icon: 'task' },
	])('gives $type the icon $icon', ({ type, icon }) => {
		// Act
		const found = typeIconOf(type)

		// Assert
		expect(found).toBe(icon)
	})
})

describe('priorityIconOf', () => {
	test.each([
		{ priority: 'Highest', icon: 'highest' },
		{ priority: 'P1', icon: undefined },
	])('gives $priority the icon $icon', ({ priority, icon }) => {
		// Act
		const found = priorityIconOf(priority)

		// Assert
		expect(found).toBe(icon)
	})
})

describe('initialsOf', () => {
	test.each([
		{ name: 'Ada', initials: 'A' },
		{ name: 'Ada de Vermeer', initials: 'AV' },
		{ name: '  ada  vermeer ', initials: 'AV' },
		{ name: '', initials: '' },
	])('makes "$name" "$initials"', ({ name, initials }) => {
		// Act
		const made = initialsOf(name)

		// Assert
		expect(made).toBe(initials)
	})
})
