import path from 'node:path'
import { z } from 'zod'

/** A checkout's directory, as checkouts render in prompts: an absolute path. */
export const Directory = z
	.string()
	.refine((directory) => path.isAbsolute(directory), 'Use the absolute path of the checkout.')
	.describe('The absolute path of the checkout')
