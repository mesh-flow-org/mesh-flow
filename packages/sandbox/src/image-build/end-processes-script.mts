import { forwarderMount } from './build-mounts.mts'

/** How often the script looks for processes: again for what one started just before it was ended. */
const passes = 3

/**
 * Ends every process a `RUN` left behind, as a Docker build ends them with the step: one that goes on
 * would write in the root filesystem while a later step runs, or while it's packed. All but the
 * sandbox's own: its first process, the forwarder, and this script with what started it.
 */
export const endProcessesScript = `passes=${String(passes)}
while [ "$passes" -gt 0 ]; do
	for process in /proc/[0-9]*; do
		id=\${process#/proc/}
		if [ "$id" = 1 ] || [ "$id" = "$$" ] || [ "$id" = "$PPID" ]; then continue; fi
		if [ "$process/exe" -ef ${forwarderMount} ]; then continue; fi
		kill -9 "$id" 2>/dev/null || true
	done
	passes=$((passes - 1))
done`
