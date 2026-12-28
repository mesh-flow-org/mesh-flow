import type { ToolViewOptions } from '@mesh-flow/ui/connector'
import { component } from '@rooted/components'
import type { ShownIssue } from '../tools/shown-issue.mts'
import { initialsOf, priorityIconOf, typeIconOf } from './issue-look.mts'
import { webLink } from './web-link.mts'

/**
 * A Jira issue as a card that looks like Jira's own, which as a whole opens the issue in Jira, in a
 * new tab. What it shows came from the sandbox, so it's set as text, and an address that isn't
 * `https:` gets no link.
 */
export const IssueCard = component<ToolViewOptions<ShownIssue>>({
	name: 'atlassian-issue-card',
	onMount({ append, element, options }) {
		const { key, url, type, status, statusCategory, priority, summary, assignee, labels } = options.display

		const text = (classes: string | string[], textContent: string) =>
			element('span', {
				classes,
				textContent,
			})

		/** A picture next to the text that says the same, so a screen reader skips it. */
		const picture = (classes: string[], textContent = '') =>
			element('span', {
				classes,
				textContent,
				aria: {
					hidden: 'true',
				},
			})

		const row = (classes: string, children: HTMLElement[]) =>
			element('span', {
				classes: ['issue-row', classes],
				children,
			})

		const shownPriority = (name: string) => {
			const icon = priorityIconOf(name)
			return row('issue-priority', [
				...(icon === undefined ? [] : [picture(['issue-icon', `issue-priority-${icon}`])]),
				text('issue-priority-name', name),
			])
		}

		const children = [
			row('issue-header', [
				picture(['issue-icon', `issue-type-${typeIconOf(type)}`]),
				text('issue-key', key),
				text('issue-type', type),
				text(['issue-status', `issue-status-${statusCategory ?? 'none'}`], status),
			]),
			text('issue-summary', summary),
			row('issue-footer', [
				...labels.map((label) => text('issue-label', label)),
				row('issue-people', [
					...(priority === null ? [] : [shownPriority(priority)]),
					...(assignee === null ? [] : [picture(['issue-avatar'], initialsOf(assignee))]),
					text('issue-assignee', assignee ?? 'Unassigned'),
				]),
			]),
		]
		const href = webLink(url)
		if (href === undefined) {
			append(
				element('div', {
					classes: 'atlassian-issue-card',
					children,
				}),
			)
			return
		}
		append(
			element('a', {
				classes: 'atlassian-issue-card',
				href,
				target: '_blank',
				rel: 'noopener noreferrer',
				children,
			}),
		)
	},
})
