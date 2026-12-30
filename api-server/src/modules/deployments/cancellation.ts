import { ECSClient, ListTasksCommand, StopTaskCommand } from '@aws-sdk/client-ecs'
import { Project } from '../projects/project.model'
import { Deployment, IDeployment } from './deployment.model'

export const ACTIVE_STATUSES: IDeployment['status'][] = ['PENDING', 'BUILDING']
// ECS task listings lag behind RunTask, so an empty listing is not trusted
// until this long after a launch whose response was never confirmed.
const launchSettleMs = 5 * 60000

const ecs = new ECSClient({ region: process.env.AWS_REGION || 'ap-south-1', maxAttempts: 3,
    endpoint: process.env.AWS_ECS_ENDPOINT || undefined })

// Stops the Fargate task behind a deployment marked stopPending. The mark is
// cleared only when nothing can still be running, so a failed call is retried.
export async function stopBuild(deployment: any) {
    const cluster = process.env.AWS_ECS_CLUSTER
    let tasks: string[] = []
    if (deployment.taskArn) tasks = deployment.taskArn.startsWith('local:') ? [] : [deployment.taskArn]
    else if (deployment.dispatchRequest) {
        const listed = await ecs.send(new ListTasksCommand({ cluster, startedBy: `dd-${deployment._id}` }), { abortSignal: AbortSignal.timeout(15000) })
        tasks = listed.taskArns || []
        if (!tasks.length && Date.now() - new Date(deployment.finishedAt || 0).getTime() < launchSettleMs) return
    }
    for (const task of tasks) {
        try {
            await ecs.send(new StopTaskCommand({ cluster, task, reason: 'Stopped by DeployDock' }), { abortSignal: AbortSignal.timeout(15000) })
        } catch (error: any) {
            // ECS forgets tasks about an hour after they stop.
            if (error.name !== 'InvalidParameterException' || !/not found/i.test(error.message || '')) throw error
        }
    }
    // The dispatcher may have recorded a task after this one was read. Only
    // clear the mark for the launch that was actually checked.
    await Deployment.updateOne({ _id: deployment._id, taskArn: deployment.taskArn || null },
        { $unset: { stopPending: 1, dispatchRequest: 1 } })
}

export async function stopPendingBuilds() {
    const deployments: IDeployment[] = await Deployment.find({ stopPending: true }).select('+dispatchRequest').limit(50)
    for (const deployment of deployments) {
        try { await stopBuild(deployment) }
        catch (error: any) { console.error('Could not stop a build task; it will be retried', deployment._id.toString(), error.name || 'Error') }
    }
}

export async function cancelDeployment(project: any, id: string) {
    const deployment = await Deployment.findOneAndUpdate(
        { _id: id, projectId: project._id, status: { $in: ACTIVE_STATUSES } },
        { $set: { status: 'CANCELLED', stopPending: true, finishedAt: new Date(), failureReason: 'Cancelled before it went live.' } },
        { returnDocument: 'after' }).select('+dispatchRequest')
    if (!deployment) return null
    // An older build that is still running becomes the newest request again;
    // otherwise its result would never be promoted.
    const running = await Deployment.findOne({ projectId: project._id, status: { $in: ACTIVE_STATUSES }, trigger: { $ne: 'preview' } }).sort({ _id: -1 })
    if (running) await Project.updateOne({ _id: project._id, latestDeployment: deployment._id }, { $set: { latestDeployment: running._id } })
    try { await stopBuild(deployment) }
    catch (error: any) { console.error('Could not stop a cancelled build yet; it will be retried', id, error.name || 'Error') }
    return deployment
}

// Only the newest commit of a preview branch is worth a build slot.
export async function cancelPreviewBuilds(project: any, branch: string, except?: IDeployment['_id']) {
    const active: IDeployment[] = await Deployment.find({ projectId: project._id, trigger: 'preview', branch, status: { $in: ACTIVE_STATUSES },
        ...(except ? { _id: { $lt: except } } : {}) }).select('_id')
    for (const { _id } of active) await cancelDeployment(project, _id.toString())
}
