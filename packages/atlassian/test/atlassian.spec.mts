import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { toPrompt } from '@mesh-flow/core'
import { duration } from '@mesh-flow/duration'
import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'
import { atlassian } from '../src/_module/atlassian.mts'
import type { JiraConnection } from '../src/jira-connection.mts'
import { atlassianHostTools } from '../src/_module/host.mts'
import { stubs } from '../src/stubs.mts'
import { maxImageBytes, maxImageBytesPerIssue } from '../src/host/jira/attachments.mts'
import { keyedCommentProperty } from '../src/host/jira/jira-host-tools.mts'
import { fakeAtlassian, fakeIssue, pngSignature, type FakeAtlassian, type FakeRequest } from './support/fake-atlassian.mts'
import { quickRetry, runOnFake, type Arrangement } from './support/run-on-fake.mts'
import { runOnGateway, testGateway } from '@mesh-flow/connector-test-support'

/** The organization's Jira and Confluence on one Cloud site. */
const companyAtlassian = atlassian.cloud({
	jira: 'https://example.atlassian.net',
	confluence: 'https://example.atlassian.net',
})
const companyJira = companyAtlassian.jira
const companyWiki = companyAtlassian.confluence

/** The Atlassian account the host signs in with. */
const settings = {
	'atlassian/cloud/email': 'bot@example.com',
	'atlassian/cloud/token': 'cloud-token',
}

/** How the host signs in to every site: the account's email and token, as basic auth. */
const authorization = `Basic ${Buffer.from('bot@example.com:cloud-token').toString('base64')}`

const jiraUrl = 'https://example.atlassian.net'
const jiraApi = '/rest/api/3'
const confluenceApi = '/wiki/rest/api'
const pageUrl = 'https://example.atlassian.net/wiki/spaces/TEAM/pages/12345'

/** The account id of the person the tests mention. */
const mentionId = '5b10'

/** How Jira renders a mention of `name`. */
const mention = (name: string) =>
	`<a href="/secure/ViewProfile.jspa?accountId=${mentionId}" class="user-hover" data-account-id="${mentionId}">@${name}</a>`

/** Whether a request read an attachment's bytes. */
const isAttachmentRequest = (request: FakeRequest) => request.path.startsWith('/secure/attachment/')

/**
 * A fetch that answers `status` to the requests `fails` picks, and passes the rest to `fake`, with
 * the requests it failed.
 */
function failing(fake: FakeAtlassian, status: number, fails: (method: string, pathname: string) => boolean) {
	const failed: string[] = []
	const send: typeof fetch = async (input, init) => {
		const { pathname } = new URL(input instanceof Request ? input.url : input)
		const method = init?.method ?? 'GET'
		if (!fails(method, pathname)) return fake.fetch(input, init)
		failed.push(`${method} ${pathname}`)
		return new Response('{}', { status })
	}
	return { send, failed }
}

/** Collects an issue of `connection` and reads back its Markdown. */
async function collectMarkdown(connection: JiraConnection, key: string) {
	const story = await connection.collect(key)
	return { story, markdown: await readFile(story[toPrompt](), 'utf8') }
}

/** The YAML between the `---` lines a written issue or page starts with. */
function frontmatterOf(markdown: string): unknown {
	const [, yaml] = /^---\n([\s\S]*?)\n---\n/.exec(markdown) ?? []
	if (yaml === undefined) throw new Error('The Markdown has no frontmatter.')
	return parse(yaml)
}

