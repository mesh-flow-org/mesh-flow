import { duration } from '@mesh-flow/duration'

/** How long a test engine's `close` may take to pause its sandboxes and close its backend. */
export const closeDeadlines = () => ({ pause: duration.of('5s').toAbortSignal(), backend: duration.of('10s').toAbortSignal() })
