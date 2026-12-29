import { buildContextMount } from './build-mounts.mts'

/**
 * Copies files from the build context as `COPY` does: a folder's contents into the destination, a
 * file onto the destination, or into it when there are several sources, a pattern, or a destination
 * that ends in `/`. Takes `folder` or `path`, the destination, then the sources as paths in the
 * build context: a pattern is matched on the host before, as Docker matches it. What it copies
 * keeps its mode and times, and is owned by root, as a `COPY` without `--chown` makes it, also a
 * file that was there before; a folder that was there keeps its own. Needs GNU tar, as packing does.
 */
export const copyScript = `set -e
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
		tar -C "$source" -cf - . | tar -C "$destination" -xof - --no-overwrite-dir
	else
		if [ "$mode" = folder ] || [ -d "$destination" ]; then
			mkdir -p "$destination"
			target="$destination/$(basename "$source")"
		else
			mkdir -p "$(dirname "$destination")"
			target=$destination
		fi
		cp -p "$source" "$target"
		chown 0:0 "$target"
	fi
done`

/**
 * Makes the folder it takes, and the folders on the way that aren't there yet, owned by the user and
 * group it takes after it, by number, as a Docker build makes a `WORKDIR` for the `USER` before it.
 */
export const workdirScript = `set -e
folder=$1
missing=''
next=$folder
while [ ! -e "$next" ]; do
	missing=$next
	next=$(dirname "$next")
done
mkdir -p "$folder"
if [ -n "$missing" ]; then chown -R "$2:$3" "$missing"; fi`
