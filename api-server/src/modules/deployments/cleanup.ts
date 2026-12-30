import { DeleteWebFunctionCommand, LambdaWebClient } from '@aws-sdk/client-lambda-web'
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { s3Client } from '../../storage/artifact-store'
import { Domain } from '../domains/domain.model'
import { Project } from '../projects/project.model'
import { ACTIVE_STATUSES, cancelDeployment } from './cancellation'
import { Deployment, IDeployment } from './deployment.model'
import { webFunctionName } from './deployment-result'

const lambdaClients = new Map<string, LambdaWebClient>()
function lambda(region: string) {
    if (!lambdaClients.has(region)) lambdaClients.set(region, new LambdaWebClient({ region, maxAttempts: 3 }))
    return lambdaClients.get(region)!
}

async function removePrefix(prefix: string) {
    // Every caller builds "<root>/<slug>/[<id>/]". A missing slug would widen
    // the prefix to other projects, so refuse anything else.
    if (!/^__(?:outputs|logs|deployments|artifacts)\/[a-z0-9][a-z0-9-]*\/(?:[a-f0-9]{24}\/)?$/.test(prefix)) throw new Error('Refusing to delete an unexpected prefix')
    while (true) {
        const listed = await s3Client.send(new ListObjectsV2Command({ Bucket: process.env.AWS_BUCKET_NAME, Prefix: prefix }), { abortSignal: AbortSignal.timeout(30000) })
        const keys = (listed.Contents || []).flatMap(item => item.Key ? [{ Key: item.Key }] : [])
        if (!keys.length) return
        const removed = await s3Client.send(new DeleteObjectsCommand({ Bucket: process.env.AWS_BUCKET_NAME, Delete: { Objects: keys, Quiet: true } }), { abortSignal: AbortSignal.timeout(30000) })
        if (removed.Errors?.length) throw new Error('Some stored files could not be deleted')
    }
}

async function removeRuntime(slug: string, deployment: any) {
    const region = deployment.runtime?.region || process.env.AWS_REGION || 'ap-south-1'
    const known = deployment.runtime?.functionName
    if (deployment.runtime && !known) return // Static sites have no function.
    if (!known && !deployment.taskArn) return // Never started building.
    try {
        await lambda(region).send(new DeleteWebFunctionCommand({ functionName: known || webFunctionName(slug, deployment._id.toString()) }), { abortSignal: AbortSignal.timeout(30000) })
    } catch (error: any) {
        // Builds remove their own function when they fail. This only covers a
        // task killed before it could, so a missing permission is not fatal.
        if (known && error.name !== 'ResourceNotFoundException') throw error
    }
}

export async function requestProjectDeletion(project: any) {
    const active: IDeployment[] = await Deployment.find({ projectId: project._id, status: { $in: ACTIVE_STATUSES } }).select('_id')
    // Give stopped tasks time to exit; one could still be uploading files.
    const cleanupAt = new Date(Date.now() + (active.length ? 120000 : 0))
    // Clearing the pointer takes the site offline immediately. The record keeps
    // the name reserved until its files are gone.
    await Project.updateOne({ _id: project._id }, { $set: { deletingAt: new Date(), cleanupAt, autoDeploy: false }, $unset: { currentDeployment: 1 } })
    for (const deployment of active) await cancelDeployment(project, deployment._id.toString())
}

export async function removeDeletedProjects() {
    const projects = await Project.find({ deletingAt: { $ne: null }, cleanupAt: { $lte: new Date() } }).sort({ cleanupAt: 1 }).limit(5)
    for (const project of projects) {
        try {
            if (await Deployment.exists({ projectId: project._id, $or: [{ stopPending: true }, { status: { $in: ACTIVE_STATUSES } }] })) throw new Error('BuildStillStopping')
            for await (const deployment of Deployment.find({ projectId: project._id }).cursor()) await removeRuntime(project.slug, deployment)
            for (const root of ['__outputs', '__artifacts', '__deployments', '__logs']) await removePrefix(`${root}/${project.slug}/`)
            await Deployment.deleteMany({ projectId: project._id })
            await Domain.deleteMany({ projectId: project._id })
            await Project.deleteOne({ _id: project._id })
        } catch (error: any) {
            const attempts = (project.cleanupAttempts || 0) + 1
            console.error('Project cleanup will be retried', project.slug, error.name === 'Error' ? error.message : error.name)
            await Project.updateOne({ _id: project._id }, { $set: { cleanupAttempts: attempts, cleanupAt: new Date(Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(attempts, 7))) } })
        }
    }
}

export function retentionLimit() {
    const value = Math.floor(Number(process.env.DEPLOYMENT_RETENTION))
    return Number.isFinite(value) && value >= 1 ? value : 0
}

// GitHub should stop offering the address of a preview that no longer exists.
const reopenReports = (filter: Record<string, unknown>) => Deployment.updateMany({ ...filter, trigger: 'preview', prunedAt: { $exists: true }, githubReport: { $exists: true } } as any,
    { $set: { 'githubReport.done': false, 'githubReport.nextAttemptAt': new Date() } })

async function pruneDeployment(project: any, id: any) {
    const claimed = await Deployment.findOneAndUpdate({ _id: id }, { $set: { prunedAt: new Date() } }, { returnDocument: 'after' })
    if (!claimed) return
    const fresh = await Project.findById(project._id)
    if (!fresh || [fresh.currentDeployment, fresh.latestDeployment].some(value => String(value) === String(id))) {
        await Deployment.updateOne({ _id: id }, { $unset: { prunedAt: 1 } })
        return
    }
    await removeRuntime(project.slug, claimed)
    for (const root of ['__outputs', '__artifacts']) await removePrefix(`${root}/${project.slug}/${id}/`)
    await Deployment.updateOne({ _id: id }, { $set: { pruned: true } })
    await reopenReports({ _id: id })
}

// Marks the previews of a deleted branch. Their addresses stop working at once
// and pruneOldDeployments removes the files.
export async function expirePreviews(project: any, branch: string) {
    await Deployment.updateMany({ projectId: project._id, trigger: 'preview', branch, status: 'SUCCESS', prunedAt: { $exists: false },
        _id: { $nin: [project.currentDeployment, project.latestDeployment].filter(Boolean) } }, { $set: { prunedAt: new Date() } })
    await reopenReports({ projectId: project._id, branch })
}

// Removes the files and Web Functions of expired previews and, when
// DEPLOYMENT_RETENTION is set, of old successful builds. History and logs stay.
// Previews are counted apart so that they cannot push out production builds.
export async function pruneOldDeployments() {
    const keep = retentionLimit()
    for await (const project of Project.find({ deletingAt: null }).cursor()) {
        const old: IDeployment[] = []
        for (const trigger of keep ? ['preview', { $ne: 'preview' }] : []) {
            old.push(...await Deployment.find({ projectId: project._id, trigger, status: 'SUCCESS', prunedAt: { $exists: false } } as any).sort({ _id: -1 }).skip(keep).limit(20).select('_id'))
        }
        const unfinished: IDeployment[] = await Deployment.find({ projectId: project._id, prunedAt: { $exists: true }, pruned: { $ne: true } }).limit(20).select('_id')
        for (const { _id } of [...unfinished, ...old]) {
            try { await pruneDeployment(project, _id) }
            catch (error: any) { console.error('Old deployment could not be removed; it will be retried', _id.toString(), error.name || 'Error') }
        }
    }
}