describe('connections', () => {
	test('collect writes the issue as Markdown into the workspace and renders as its path', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					labels: ['web'],
					comments: [{ id: '1', author: 'Rita Reporter', created: '2026-11-10T10:00:00.000Z', html: '<p>Also on <em>iOS</em>.</p>' }],
					links: [
						{
							type: { inward: 'is blocked by', outward: 'blocks' },
							inwardIssue: { key: 'PROJ-3', fields: { summary: 'Session API', status: { name: 'Done' } } },
						},
					],
				}),
			],
		}

		// Act
		const { fake, started, result } = await runOnFake(settings, arrangement, async () => {
			const story = await companyJira.collect('PROJ-7')
			return { story, rendered: story[toPrompt](), markdown: await readFile(story[toPrompt](), 'utf8') }
		})

		// Assert
		expect(result.rendered).toBe(path.join(started.workspace, 'jira', 'PROJ-7.md'))
		expect(result.story.url).toBe(`${jiraUrl}/browse/PROJ-7`)
		expect(result.story.statusCategory).toBe('to-do')
		expect(frontmatterOf(result.markdown)).toMatchObject({
			key: 'PROJ-7',
			summary: 'Login fails on Safari',
			url: `${jiraUrl}/browse/PROJ-7`,
			labels: ['web'],
			links: [{ relation: 'is blocked by', key: 'PROJ-3', summary: 'Session API', status: 'Done' }],
		})
		expect(result.markdown).toContain('# PROJ-7: Login fails on Safari')
		expect(result.markdown).toContain('Steps: **open** the login page.')
		expect(result.markdown).toContain('### Rita Reporter, 2026-11-10T10:00:00.000Z\n\nAlso on _iOS_.')
		expect(fake.requests[0]).toMatchObject({ method: 'GET', path: `${jiraApi}/issue/PROJ-7`, authorization })
	})

	test("collect brings an issue's images next to its Markdown, links to them, and lists every attachment", async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					descriptionHtml: '<p>See <img src="/secure/attachment/10001/login%20page.png" alt="login page"></p>',
					comments: [
						{
							id: '1',
							author: 'Rita Reporter',
							created: '2026-11-10T10:00:00.000Z',
							html: '<p><img src="/secure/thumbnail/10001/login%20page.png"></p>',
						},
					],
					attachments: [
						{ id: '10001', filename: 'login page.png', mimeType: 'image/png', bytes: pngSignature },
						{ id: '10002', filename: 'trace.har', mimeType: 'application/json', bytes: new Uint8Array([0x7b, 0x7d]) },
					],
				}),
			],
		}

		// Act
		const { fake, started, result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		const image = path.join(started.workspace, 'jira', 'PROJ-7', '10001-login_page.png')
		expect(new Uint8Array(await readFile(image))).toEqual(pngSignature)
		expect(result.markdown).toContain('See ![login page](PROJ-7/10001-login_page.png)')
		expect(result.markdown).toContain('![](PROJ-7/10001-login_page.png)')
		expect(frontmatterOf(result.markdown)).toMatchObject({
			attachments: [
				{ filename: 'login page.png', mimeType: 'image/png', file: 'PROJ-7/10001-login_page.png' },
				{ filename: 'trace.har', mimeType: 'application/json', url: `${jiraUrl}/secure/attachment/10002/trace.har` },
			],
		})
		expect(result.story.attachments.map((attachment) => attachment.data)).toEqual([undefined, undefined])
		expect(fake.requests.filter(isAttachmentRequest)).toMatchObject([{ path: '/secure/attachment/10001/login%20page.png', authorization }])
	})

	test('collect leaves an image too large, or on another host, as a link, and never sends the token elsewhere', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					descriptionHtml: '<p><img src="/secure/attachment/10003/huge.png" alt="huge"></p>',
					attachments: [
						{ id: '10003', filename: 'huge.png', mimeType: 'image/png', bytes: new Uint8Array(maxImageBytes + 1) },
						{
							id: '10004',
							filename: 'elsewhere.png',
							mimeType: 'image/png',
							bytes: new Uint8Array(1),
							content: 'https://files.example.org/secure/attachment/10004/elsewhere.png',
						},
					],
				}),
			],
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.markdown).toContain(`![huge](${jiraUrl}/secure/attachment/10003/huge.png)`)
		expect(frontmatterOf(result.markdown)).toMatchObject({
			attachments: [
				{ url: `${jiraUrl}/secure/attachment/10003/huge.png` },
				{ url: 'https://files.example.org/secure/attachment/10004/elsewhere.png' },
			],
		})
		expect(fake.requests.filter(isAttachmentRequest)).toEqual([])
	})

	test('collect names a mentioned person by name, the email the site shows and their id', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					descriptionHtml: `<p>Ask ${mention('Rita Reporter')}.</p>`,
					comments: [
						{ id: '1', author: 'Rita Reporter', created: '2026-11-10T10:00:00.000Z', html: `<p>${mention('Rita Reporter')} knows.</p>` },
					],
				}),
			],
			users: { [mentionId]: { displayName: 'Rita Reporter', email: 'rita@example.com' } },
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		const rita = `\`@mention({ name: "Rita Reporter", email: "rita@example.com", id: "${mentionId}" })\``
		expect(result.markdown).toContain(`Ask ${rita}.`)
		expect(result.markdown).toContain(`${rita} knows.`)
		expect(fake.requests.filter((request) => request.path === `${jiraApi}/user`)).toHaveLength(1)
	})

	test('collect leaves out the email of a person the site keeps it private for', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [fakeIssue({ key: 'PROJ-7', descriptionHtml: `<p>Ask ${mention('Rita Reporter')}.</p>` })],
			users: { [mentionId]: { displayName: 'Rita Reporter' } },
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.markdown).toContain(`Ask \`@mention({ name: "Rita Reporter", id: "${mentionId}" })\`.`)
	})

	test("collect keeps the name and id a mention links to when the site doesn't know the person", async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [fakeIssue({ key: 'PROJ-7', descriptionHtml: `<p>Ask ${mention('Rita Reporter')}.</p>` })],
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.markdown).toContain(`Ask \`@mention({ name: "Rita Reporter", id: "${mentionId}" })\`.`)
	})

	test('collect points the images and mentions in a table where the rest of the text has them', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					descriptionHtml: `<table><tr><td><img src="/secure/attachment/10001/shot.png"></td><td>${mention('Rita Reporter')}</td></tr></table>`,
					attachments: [{ id: '10001', filename: 'shot.png', mimeType: 'image/png', bytes: pngSignature }],
				}),
			],
			users: { [mentionId]: { displayName: 'Rita Reporter' } },
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.markdown).toContain('<img src="PROJ-7/10001-shot.png">')
		expect(result.markdown).toContain(`<td>\`@mention({ name: "Rita Reporter", id: "${mentionId}" })\`</td>`)
	})

	test('transition moves an issue once and does nothing when it already has the status', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })] }

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, async () => [
			await companyJira.transition('PROJ-7', 'in progress'),
			await companyJira.transition({ key: 'PROJ-7' }, 'In Progress'),
		])

		// Assert
		expect(result).toEqual([{ moved: true }, { moved: false }])
		expect(fake.issues.get('PROJ-7')?.status).toBe('In Progress')
		expect(fake.requests.filter((request) => request.method === 'POST')).toHaveLength(1)
	})

	test('transition names the statuses it can move to when none is the one asked for', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })] }

		// Act
		const outcome = runOnFake(settings, arrangement, () => companyJira.transition('PROJ-7', 'In Review'))

		// Assert
		await expect(outcome).rejects.toThrow("PROJ-7 can't move from To Do to In Review. It can move to: In Progress, Done.")
	})

	test('comment with a key updates its earlier comment', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })] }

		// Act
		const { fake, started, result } = await runOnFake(settings, arrangement, async () => {
			const first = await companyJira.comment('PROJ-7', 'Merge request: **one**', { key: 'mr-api' })
			const again = await companyJira.comment('PROJ-7', 'Merge request: **two**', { key: 'mr-api' })
			return { first, again }
		})

		// Assert
		expect(result.again.id).toBe(result.first.id)
		expect(result.first.url).toBe(`${jiraUrl}/browse/PROJ-7?focusedCommentId=${result.first.id}`)
		expect(fake.issues.get('PROJ-7')?.comments).toHaveLength(1)
		expect(fake.issues.get('PROJ-7')?.properties[keyedCommentProperty('mr-api')]).toEqual({ key: 'mr-api', id: result.first.id })
		const posted = JSON.stringify(fake.issues.get('PROJ-7')?.comments[0]?.posted)
		expect(posted).toContain('two')
		expect(posted).toContain(started.runId)
	})

	test('comment with a key posts again when a person deleted the earlier one', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [fakeIssue({ key: 'PROJ-7', properties: { [keyedCommentProperty('mr-api')]: { key: 'mr-api', id: '999' } } })],
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () =>
			companyJira.comment('PROJ-7', 'Merge request: three', { key: 'mr-api' }),
		)

		// Assert
		expect(result.id).not.toBe('999')
		expect(fake.issues.get('PROJ-7')?.properties[keyedCommentProperty('mr-api')]).toEqual({ key: 'mr-api', id: result.id })
	})

	test('comments with different keys at once each keep their own id', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })], latency: duration.of('20ms') }

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () =>
			Promise.all([companyJira.comment('PROJ-7', 'API', { key: 'mr-api' }), companyJira.comment('PROJ-7', 'Web', { key: 'mr-web' })]),
		)

		// Assert
		const [api, web] = result
		expect(fake.issues.get('PROJ-7')?.properties[keyedCommentProperty('mr-api')]).toEqual({ key: 'mr-api', id: api.id })
		expect(fake.issues.get('PROJ-7')?.properties[keyedCommentProperty('mr-web')]).toEqual({ key: 'mr-web', id: web.id })
	})

	test('comments with one key at once post one comment', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })], latency: duration.of('20ms') }

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () =>
			Promise.all([companyJira.comment('PROJ-7', 'one', { key: 'status' }), companyJira.comment('PROJ-7', 'two', { key: 'status' })]),
		)

		// Assert
		expect(result[1].id).toBe(result[0].id)
		expect(fake.issues.get('PROJ-7')?.comments).toHaveLength(1)
	})

	test('a comment whose answer was lost is not posted again', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.issues.set('PROJ-7', fakeIssue({ key: 'PROJ-7' }))
		fake.losesAnswers.add(`POST ${jiraApi}/issue/PROJ-7/comment`)
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch, retry: quickRetry }), settings)

		// Act
		const started = await runOnGateway(gateway, () => companyJira.comment('PROJ-7', 'Picked up'))

		// Assert
		await expect(started.result).rejects.toThrow()
		expect(fake.issues.get('PROJ-7')?.comments).toHaveLength(1)
	})

	test('a transition whose answer was lost counts as made', async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [fakeIssue({ key: 'PROJ-7' })],
			losesAnswers: [`POST ${jiraApi}/issue/PROJ-7/transitions`],
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => companyJira.transition('PROJ-7', 'In Progress'))

		// Assert
		expect(result).toEqual({ moved: true })
		expect(fake.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/transitions'))).toHaveLength(1)
	})

	test('search finds issues by JQL and says whether there are more', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })] }

		// Act
		const { result } = await runOnFake(settings, arrangement, () => companyJira.search({ jql: 'project = PROJ', limit: 5 }))

		// Assert
		expect(result).toEqual({
			issues: [
				{
					key: 'PROJ-7',
					site: jiraUrl,
					summary: 'Login fails on Safari',
					status: 'To Do',
					type: 'Story',
					url: `${jiraUrl}/browse/PROJ-7`,
				},
			],
			more: false,
		})
	})

	test('confluence collect names a mentioned person by name, the email the site shows and their id', async () => {
		// Arrange
		const arrangement: Arrangement = {
			pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: `<p>Owner: ${mention('Rita Reporter')}</p>`, version: 4 }],
			users: { [mentionId]: { displayName: 'Rita Reporter', email: 'rita@example.com' } },
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, async () => {
			const page = await companyWiki.collect('12345')
			return { markdown: await readFile(page[toPrompt](), 'utf8') }
		})

		// Assert
		expect(result.markdown).toContain(`Owner: \`@mention({ name: "Rita Reporter", email: "rita@example.com", id: "${mentionId}" })\``)
	})

	test("confluence collect keeps the id a mention links to when the site doesn't know the person", async () => {
		// Arrange
		const arrangement: Arrangement = {
			pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: `<p>Owner: ${mention('Rita Reporter')}</p>`, version: 4 }],
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, async () => {
			const page = await companyWiki.collect('12345')
			return { markdown: await readFile(page[toPrompt](), 'utf8') }
		})

		// Assert
		expect(result.markdown).toContain(`Owner: \`@mention({ name: "Rita Reporter", id: "${mentionId}" })\``)
	})

	test('confluence collect reads a page by its URL and search strips the highlights', async () => {
		// Arrange
		const arrangement: Arrangement = {
			pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: '<h2>Commits</h2><p>Use conventional commits.</p>', version: 4 }],
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, async () => {
			const page = await companyWiki.collect(`${pageUrl}/Guidelines`)
			return { page, markdown: await readFile(page[toPrompt](), 'utf8'), found: await companyWiki.search({ text: 'conventional' }) }
		})

		// Assert
		expect(result.page.url).toBe(pageUrl)
		expect(frontmatterOf(result.markdown)).toMatchObject({
			id: '12345',
			title: 'Guidelines',
			url: pageUrl,
			space: 'TEAM',
			version: 4,
		})
		expect(result.markdown).toContain('## Commits\n\nUse conventional commits.')
		expect(result.found.pages).toEqual([
			{
				id: '12345',
				site: 'https://example.atlassian.net',
				title: 'Guidelines',
				space: 'TEAM',
				url: pageUrl,
				excerpt: 'conventional and more',
			},
		])
		expect(fake.requests[0]?.path).toBe(`${confluenceApi}/content/12345`)
	})
})

