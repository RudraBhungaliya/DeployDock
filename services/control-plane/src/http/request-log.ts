import { randomUUID } from 'crypto'
import { NextFunction, Request, Response } from 'express'

// One JSON line per request. Query strings are left out because sign-in
// callbacks carry one-time codes there.
export function requestLog(req: Request, res: Response, next: NextFunction) {
    const started = process.hrtime.bigint()
    const path = req.originalUrl.split('?')[0]
    const id = randomUUID()
    res.setHeader('X-Request-Id', id)
    res.on('finish', () => {
        if (['/health', '/ready'].includes(path) && res.statusCode < 400) return
        console.log(JSON.stringify({ time: new Date().toISOString(), level: res.statusCode >= 500 ? 'error' : 'info', requestId: id, method: req.method,
            path, status: res.statusCode, ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6) }))
    })
    next()
}
