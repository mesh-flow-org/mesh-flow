import { abortable } from '../abortable.mts'
import type { BuildSandbox } from './build-from-dockerfile.mts'
import { scriptName, shell } from './build-shell.mts'
import { rootUser } from './build-user.mts'

/**
 * Says how big what packing takes of the root filesystem is: every top-level entry but `/proc`,
 * `/sys`, `/dev` and the folders it takes after it, in bytes with GNU du, or in KiB with one that
 * can't count bytes, such as BusyBox's. Says nothing without du. Not `du -x`: gVisor's overlay
 * gives the root folder a device of its own, so that counts nothing there.
 */
export const rootfsBytesScript = `excluded=" /proc /sys /dev $* "
set --
for entry in /* /.[!.]* /..?*; do
	if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then continue; fi
	case "$excluded" in *" $entry "*) continue ;; esac
	set -- "$@" "$entry"
done
bytes=$(du -sbc -- "$@" 2>/dev/null | tail -n 1)
if [ -n "$bytes" ]; then echo "bytes \${bytes%%[!0-9]*}"; exit 0; fi
kibibytes=$(du -skc -- "$@" 2>/dev/null | tail -n 1)
if [ -n "$kibibytes" ]; then echo "kibibytes \${kibibytes%%[!0-9]*}"; fi`

/** What {@link rootfsBytesScript} says. */
const sizePattern = /^(?<unit>bytes|kibibytes) (?<amount>\d+)$/m

/** Bytes in a KiB. */
const bytesPerKibibyte = 1024

/**
 * About how many bytes packing the build sandbox's root filesystem writes, for a progress bar:
 * what du counts, which leaves out tar's headers, and with KiB counts the blocks files take. Packing
 * leaves out `excluded`, top-level folders such as the build's own mounts, and so does the count.
 * Nothing when the base image has no du, it fails, or it counts nothing. Rejects at once on an
 * abort, also when the sandbox's run doesn't stop.
 */
export async function rootfsBytes(
	sandbox: Pick<BuildSandbox, 'run'>,
	excluded: readonly string[],
	abortSignal: AbortSignal,
): Promise<number | undefined> {
	const { output } = await abortable(
		sandbox.run(
			{
				command: [...shell, rootfsBytesScript, scriptName, ...excluded],
				environment: {},
				workingDirectory: '/',
				...rootUser,
				network: false,
			},
			abortSignal,
		),
		abortSignal,
	).catch((error: unknown) => {
		if (abortSignal.aborted) throw error
		return { output: '' }
	})
	const size = sizePattern.exec(output)?.groups
	if (size?.amount === undefined) return undefined
	const bytes = Number(size.amount) * (size.unit === 'bytes' ? 1 : bytesPerKibibyte)
	return bytes > 0 ? bytes : undefined
}