describe('attachments', () => {
	test('an issue brings images up to its limit in all, and links to the rest', async () => {
		// Arrange
		const imageBytes = maxImageBytes - 1
		const fit = Math.floor(maxImageBytesPerIssue / imageBytes)
		const attachments = Array.from({ length: fit + 1 }, (_, index) => ({
			id: String(10001 + index),
			filename: `shot-${index}.png`,
			mimeType: 'image/png',
			bytes: new Uint8Array(imageBytes),
		}))
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7', attachments })] }

		// Act
		const { result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.story.attachments.filter((attachment) => attachment.file !== undefined)).toHaveLength(fit)
		expect(result.story.attachments.at(-1)).toMatchObject({ url: `${jiraUrl}/secure/attachment/${10001 + fit}/shot-${fit}.png` })
	})

	test('a link around an image points at its copy, one on the site is made absolute, and one in the text stays', async () => {
		// Arrange
		const descriptionHtml =
			'<p><a href="/secure/attachment/10001/shot.png"><img src="/secure/thumbnail/10001/shot.png"></a> <a href="/browse/PROJ-8">PROJ-8</a> <a href="#steps">steps</a> <a href="/wiki/Foo)">foo</a></p>'
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					descriptionHtml,
					attachments: [
						{ id: '10001', filename: 'shot.png', mimeType: 'image/png', bytes: pngSignature, servedAs: 'application/octet-stream' },
					],
				}),
			],
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.markdown).toContain(
			`[![](PROJ-7/10001-shot.png)](PROJ-7/10001-shot.png) [PROJ-8](${jiraUrl}/browse/PROJ-8) [steps](#steps) [foo](${jiraUrl}/wiki/Foo\\))`,
		)
	})

	test("an attachment whose id isn't one stays a link and is never written", async () => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({ key: 'PROJ-7', attachments: [{ id: '../x', filename: 'shot.png', mimeType: 'image/png', bytes: pngSignature }] }),
			],
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.story.attachments).toEqual([
			{ id: '../x', filename: 'shot.png', mimeType: 'image/png', url: `${jiraUrl}/secure/x/shot.png` },
		])
		expect(fake.requests.filter(isAttachmentRequest)).toEqual([])
	})

	test.each([
		{ answer: 'a 404', attachment: { status: 404 } },
		{ answer: 'a 500', attachment: { status: 500 } },
		{ answer: 'a sign-in page', attachment: { servedAs: 'text/html' } },
		{ answer: 'a larger file than it said', attachment: { size: 1, bytes: new Uint8Array(maxImageBytes + 1) } },
		{ answer: 'a file without a size, too large', attachment: { size: undefined, bytes: new Uint8Array(maxImageBytes + 1) } },
	])('an image the site answers with $answer stays a link', async ({ attachment }) => {
		// Arrange
		const arrangement: Arrangement = {
			issues: [
				fakeIssue({
					key: 'PROJ-7',
					descriptionHtml: '<p><img src="/secure/attachment/10001/shot.png"></p>',
					attachments: [{ id: '10001', filename: 'shot.png', mimeType: 'image/png', bytes: pngSignature, ...attachment }],
				}),
			],
		}

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => collectMarkdown(companyJira, 'PROJ-7'))

		// Assert
		expect(result.markdown).toContain(`![](${jiraUrl}/secure/attachment/10001/shot.png)`)
		expect(result.story.attachments).toMatchObject([{ url: `${jiraUrl}/secure/attachment/10001/shot.png` }])
		expect(fake.requests.filter(isAttachmentRequest)).toHaveLength(1)
	})
})

