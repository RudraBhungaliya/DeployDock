import express from 'express'
import cors from 'cors'
import authRoutes from './modules/auth/auth.routes'
import projectRoutes from './modules/projects/projects.routes'
import githubRoutes from './modules/github/github.routes'
import githubWebhookRoutes from './modules/github/github-webhook.routes'
import buildWorkerRoutes from './modules/builds/build-worker.routes'
import buildSourceRoutes from './modules/builds/build-source.routes'

// Builds the HTTP application. Startup, background loops and shutdown are in api.ts.
export function createApp() {
    const app = express()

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

    app.use('/auth', authRoutes)
    app.use('/projects', projectRoutes)
    app.use('/github', githubRoutes)
    app.use('/internal/builds', buildWorkerRoutes)
    app.use('/build-source', buildSourceRoutes)

    app.get('/health', (req, res) => {
        res.json({ status: 'ok' })
    })

    // Malformed or oversized bodies are client errors; never return stack traces.
    app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
        if (res.headersSent) return next(err)
        const status = err.status >= 400 && err.status < 500 ? err.status : 500
        if (status === 500) console.error('Unhandled request error:', err.name || 'Error')
        res.status(status).json({ error: status === 500 ? 'Internal server error' : 'Invalid request' })
    })

    return app
}
