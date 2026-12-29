import { scriptName, shell } from './build-shell.mts'

/** Who a build command runs as, by number. */
export interface BuildUser {
	readonly userId: number
	readonly groupId: number
}

/** Who `COPY`, `WORKDIR` and lookups run as: root, as in a Docker build. */
export const rootUser: BuildUser = { userId: 0, groupId: 0 }

/** Runs a command in the build as root, and gives what it wrote. */
export type RunAsRoot = (command: readonly string[]) => Promise<{ readonly output: string }>

/**
 * The user and group a `USER` names, by number or looked up by name in the image. A lookup that
 * fails because the build was aborted rejects with that abort.
 */
export async function resolveUser(text: string, runAsRoot: RunAsRoot, abortSignal: AbortSignal): Promise<BuildUser> {
	const [name = '', group] = text.split(':')
	const outputOf = (command: readonly string[]) =>
		runAsRoot(command).catch((error: unknown) => {
			if (abortSignal.aborted) throw error
			return { output: '' }
		})
	const lookUp = async (command: readonly string[], missing: string) => {
		const found = numberIn((await outputOf(command)).output.trim())
		if (found === undefined) throw new Error(`USER ${text}: the image has no ${missing}.`)
		return found
	}
	const userId = numberIn(name) ?? (await lookUp(['id', '-u', name], `user ${name}`))
	if (group !== undefined) {
		const groupId =
			numberIn(group) ?? (await lookUp([...shell, 'grep "^$1:" /etc/group | cut -d: -f3', scriptName, group], `group ${group}`))
		return { userId, groupId }
	}
	if (numberIn(name) === undefined) return { userId, groupId: await lookUp(['id', '-g', name], `user ${name}`) }
	// A user id without a user in the image has group 0, as in Docker.
	const { output } = await outputOf([...shell, 'id -g "$1" 2>/dev/null || echo 0', scriptName, String(userId)])
	return { userId, groupId: numberIn(output.trim()) ?? 0 }
}

/** The number `value` is, when it's only digits. */
function numberIn(value: string): number | undefined {
	return /^\d+$/.test(value) ? Number(value) : undefined
}