describe('sites', () => {
	test("a site without the account's credentials says how to set them", async () => {
		// Act
		const outcome = runOnFake({}, {}, () => companyJira.collect('PROJ-7'))

		// Assert
		await expect(outcome).rejects.toThrow(
			'There is no Jira sign-in for https://example.atlassian.net. Set `mesh-flow credential set atlassian/cloud/email` and `mesh-flow credential set atlassian/cloud/token`.',
		)
	})

	test("a site the app doesn't connect to is refused before anything is sent", async () => {
		// Arrange
		const fake = fakeAtlassian()
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch }), settings)

		// Act
		const started = await runOnGateway(gateway, () => stubs.getIssue({ site: 'https://other.atlassian.net', key: 'PROJ-7' }))

		// Assert
		await expect(started.result).rejects.toThrow("The app doesn't declare https://other.atlassian.net for atlassian")
		expect(fake.requests).toEqual([])
	})

	test('an issue or a page of another site is refused by the connection', async () => {
		// Arrange
		const other = atlassian.cloud({
			jira: 'https://other.atlassian.net',
			confluence: 'https://other.atlassian.net',
		})
		const issue = { key: 'PROJ-7', site: companyJira.url }
		const page = 'https://example.atlassian.net/wiki/spaces/TEAM/pages/12345'

		// Act
		const transition = other.jira.transition(issue, 'Done')
		const collectPage = other.confluence.collect(page)

		// Assert
		await expect(transition).rejects.toThrow(
			'The issue PROJ-7 is on the Jira at https://example.atlassian.net, not on https://other.atlassian.net',
		)
		await expect(collectPage).rejects.toThrow(
			`The page ${page} is on the Confluence at https://example.atlassian.net, not on https://other.atlassian.net`,
		)
	})

	test('an issue or a page a search found is refused by the connection of another site', async () => {
		// Arrange
		const other = atlassian.cloud({
			jira: 'https://other.atlassian.net',
			confluence: 'https://other.atlassian.net',
		})
		const arrangement: Arrangement = {
			issues: [fakeIssue({ key: 'PROJ-7' })],
			pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: '<p>Hi</p>', version: 1 }],
		}

		// Act
		const { result } = await runOnFake(settings, arrangement, async () => {
			const { issues } = await companyJira.search({ jql: 'project = PROJ' })
			const { pages } = await companyWiki.search({ text: 'Guidelines' })
			return Promise.allSettled([other.jira.comment(issues[0] ?? 'PROJ-0', 'Picked up'), other.confluence.collect(pages[0] ?? '0')])
		})

		// Assert
		expect(result.map((outcome) => (outcome.status === 'rejected' ? String(outcome.reason) : 'fulfilled'))).toEqual([
			'Error: The issue PROJ-7 is on the Jira at https://example.atlassian.net, not on https://other.atlassian.net: use the connection it came from.',
			'Error: The page 12345 is on the Confluence at https://example.atlassian.net, not on https://other.atlassian.net: use the connection it came from.',
		])
	})

	test("an issue whose site is written another way is still the connection's", async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })] }

		// Act
		const { result } = await runOnFake(settings, arrangement, () =>
			companyJira.collect({ key: 'PROJ-7', site: 'https://Example.atlassian.net/' }),
		)

		// Assert
		expect(result.key).toBe('PROJ-7')
	})

	test('a Cloud site with a port is refused', () => {
		// Arrange
		const url = 'https://example.atlassian.net:8443'

		// Act
		const connect = () => atlassian.cloud({ jira: url })

		// Assert
		expect(connect).toThrow('https://example.atlassian.net:8443 is an Atlassian Cloud site with a port')
	})

	test.each([
		{ site: 'a Cloud site given with /wiki', url: 'https://example.atlassian.net/wiki', path: '/wiki/rest/api/content/12345' },
		{ site: 'a Cloud site given without it', url: 'https://example.atlassian.net/', path: '/wiki/rest/api/content/12345' },
	])('$site keeps /wiki once', async ({ url, path: expected }) => {
		// Arrange
		const { confluence: wiki } = atlassian.cloud({ confluence: url })
		const arrangement: Arrangement = { pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: '<p>Hi</p>', version: 1 }] }

		// Act
		const { fake } = await runOnFake(settings, arrangement, () => wiki.collect('12345'))

		// Assert
		expect(fake.requests[0]?.path).toBe(expected)
	})

	test('Jira and Confluence on Cloud sites of their own share the Atlassian account', async () => {
		// Arrange
		const organization = atlassian.cloud({
			jira: 'https://example.atlassian.net',
			confluence: 'https://example-wiki.atlassian.net',
		})
		const arrangement: Arrangement = {
			issues: [fakeIssue({ key: 'PROJ-7' })],
			pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: '<p>Hi</p>', version: 1 }],
		}
		const hosts: string[] = []
		const fake = fakeAtlassian()
		for (const issue of arrangement.issues ?? []) fake.issues.set(issue.key, issue)
		for (const page of arrangement.pages ?? []) fake.pages.set(page.id, page)
		const send: typeof fetch = async (input, init) => {
			hosts.push(new URL(input instanceof Request ? input.url : input).host)
			return fake.fetch(input, init)
		}
		const gateway = await testGateway(atlassianHostTools({ fetch: send }), settings)

		// Act
		const started = await runOnGateway(gateway, async () => {
			const story = await organization.jira.collect('PROJ-7')
			const page = await organization.confluence.collect('12345')
			return { story, page }
		})
		const { story, page } = await started.result

		// Assert
		expect(hosts).toEqual(['example.atlassian.net', 'example-wiki.atlassian.net'])
		expect(fake.requests.map(({ path: requested, authorization: sent }) => [requested, sent])).toEqual([
			['/rest/api/3/issue/PROJ-7', authorization],
			['/wiki/rest/api/content/12345', authorization],
		])
		expect(story.url).toBe('https://example.atlassian.net/browse/PROJ-7')
		expect(page.url).toBe('https://example-wiki.atlassian.net/wiki/spaces/TEAM/pages/12345')
	})

	test('a custom domain is refused for Cloud, as its REST API only answers on atlassian.net', () => {
		// Arrange
		const url = 'https://wiki.example.com'

		// Act
		const connect = () => atlassian.cloud({ confluence: url })

		// Assert
		expect(connect).toThrow("https://wiki.example.com isn't an Atlassian Cloud site. Use Confluence's <name>.atlassian.net address")
	})

	test('a Cloud site with a path of its own is refused', () => {
		// Arrange
		const url = 'https://example.atlassian.net/jira'

		// Act
		const connect = () => atlassian.cloud({ jira: url })

		// Assert
		expect(connect).toThrow('https://example.atlassian.net/jira is an Atlassian Cloud site with a path')
	})
})

