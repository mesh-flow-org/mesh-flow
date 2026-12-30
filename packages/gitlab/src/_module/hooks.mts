/**
 * GitLab's webhooks for `webhook` triggers: `gitlab.connect({ url })` or `gitlab.public` gives a
 * schema per event of that GitLab, and `gitlab.triggerOptions` has GitLab's secret header and
 * delivery header filled in.
 *
 * @module
 */
export * as gitlab from '../hooks.mts'
