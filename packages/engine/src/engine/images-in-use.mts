import type { RunRecord } from '../runs/run-record.mts'

/**
 * The sandbox images runs use: those of runs that aren't archived, since an archived run is done
 * with its image, and those `claimed` while a run starts, is archived or is brought back.
 */
export function imagesInUse(records: Iterable<RunRecord>, claimed: Iterable<string>): Set<string> {
	const inUse = new Set(claimed)
	for (const record of records) {
		if (record.archivedAt === undefined) inUse.add(record.app.sandbox.image)
	}
	return inUse
}