describe('stopping', () => {
	test('stopping the run settles the question of who the credentials are when the site never answers it', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.signedOut = true
		fake.hanging.add('/rest/api/3/myself')
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch }), settings)
		const started = await runOnGateway(gateway, () => companyJira.collect('PROJ-7'))
		await expect.poll(() => fake.requests.length).toBe(2)

		// Act
		started.controller.abort(new Error('Stopped.'))

		// Assert
		await expect(started.outcome).resolves.toBeDefined()
		await expect(started.result).rejects.toThrow()
		await expect.poll(() => fake.requests[1]?.abortSignal?.aborted).toBe(true)
	})

	test('stopping the run settles a call to a site that never answers', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.hanging.add('/rest/api/3/issue/PROJ-7')
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch }), settings)
		const started = await runOnGateway(gateway, () => companyJira.collect('PROJ-7'))
		await expect.poll(() => fake.requests.length).toBe(1)

		// Act
		started.controller.abort(new Error('Stopped.'))

		// Assert
		await expect(started.outcome).resolves.toBeDefined()
		await expect(started.result).rejects.toThrow()
		await expect.poll(() => fake.requests[0]?.abortSignal?.aborted).toBe(true)
	})

	test('stopping the run settles a collect whose image never arrives', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.issues.set(
			'PROJ-7',
			fakeIssue({ key: 'PROJ-7', attachments: [{ id: '10001', filename: 'shot.png', mimeType: 'image/png', bytes: new Uint8Array(1) }] }),
		)
		fake.hanging.add('/secure/attachment/10001/shot.png')
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch }), settings)
		const started = await runOnGateway(gateway, () => companyJira.collect('PROJ-7'))
		await expect.poll(() => fake.requests.length).toBe(2)

		// Act
		started.controller.abort(new Error('Stopped.'))

		// Assert
		await expect(started.outcome).resolves.toBeDefined()
		await expect(started.result).rejects.toThrow()
		await expect.poll(() => fake.requests[1]?.abortSignal?.aborted).toBe(true)
	})

	test.each([
		{
			product: 'jira',
			path: '/rest/api/3/user',
			arrange: (fake: FakeAtlassian) =>
				fake.issues.set('PROJ-7', fakeIssue({ key: 'PROJ-7', descriptionHtml: `<p>${mention('Rita')}</p>` })),
			collect: async (): Promise<unknown> => companyJira.collect('PROJ-7'),
		},
		{
			product: 'confluence',
			path: '/wiki/rest/api/user',
			arrange: (fake: FakeAtlassian) =>
				fake.pages.set('12345', {
					id: '12345',
					title: 'Guidelines',
					space: 'TEAM',
					html: `<p>${mention('Rita')}</p>`,
					version: 1,
				}),
			collect: async (): Promise<unknown> => companyWiki.collect('12345'),
		},
	])('stopping the run settles a $product collect whose mention is never looked up', async ({ path: userPath, arrange, collect }) => {
		// Arrange
		const fake = fakeAtlassian()
		arrange(fake)
		fake.hanging.add(userPath)
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch }), settings)
		const started = await runOnGateway(gateway, collect)
		await expect.poll(() => fake.requests.length).toBe(2)

		// Act
		started.controller.abort(new Error('Stopped.'))

		// Assert
		await expect(started.outcome).resolves.toBeDefined()
		await expect(started.result).rejects.toThrow()
		await expect.poll(() => fake.requests[1]?.abortSignal?.aborted).toBe(true)
	})
})

