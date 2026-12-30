import { Project } from '../projects/project.model'
import { ACTIVE_STATUSES } from './cancellation'
import { Deployment } from './deployment.model'

export class PromotionError extends Error {
    constructor(message: string, public status = 409) { super(message) }
}

// Serves an earlier successful build again. Nothing is rebuilt: its files and
// runtime still exist, so this only moves the pointer the edge proxy reads.
export async function promoteDeployment(project: any, id: string) {
    const deployment = await Deployment.findOne({ _id: id, projectId: project._id })
    if (!deployment) throw new PromotionError('Deployment not found', 404)
    if (deployment.status !== 'SUCCESS') throw new PromotionError('Only a successful deployment can be made live.')
    if (deployment.prunedAt) throw new PromotionError('The files for this deployment were removed by the retention policy. Redeploy instead.')
    if (String(project.currentDeployment) === String(deployment._id)) throw new PromotionError('This deployment is already live.')
    if (await Deployment.exists({ projectId: project._id, status: { $in: ACTIVE_STATUSES }, trigger: { $ne: 'preview' } })) {
        throw new PromotionError('A build is in progress and would replace this deployment. Cancel it first.')
    }
    // The next push would undo a rollback, so automatic deployments pause.
    const rollback = !!project.currentDeployment && String(deployment._id) < String(project.currentDeployment)
    // latestDeployment moves too: a repeated callback from the replaced build
    // must not make it live again.
    const pointers = { currentDeployment: project.currentDeployment, latestDeployment: project.latestDeployment }
    const moved = await Project.updateOne({ _id: project._id, deletingAt: null, ...matching(pointers) },
        { $set: { currentDeployment: deployment._id, latestDeployment: deployment._id, ...(rollback ? { autoDeploy: false } : {}) } })
    if (moved.modifiedCount !== 1) throw new PromotionError('The project changed at the same time. Refresh and try again.')
    // Retention claims a deployment before checking the pointer, so one of the
    // two sides always notices the other.
    if (await Deployment.exists({ _id: deployment._id, prunedAt: { $exists: true } })) {
        await Project.updateOne({ _id: project._id, currentDeployment: deployment._id }, { $set: { ...pointers, autoDeploy: project.autoDeploy } })
        throw new PromotionError('The files for this deployment were removed by the retention policy. Redeploy instead.')
    }
    await Deployment.updateOne({ _id: deployment._id, githubReport: { $exists: true } }, {
        $set: { 'githubReport.done': false, 'githubReport.nextAttemptAt': new Date() },
        $pull: { 'githubReport.sentStates': { $in: ['success', 'inactive'] } } })
    return { deployment, autoDeploy: rollback ? false : !!project.autoDeploy }
}

function matching(pointers: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(pointers).map(([key, value]) => [key, value ?? null]))
}
