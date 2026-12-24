import { z } from 'zod'

/**
 * A connector's session, as the control API shows it: signed in, until when if the connector knows,
 * or a sign-in needed, or why the connector couldn't tell.
 */
export const ShownSession = z.discriminatedUnion('status', [
	z.object({ status: z.literal('signed-in'), expiresAt: z.iso.datetime().optional() }),
	z.object({ status: z.literal('sign-in-needed') }),
	z.object({ status: z.literal('failed'), reason: z.string() }),
])
export type ShownSession = z.infer<typeof ShownSession>

/**
 * A connector the engine loaded, as the control API shows it: its name, its package, whether it
 * signs in, and its session, for a connector that signs in and can tell.
 */
export const ShownConnector = z.object({
	name: z.string(),
	package: z.string(),
	signsIn: z.boolean(),
	session: ShownSession.optional(),
})
export type ShownConnector = z.infer<typeof ShownConnector>
