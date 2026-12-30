/** GitLab's answer to a merge request opened for a branch that has one open already, as when two runs open it at once. */
export const conflict = 409

/** The answer of a GitLab, or a proxy in front of it, that waited too long for the request. */
export const requestTimeout = 408
