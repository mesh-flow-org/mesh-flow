import type { ToolViewOptions } from '@mesh-flow/ui/connector'
import { component } from '@rooted/components'
import type { ShownIssue } from '../tools/shown-issue.mts'
import { httpsLink } from './https-link.mts'
import { initialsOf } from './initials.mts'
import { priorityIconOf, typeIconOf } from './issue-icons.mts'

/**
 * A Jira issue as a card that looks like Jira's own, which as a whole opens the issue in Jira, in a
 * new tab. What it shows came from the sandbox, so it's set as text, and an address that isn't
 * `https:` gets no link.
 */
export const IssueCard = component<ToolViewOptions<ShownIssue>>({
	name: 'atlassian-issue-card',
	onMount({ append, element, options }) {
		const { key, url, type, status, statusCategory, priority, summary, assignee, labels } = options.display

		const text = (textContent: string, classes: string[] = []) =>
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

		const row = (children: (HTMLElement | undefined)[], classes: string[] = []) =>
			element('span', {
				classes: ['issue-row', ...classes],
				children,
			})

		const shownPriority = (name: string) => {
			const icon = priorityIconOf(name)
			return row([icon === undefined ? undefined : picture(['issue-icon', `issue-priority-${icon}`]), text(name)])
		}

		const children = [
			row(
				[
					picture(['issue-icon', `issue-type-${typeIconOf(type)}`]),
					text(key, ['issue-key']),
					text(type),
					text(status, ['issue-status', `issue-status-${statusCategory ?? 'none'}`]),
				],
				['issue-header'],
			),
			text(summary),
			row(
				[
					...labels.map((label) => text(label, ['issue-label'])),
					row(
						[
							priority === null ? undefined : shownPriority(priority),
							assignee === null ? undefined : picture(['issue-avatar'], initialsOf(assignee)),
							text(assignee ?? 'Unassigned'),
						],
						['issue-people'],
					),
				],
				['issue-footer'],
			),
		]
		const href = httpsLink(url)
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
