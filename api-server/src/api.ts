import { loadEnvironment } from './config/environment'
loadEnvironment()

import { encryptionKey } from './config/secrets'
import { sealStoredSecrets } from './database/seal-stored-secrets'
import { Project } from './modules/projects/project.model'
import { connectDB } from './database/connection'
import { startReconciler } from './modules/deployments/reconciler'
import { startBuildPublisher } from './modules/builds/build-queue'
import { startGitHubEvents } from './modules/github/github-events'
import { startGitHubDeploymentReporter } from './modules/github/github-deployments'
import { createApp } from './app'
import mongoose from 'mongoose'
import { Deployment } from './modules/deployments/deployment.model'
import { GitHubConnection, GitHubDelivery, GitHubInstallation } from './modules/github/github-connection.model'
import { User } from './modules/auth/user.model'
import { Domain } from './modules/domains/domain.model'

const PORT = process.env.PORT || 9000

if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET is required. Set it in the root .env file.')
    process.exit(1)
}

try { encryptionKey() } catch (error: any) { console.error(error.message); process.exit(1) }

connectDB()
    .then(async () => {
        await Promise.all([Deployment.init(), Project.init(), Domain.init(), GitHubConnection.init(), GitHubDelivery.init(), GitHubInstallation.init(), User.init()])
        await sealStoredSecrets()
        const stopReconciler = startReconciler()
        const stopPublisher = startBuildPublisher()
        const stopEvents = startGitHubEvents()
        const stopReports = startGitHubDeploymentReporter()
        const server = createApp().listen(PORT, () => console.log(`API Server running on port ${PORT}`))
        let stopping = false
        const shutdown = () => {
            if (stopping) return
            stopping = true
            stopEvents()
            stopReconciler()
            setTimeout(() => process.exit(1), 25000).unref()
            void Promise.all([stopPublisher(), stopReports(), new Promise<void>(resolve => server.close(() => resolve()))])
                .then(() => mongoose.disconnect()).then(() => process.exit(0))
        }
        process.once('SIGTERM', shutdown)
        process.once('SIGINT', shutdown)
    })
    .catch(() => { console.error('API initialization failed'); process.exit(1) })

