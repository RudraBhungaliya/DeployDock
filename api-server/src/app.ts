import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import mongoose from 'mongoose'
import { createLimits } from './http/limits'
import { requestLog } from './http/request-log'
import authRoutes from './modules/auth/auth.routes'
import projectRoutes from './modules/projects/projects.routes'
import githubRoutes from './modules/github/github.routes'
import githubWebhookRoutes from './modules/github/github-webhook.routes'
import buildWorkerRoutes from './modules/builds/build-worker.routes'
import buildSourceRoutes from './modules/builds/build-source.routes'
import { domainCheckRoutes } from './modules/domains/domains.routes'

// Builds the HTTP application. Startup, background loops and shutdown are in api.ts.
export function createApp() {
    const app = express()
    const limits = createLimits()
    app.disable('x-powered-by')
    // Caddy is the only proxy in front of the API and sets the client address.
    app.set('trust proxy', 1)
    app.use(requestLog)
    app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))

    const allowedOrigins = [
        'https://deploydock.dev',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'http://localhost:3201',
        'http://127.0.0.1:3201',
    ];

    const FRONTEND_URL = process.env.FRONTEND_URL || 'https://deploydock.dev'
    app.use(cors({
        origin: [FRONTEND_URL, ...allowedOrigins],
        credentials: true,
    }))

    // Signature verification must see the exact bytes, before JSON parsing.
    app.use('/webhooks', githubWebhookRoutes)
    app.use(express.json())

    app.use('/auth', limits.signIn, authRoutes)
    app.use('/projects', projectRoutes)
    app.use('/github', githubRoutes)
    app.use('/internal/builds', buildWorkerRoutes)
    app.use('/internal/domains', domainCheckRoutes)
    app.use('/build-source', buildSourceRoutes)

    app.get('/health', (req, res) => {
        res.json({ status: 'ok' })
    })

    // Liveness never depends on other services. Readiness does, so Compose and
    // monitoring can tell a stopped process from an unreachable database.
    app.get('/ready', async (_req, res) => {
        try {
            if (mongoose.connection.readyState !== 1) throw new Error('Not connected')
            await mongoose.connection.db!.admin().ping({ timeoutMS: 2000 })
            res.json({ status: 'ready' })
        } catch { res.status(503).json({ status: 'unavailable' }) }
    })

    app.use((_req, res) => { res.status(404).json({ error: 'Not found' }) })

    // Malformed or oversized bodies are client errors; never return stack traces.
    app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
        if (res.headersSent) return next(err)
        const status = err.status >= 400 && err.status < 500 ? err.status : 500
        if (status === 500) console.error('Unhandled request error:', err.name || 'Error')
        res.status(status).json({ error: status === 500 ? 'Internal server error' : 'Invalid request' })
    })

    return app
}
