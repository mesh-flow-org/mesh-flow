import { MissingSetting } from '@mesh-flow/gateway'
import { z } from 'zod'

/** What a connector's `missingSettings` may return: missing settings, or the lines of text of an older gateway. */
const MissingSettingsAnswer = z.array(z.union([MissingSetting, z.string()]))

/** A setting the connector `connector` has only a message for, marked as the connector's. */
function connectorMessage(connector: string, message: string): MissingSetting {
	return { message, fix: { kind: 'other', connector } }
}

/**
 * What a connector's `missingSettings` returned, as missing settings. A connector is a package
 * the user installed, so it may be built against an older gateway, whose `missingSettings` gave
 * lines of text: each becomes a setting with only its message. Anything else is one setting that
 * says the connector answered with something the engine can't read. A setting with only its
 * message gets the connector's name, so a page shows it with that connector.
 */
export function checkedMissingSettings(connector: string, returned: unknown): MissingSetting[] {
	const checked = MissingSettingsAnswer.safeParse(returned)
	if (!checked.success)
		return [connectorMessage(connector, `The ${connector} connector said what it's missing in a way the engine can't read.`)]
	return checked.data.map((setting) => {
		if (typeof setting === 'string') return connectorMessage(connector, setting)
		if (setting.fix.kind === 'other') return connectorMessage(connector, setting.message)
		return setting
	})
}
