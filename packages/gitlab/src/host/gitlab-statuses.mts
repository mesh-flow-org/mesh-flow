/** GitLab's answer to a merge request opened for a branch that has one open already, as when two runs open it at once. */
export const conflict = 409

/** The answer of a GitLab, or a proxy in front of it, that waited too long for the request. */
export const requestTimeout = 408

/** GitLab's answer to a request it can't serve as asked, such as a code search across projects without advanced search. */
export const badRequest = 400

/** GitLab's answer to a request the token may not make, such as a scope its tier doesn't have. */
export const forbidden = 403
