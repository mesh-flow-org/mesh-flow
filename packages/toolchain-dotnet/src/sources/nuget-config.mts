import path from 'node:path'
import { EntityDecoder, XML } from '@nodable/entities'
import XMLBuilder from 'fast-xml-builder'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'

/** A package source, as a `NuGet.Config` lists it: its name and its v3 service index. */
export interface NugetSource {
	readonly name: string
	readonly url: string
}

/** A node of a config in the parser's ordered form: one element or comment, with its attributes under `:@`. */
type ConfigNode = Record<string, unknown>

/** Whether `value` is a list of nodes in the parser's ordered form, as the parser hands back each element's children. */
function isNodeList(value: unknown): value is ConfigNode[] {
	return Array.isArray(value) && value.every((node) => typeof node === 'object' && node !== null && !Array.isArray(node))
}

/** Parser and builder settings both share, so a config comes out as it went in. */
const sharedSettings = {
	ignoreAttributes: false,
	attributeNamePrefix: '',
	preserveOrder: true,
	commentPropName: '#comment',
} as const

const parser = new XMLParser({
	...sharedSettings,
	parseAttributeValue: false,
	parseTagValue: false,
	entityDecoder: new EntityDecoder({ namedEntities: XML, numericAllowed: true }),
})

const builder = new XMLBuilder({ ...sharedSettings, format: true, suppressEmptyNode: true, indentBy: '\t' })

/** The XML declaration every config starts with. */
const declaration: ConfigNode = { '?xml': [{ '#text': '' }], ':@': { version: '1.0', encoding: 'utf-8' } }

/**
 * A config that lists `sources` and only them: `<clear />` first drops what a config read before
 * it lists, such as nuget.org, which the .NET CLI adds to a user-level config it creates itself.
 */
export function sourcesConfig(sources: readonly NugetSource[]): string {
	const added = sources.map((source) => ({ add: [], ':@': { key: source.name, value: source.url, protocolVersion: '3' } }))
	return `${builder.build([declaration, { configuration: [{ packageSources: [{ clear: [] }, ...added] }] }])}\n`
}

/** Sections whose `<add value>` is a folder when it isn't a URL. */
const folderSections = new Set(['packagesources', 'fallbackpackagefolders'])

/** Keys of `<config>` whose value is a folder. */
const folderKeys = new Set(['globalpackagesfolder', 'repositorypath'])

/** A value that names no folder relative to the config: a URL, an absolute path, or one from the environment or the home folder. */
const notRelative = /^(?:[a-z][a-z\d+.-]*:\/\/|[/\\]|[a-z]:[/\\]|%|~|\$)/i

/**
 * The config in `text`, as it reads when moved out of `directory`: each folder it names relative
 * to itself, such as a local feed `./packages` or a `globalPackagesFolder`, resolved against
 * `directory`, since NuGet reads them relative to the config's own folder. Everything else stays.
 */
export function movedConfig(text: string, directory: string): string {
	const nodes: unknown = parser.parse(text)
	if (!isNodeList(nodes)) throw new Error('The NuGet config has no XML elements.')
	for (const configuration of childrenNamed(nodes, 'configuration'))
		for (const section of configuration)
			for (const [name, entries] of Object.entries(section)) {
				const lowerName = name.toLowerCase()
				if (!isNodeList(entries) || !(folderSections.has(lowerName) || lowerName === 'config')) continue
				for (const entry of entries) resolveFolder(entry, lowerName, directory)
			}
	return `${builder.build(nodes)}\n`
}

/** The children of each element named `name` among `nodes`. */
function childrenNamed(nodes: readonly ConfigNode[], name: string): ConfigNode[][] {
	return nodes.flatMap((node) => {
		const children = node[name]
		return isNodeList(children) ? [children] : []
	})
}

/** The attributes of an `<add>` entry that matter here: its key and its value. */
const AddAttributes = z.looseObject({ key: z.string().optional(), value: z.string() })

/** Resolves an `<add>` entry's folder against `directory`, when the section's entry names one relative to the config. */
function resolveFolder(entry: ConfigNode, section: string, directory: string): void {
	if (!('add' in entry)) return
	const attributes = AddAttributes.safeParse(entry[':@']).data
	if (attributes === undefined || attributes.value === '' || notRelative.test(attributes.value)) return
	const namesFolder = folderSections.has(section) || folderKeys.has(attributes.key?.toLowerCase() ?? '')
	if (namesFolder) entry[':@'] = { ...attributes, value: path.resolve(directory, attributes.value) }
}
