/**
 * The GitLab connector, as workflow code uses it: `gitlab.connect({ url })` for a GitLab of your own,
 * or `gitlab.public` for gitlab.com, gives a connection with functions for code (`checkout`,
 * `describe`, `openMergeRequest`, `updateMergeRequest`, `mergedMergeRequest`, `review`, `triage`,
 * `publishedPackages`), tools for agents (`searchRepositories`, `searchCode`, `browse`, `push`,
 * `reply`) and a check for `verify` (`pipelinePasses`). In a prompt, the connection itself gives a
 * loop its tools for reading. Whatever needs a token runs on the host, through the gateway; the
 * sandbox never has one.
 *
 * @module
 */
export * as gitlab from '../gitlab.mts'
