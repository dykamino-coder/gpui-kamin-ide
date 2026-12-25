import type { Context } from 'hono'

export const bearerOf = (c: Context) => /^Bearer (.*)$/.exec(c.req.header('Authorization') ?? '')?.[1] ?? ''
