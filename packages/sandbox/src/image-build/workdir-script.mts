/**
 * Makes the folder it takes, and the folders on the way that aren't there yet, owned by the user and
 * group it takes after it, by number, as a Docker build makes a `WORKDIR` for the `USER` before it.
 */
export const workdirScript = `set -e
folder=$1
userId=$2
groupId=$3
missing=''
next=$folder
while [ ! -e "$next" ]; do
	missing=$next
	next=$(dirname "$next")
done
mkdir -p "$folder"
if [ -n "$missing" ]; then chown -R "$userId:$groupId" "$missing"; fi`
