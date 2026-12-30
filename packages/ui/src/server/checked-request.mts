import { validator } from 'hono/validator'
import { z } from 'zod'

/** The 400 answer to a request that doesn't fit `schema`: a bad request is an answer, not a throw. */
function badRequest(error: z.ZodError) {
	return { error: `Bad request: ${z.prettifyError(error)}` }
}

/** Checks the part `target` of a request against `schema`, for `context.req.valid(target)`; answers 400 when it doesn't fit. */
function checked<Schema extends z.ZodType>(target: 'json' | 'param' | 'query', schema: Schema) {
	return validator(target, (value, context) => {
		const result = schema.safeParse(value)
		return result.success ? result.data : context.json(badRequest(result.error), 400)
	})
}

/** Checks a request's JSON body against `schema`, for `context.req.valid('json')`; answers 400 when it doesn't fit. */
export function jsonBody<Schema extends z.ZodType>(schema: Schema) {
	return checked('json', schema)
}

/** Checks a request's path parameters against `schema`, for `context.req.valid('param')`; answers 400 when they don't fit. */
export function pathParameters<Schema extends z.ZodType>(schema: Schema) {
	return checked('param', schema)
}

/** Checks a request's query parameters against `schema`, for `context.req.valid('query')`; answers 400 when they don't fit. */
export function queryParameters<Schema extends z.ZodType>(schema: Schema) {
	return checked('query', schema)
}
