/** A time as the page shows it, in the browser's own time zone. */
export function shownTime(iso: string): string {
	return new Date(iso).toLocaleString()
}
