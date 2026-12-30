import axios from 'axios'
import { Deployment } from '../deployments/deployment.model'
import { Project } from '../projects/project.model'
import { triggerBuildTask, BuildCapacityError, BuildConfigurationError } from './build-task'

// Retrying cannot fix these. The topic has one partition, so an endlessly
// retried deployment would hold up every other project's builds.
const permanentSourceErrors: Record<number, string> = {
    403: 'Reconnect this repository to the DeployDock GitHub App before deploying.',
    404: 'The repository is no longer available on GitHub. Check that it exists and is still connected.'
}

// A temporary error is retried about every five seconds. After this many the
// cause is not temporary, and the build must stop holding up the queue.
const maxTemporaryFailures = 120

export async function dispatchBuild(id: string, heartbeat: () => Promise<void>): Promise<'done' | 'retry'> {
    const existing = await Deployment.findById(id)
    if (!existing || existing.status !== 'PENDING' || existing.taskArn) return 'done'
    const deployment = await Deployment.findOneAndUpdate({ _id: id, status: 'PENDING',
        $or: [{ dispatchLeaseUntil: { $exists: false } }, { dispatchLeaseUntil: { $lt: new Date() } }] },
        { $set: { dispatchLeaseUntil: new Date(Date.now() + 120000) }, $inc: { dispatchAttempts: 1 } },
        { returnDocument: 'after' }).select('+dispatchRequest')
    if (!deployment) return 'retry'
    try {
        if (deployment.dispatchRequest && deployment.createdAt.getTime() < Date.now() - 3600000) {
            throw new BuildConfigurationError('Build launch could not be confirmed within one hour. Check the deployment logs before retrying.')
        }
        const project = await Project.findById(deployment.projectId)
        if (!project || project.deletingAt) throw new BuildConfigurationError('Project no longer exists')
        let authorization = ''
        if (!deployment.dispatchRequest) {
            const response = await axios.post(`${(process.env.INTERNAL_API_URL || 'http://api-server:9000').replace(/\/$/, '')}/internal/builds/${id}/source`, {},
                { headers: { Authorization: `Bearer ${process.env.WORKER_API_TOKEN || ''}` }, timeout: 20000 })
            authorization = response.data.authorization
            if (!/^[a-f0-9]{64}$/.test(authorization)) throw new Error('Invalid source authorization')
        }
        await triggerBuildTask(project, deployment, authorization, heartbeat)
        return 'done'
    } catch (error: any) {
        const sourceError = permanentSourceErrors[error.response?.status]
        if (error instanceof BuildConfigurationError || sourceError) {
            await Deployment.updateOne({ _id: id, status: 'PENDING' }, { $set: { status: 'FAILED', finishedAt: new Date(),
                // An unconfirmed launch may still have started a task.
                ...(deployment.dispatchRequest ? { stopPending: true } : {}),
                failureReason: error instanceof BuildConfigurationError ? error.message : sourceError } })
            return 'done'
        }
        if (!(error instanceof BuildCapacityError)) {
            if ((deployment.dispatchFailures || 0) + 1 >= maxTemporaryFailures) {
                await Deployment.updateOne({ _id: id, status: 'PENDING' }, { $set: { status: 'FAILED', finishedAt: new Date(),
                    ...(deployment.dispatchRequest ? { stopPending: true } : {}),
                    failureReason: 'The build could not be started after repeated attempts. Try again later.' } })
                return 'done'
            }
            await Deployment.updateOne({ _id: id }, { $inc: { dispatchFailures: 1 } })
            console.error('Build dispatch temporarily unavailable; retaining queued deployment', id)
        }
        return 'retry'
    } finally {
        await Deployment.updateOne({ _id: id }, { $unset: { dispatchLeaseUntil: 1 } })
    }
}
