/**
 * Jira's webhooks for `webhook` triggers. `jira.connect({ url })` gives the events of the Jira at
 * that URL, as zod schemas, and `onIssueLabeled(workflow, label)` as a ready-made trigger.
 * `jira.triggerOptions` has Jira's signature scheme and delivery header filled in.
 *
 * @module
 */
export * as jira from '../hooks.mts'
