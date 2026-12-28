import { connectorUi } from '@mesh-flow/ui/connector'
import { ShownIssue } from '../tools/shown-issue.mts'
import styles from './issue-card.css?inline'
import { IssueCard } from './issue-card.mts'

/** The view of each tool that has one, by the tool's name. */
export const ui = connectorUi({
	jiraIssue: {
		display: ShownIssue,
		styles,
		view: IssueCard,
	},
})
