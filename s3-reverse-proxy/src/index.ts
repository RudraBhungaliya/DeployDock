import mongoose from 'mongoose'
import { BASE_DOMAIN, MONGODB_URI, PORT } from './config'
import { createApp } from './app'
import { readAsset } from './asset-store'
import { resolveDeployment } from './deployment-resolver'
import { cachedResolver } from './route-cache'
import { forwardWeb } from './web-function'

const app = createApp({ baseDomain: BASE_DOMAIN, resolve: cachedResolver(resolveDeployment), asset: readAsset, forward: forwardWeb,
    ready: () => mongoose.connection.readyState === 1 })

// Fail a lookup quickly during a database outage so the cached route is used.
mongoose.set('bufferCommands', false)
mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
    .then(() => {
        const server = app.listen(PORT, () => console.log('DeployDock deployment proxy listening'))
        let stopping = false
        const shutdown = () => {
            if (stopping) return
            stopping = true
            // Let visitors' current responses finish before leaving.
            setTimeout(() => process.exit(0), 8000).unref()
            server.close(() => { void mongoose.disconnect().finally(() => process.exit(0)) })
            server.closeIdleConnections()
        }
        process.once('SIGTERM', shutdown)
        process.once('SIGINT', shutdown)
    })
    .catch(() => { console.error('Proxy cannot connect to MongoDB'); process.exit(1) })