describe('trouble', () => {
	test("a refused request fails with the site's answer and what to check, not the HTML page it came with", async () => {
		// Arrange
		const page = `<html><head><title>Log in</title></head><body>${'<div>Jira</div>'.repeat(500)}</body></html>`
		const send: typeof fetch = () =>
			Promise.resolve(new Response(page, { status: 401, statusText: 'Unauthorized', headers: { 'content-type': 'text/html' } }))
		const gateway = await testGateway(atlassianHostTools({ fetch: send, retry: quickRetry }), settings)

		// Act
		const started = await runOnGateway(gateway, () => companyWiki.search({ text: 'guidelines' }))

		// Assert
		await expect(started.result).rejects.toThrow(
			/^Confluence at https:\/\/example\.atlassian\.net\/wiki doesn't take the Atlassian account, so it answered 401 as to someone signed out\. [^<]*$/,
		)
	})

	test('an issue Jira hides from someone signed out fails with what to check about the Atlassian account', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })], signedOut: true }

		// Act
		const run = runOnFake(settings, arrangement, () => companyJira.collect('PROJ-7'))

		// Assert
		await expect(run).rejects.toThrow(
			"Jira at https://example.atlassian.net doesn't take the Atlassian account, so it answered 404 as to someone signed out. " +
				'Check that `atlassian/cloud/email` is the email the account signs in with, and that `atlassian/cloud/token` is an API token of that account, made without scopes, ' +
				"that hasn't expired or been revoked. Test them with `curl -u EMAIL:TOKEN https://example.atlassian.net/rest/api/3/myself`, " +
				'and set them with `mesh-flow credential set atlassian/cloud/email` and `mesh-flow credential set atlassian/cloud/token`.',
		)
	})

	test('a page Confluence hides from someone signed out fails with what to check about the Atlassian account', async () => {
		// Arrange
		const arrangement: Arrangement = {
			pages: [{ id: '12345', title: 'Guidelines', space: 'TEAM', html: '<p>Hi</p>', version: 1 }],
			signedOut: true,
		}

		// Act
		const run = runOnFake(settings, arrangement, () => companyWiki.collect('12345'))

		// Assert
		await expect(run).rejects.toThrow(
			"Confluence at https://example.atlassian.net/wiki doesn't take the Atlassian account, so it answered 404 as to someone signed out.",
		)
	})

	test("an issue that isn't there for the signed-in account fails with what Jira said", async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })] }

		// Act
		const run = runOnFake(settings, arrangement, () => companyJira.collect('PROJ-8'))

		// Assert
		await expect(run).rejects.toThrow('Jira at https://example.atlassian.net answered 404: Not found')
	})

	test('a request the site turned down says what the site said about it', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })], failNext: [400] }

		// Act
		const run = runOnFake(settings, arrangement, () => companyJira.collect('PROJ-7'))

		// Assert
		await expect(run).rejects.toThrow('Jira at https://example.atlassian.net answered 400: Trouble')
	})

	test('a 503 is sent again by the client before the call fails', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })], failNext: [503] }

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => companyJira.collect('PROJ-7'))

		// Assert
		expect(result.key).toBe('PROJ-7')
		expect(fake.requests).toHaveLength(2)
	})

	test('a new comment the site answered 503 to is not sent again', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.issues.set('PROJ-7', fakeIssue({ key: 'PROJ-7' }))
		const { send, failed } = failing(fake, 503, (method, pathname) => method === 'POST' && pathname.endsWith('/comment'))
		const gateway = await testGateway(atlassianHostTools({ fetch: send, retry: quickRetry }), settings)

		// Act
		const started = await runOnGateway(gateway, () => companyJira.comment('PROJ-7', 'Picked up'))

		// Assert
		await expect(started.result).rejects.toThrow()
		expect(failed).toHaveLength(1)
	})

	test('a look-up of who a mention names is tried once, and the mention keeps what its link holds', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.issues.set('PROJ-7', fakeIssue({ key: 'PROJ-7', descriptionHtml: `<p>Ask ${mention('Rita Reporter')}.</p>` }))
		fake.users.set(mentionId, { displayName: 'Rita Reporter', email: 'rita@example.com' })
		const { send, failed } = failing(fake, 503, (_method, pathname) => pathname.endsWith('/user'))
		const gateway = await testGateway(atlassianHostTools({ fetch: send, retry: quickRetry }), settings)

		// Act
		const started = await runOnGateway(gateway, () => collectMarkdown(companyJira, 'PROJ-7'))
		const { markdown } = await started.result

		// Assert
		expect(markdown).toContain('Ask `@mention({ name: "Rita Reporter", id: "5b10" })`.')
		expect(failed).toHaveLength(1)
	})

	test('a read the site never answers fails as one that may pass', async () => {
		// Arrange
		const fake = fakeAtlassian()
		fake.hanging.add('/rest/api/3/issue/PROJ-7')
		const retry = { ...quickRetry, attemptTimeout: duration.of('1ms') }
		const gateway = await testGateway(atlassianHostTools({ fetch: fake.fetch, retry }), settings)

		// Act
		const started = await runOnGateway(gateway, () => companyJira.collect('PROJ-7'))

		// Assert
		await expect(started.result).rejects.toMatchObject({ transient: true })
		expect(fake.requests).toHaveLength(retry.waits.length + 1)
	})

	test('a rate limit is sent again before the call fails', async () => {
		// Arrange
		const arrangement: Arrangement = { issues: [fakeIssue({ key: 'PROJ-7' })], failNext: [429] }

		// Act
		const { fake, result } = await runOnFake(settings, arrangement, () => companyJira.collect('PROJ-7'))

		// Assert
		expect(result.key).toBe('PROJ-7')
		expect(fake.requests).toHaveLength(2)
	})
})
