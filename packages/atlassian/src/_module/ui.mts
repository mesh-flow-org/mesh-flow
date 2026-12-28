/**
 * The connector's views of its tool calls in the UI's run view. The UI loads it in the browser, from
 * the package as installed where `mesh-flow ui` runs.
 *
 * @module
 */
import { connectorUi } from '@mesh-flow/ui/connector'
import { ShownIssue } from '../tools/shown-issue.mts'
import styles from '../ui/issue-card.css?inline'
import { IssueCard } from '../ui/issue-card.mts'

export const ui = connectorUi({
	jiraIssue: {
		display: ShownIssue,
		styles,
		view: IssueCard,
	},
})
