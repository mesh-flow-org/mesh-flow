/**
 * Jira's webhooks for `webhook` triggers: `jira.connect({ url })` gives a schema per event of that
 * Jira, at the URL `atlassian.cloud` connects to, and `onIssueLabeled(workflow, label)` as a ready-made trigger, and `jira.triggerOptions` has
 * Jira's signature scheme and delivery header filled in.
 *
 * @module
 */
export * as jira from '../hooks.mts'
