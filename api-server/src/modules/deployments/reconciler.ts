import { ECSClient, DescribeTasksCommand } from '@aws-sdk/client-ecs'
import { s3Client } from '../../storage/artifact-store'
import { Deployment } from './deployment.model'
import { Project } from '../projects/project.model'
import { publishResult } from './deployment-result'
import { stopPendingBuilds } from './cancellation'
import { pruneOldDeployments, removeDeletedProjects } from './cleanup'

const region = process.env.AWS_REGION || 'ap-south-1'
const ecs = new ECSClient({ region, endpoint: process.env.AWS_ECS_ENDPOINT || undefined })
let running = false
// A task can be briefly missing from DescribeTasks right after RunTask.
const missingTaskGraceMs = 5 * 60000
// The worker's own stage limits end a build within an hour. A task running far
// beyond that is stuck and would hold a build slot forever.
const stuckBuildMs = 2 * 3600000
const missingSince = new Map<string, number>()

async function reconcileDeployment(deployment: any) {
    const project = await Project.findById(deployment.projectId)
    if (!project || project.deletingAt) return
    try { await publishResult(s3Client, project, deployment); return } catch { /* result is not ready */ }
    if (deployment.startedAt && Date.now() - deployment.startedAt.getTime() > stuckBuildMs) {
        await Deployment.updateOne({ _id: deployment._id, status: { $in: ['PENDING', 'BUILDING'] } }, { $set: { status: 'FAILED', stopPending: true,
            finishedAt: new Date(), failureReason: 'The build did not finish within two hours and was stopped.' } })
        return
    }
    let stopped = false
    let stopReason = 'Build stopped without a verified deployment result. Check build logs.'
    if (deployment.taskArn?.startsWith('local:')) {
        stopped = true
        stopReason = 'The local build runner was retired. Start a new deployment to use Fargate.'
    } else if (deployment.taskArn) {
        const response = await ecs.send(new DescribeTasksCommand({ cluster: process.env.AWS_ECS_CLUSTER, tasks: [deployment.taskArn] }), { abortSignal: AbortSignal.timeout(15000) })
        const id = deployment._id.toString()
        if (!response.failures?.length) missingSince.delete(id)
        else if (!missingSince.has(id)) missingSince.set(id, Date.now())
        const missing = Date.now() - (missingSince.get(id) ?? Date.now()) >= missingTaskGraceMs
        stopped = response.tasks?.[0]?.lastStatus === 'STOPPED' || missing
        const reason = response.tasks?.[0]?.stoppedReason || response.failures?.[0]?.reason
        if (reason) stopReason = `Build task stopped: ${reason}`.slice(0, 512)
    }
    if (stopped) {
        missingSince.delete(deployment._id.toString())
        // Exit code zero alone cannot prove a runtime was deployed.
        try { await publishResult(s3Client, project, deployment) }
        catch { await Deployment.updateOne({ _id: deployment._id, status: { $in: ['PENDING', 'BUILDING'] } }, { $set: { status: 'FAILED', finishedAt: new Date(), failureReason: stopReason } }) }
    }
}

export async function reconcileOnce() {
    if (running) return
    running = true
    try {
        const deployments = await Deployment.find({ status: { $in: ['PENDING', 'BUILDING'] },
            $or: [{ taskArn: { $exists: true } }, { dispatchRequest: { $exists: true } }] })
        for (const deployment of deployments) {
            // One failed AWS or database call must not skip the remaining builds.
            try { await reconcileDeployment(deployment) }
            catch { console.error('Deployment reconciliation failed; it will be retried', deployment._id.toString()) }
        }
    } finally { running = false }
}

export function startReconciler() {
    const repeat = (task: () => Promise<void>, delay: number, failure: string) => {
        let busy = false
        const timer = setInterval(() => {
            if (busy) return
            busy = true
            task().catch(() => console.error(failure)).finally(() => { busy = false })
        }, delay)
        timer.unref()
        return timer
    }
    const timers = [
        repeat(reconcileOnce, 30000, 'Deployment reconciliation failed'),
        repeat(stopPendingBuilds, 15000, 'Stopping cancelled builds failed'),
        repeat(removeDeletedProjects, 15000, 'Project cleanup failed'),
        repeat(pruneOldDeployments, 3600000, 'Deployment retention failed'),
    ]
    return () => timers.forEach(clearInterval)
}
