import { ECSClient, DescribeTasksCommand } from '@aws-sdk/client-ecs'
import { S3Client } from '@aws-sdk/client-s3'
import { Deployment } from './deployment.model'
import { Project } from '../projects/project.model'
import { publishResult } from './deployment-result'

const region = process.env.AWS_REGION || 'ap-south-1'
const endpoint = process.env.AWS_ENDPOINT || undefined
const ecs = new ECSClient({ region })
const s3 = new S3Client({ region, endpoint, forcePathStyle: !!endpoint, ...(endpoint ? { credentials: { accessKeyId: 'mock', secretAccessKey: 'mock' } } : {}) })
let running = false
// A task can be briefly missing from DescribeTasks right after RunTask.
const missingTaskGraceMs = 5 * 60000
const missingSince = new Map<string, number>()

async function reconcileDeployment(deployment: any) {
    const project = await Project.findById(deployment.projectId)
    if (!project) return
    try { await publishResult(s3, project, deployment); return } catch { /* result is not ready */ }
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
        try { await publishResult(s3, project, deployment) }
        catch { await Deployment.updateOne({ _id: deployment._id, status: { $in: ['PENDING', 'BUILDING'] } }, { $set: { status: 'FAILED', failureReason: stopReason } }) }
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
    const timer = setInterval(() => { reconcileOnce().catch(() => console.error('Deployment reconciliation failed')) }, 30000)
    timer.unref()
}
