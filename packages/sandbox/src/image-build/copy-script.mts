import { buildContextMount } from './build-mounts.mts'
import { rootUser } from './build-user.mts'

/** What tells {@link copyScript} to copy into the destination, as a folder. */
export const copyIntoFolder = 'folder'

/** What tells {@link copyScript} to copy onto the destination, as a path. */
export const copyOntoPath = 'path'

/** The owner of what a `COPY` copies, as `chown` takes it: root, as a `COPY` without `--chown` makes it. */
const copiedOwner = `${String(rootUser.userId)}:${String(rootUser.groupId)}`

/**
 * Copies files from the build context as `COPY` does: a folder's contents into the destination, a
 * file onto the destination, or into it when there are several sources, a pattern, or a destination
 * that ends in `/`. Takes {@link copyIntoFolder} or {@link copyOntoPath}, the destination, then the
 * sources as paths in the build context: a pattern is matched on the host before, as Docker matches
 * it.
 *
 * What it copies keeps its mode and times, and is owned by root, also a file that was there before.
 * A folder that was there keeps its own, and one that is a symbolic link, such as `/bin` in an image
 * with a merged `/usr`, stays one, as Docker writes through it. Copying a file onto a folder fails, as
 * it does in Docker. Needs GNU tar, as packing does.
 */
export const copyScript = `set -e
# Where the shell has it, so a source that tar can't read in full fails the COPY too.
if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi
umask 022
mode=$1
destination=$2
shift 2
for relative in "$@"; do
	source="${buildContextMount}/$relative"
	if [ ! -e "$source" ]; then
		echo "COPY $relative matches no file that .dockerignore doesn't leave out." >&2
		exit 1
	fi
	if [ -d "$source" ]; then
		mkdir -p "$destination"
		tar -C "$source" -cf - . | tar -C "$destination" -xof - --no-overwrite-dir --keep-directory-symlink
		continue
	fi
	if [ "$mode" = ${copyIntoFolder} ] || [ -d "$destination" ]; then
		mkdir -p "$destination"
		target="$destination/$(basename "$source")"
	else
		mkdir -p "$(dirname "$destination")"
		target=$destination
	fi
	# A link there is replaced, not written through, as Docker does.
	if [ -L "$target" ]; then rm -f "$target"; fi
	if [ -d "$target" ]; then
		echo "COPY $relative can't copy a file onto $target, a folder." >&2
		exit 1
	fi
	cp -p "$source" "$target"
	chown ${copiedOwner} "$target"
done`
