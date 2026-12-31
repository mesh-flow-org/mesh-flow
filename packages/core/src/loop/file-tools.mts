import { defineExtension } from '@earendil-works/pi-durable'
import { createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools'

/**
 * The tools every agent gets: Pi's `read`, `write` and `edit`, in the workspace. No shell: a loop
 * that needs one names `shell` in its template, and a loop finds files with `searchFolder` instead
 * ([design: Agent tools](https://github.com/mesh-flow-org/mesh-flow/blob/main/docs/design.md#agent-tools)).
 */
export const FileTools = defineExtension({
	name: 'mesh-flow.files',
	tools: [createReadTool(), createWriteTool(), createEditTool()],
})
