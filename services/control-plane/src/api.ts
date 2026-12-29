import { loadEnvironment } from './config/environment'
loadEnvironment()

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

const PORT = process.env.PORT || 9000

if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET is required. Set it in the root .env file.')
    process.exit(1)
}

connectDB()
    .then(async () => {
        await Promise.all([Deployment.init(), GitHubConnection.init(), GitHubDelivery.init(), GitHubInstallation.init(), User.init()])
        startReconciler()
        const stopPublisher = startBuildPublisher()
        const stopEvents = startGitHubEvents()
        const stopReports = startGitHubDeploymentReporter()
        const server = createApp().listen(PORT, () => console.log(`API Server running on port ${PORT}`))
        process.once('SIGTERM', () => {
            stopEvents()
            setTimeout(() => process.exit(1), 25000).unref()
            void Promise.all([stopPublisher(), stopReports(), new Promise<void>(resolve => server.close(() => resolve()))])
                .then(() => mongoose.disconnect()).then(() => process.exit(0))
        })
    })
    .catch(() => { console.error('API initialization failed'); process.exit(1) })

