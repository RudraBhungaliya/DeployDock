import mongoose, { Schema } from 'mongoose'
import { Address, Routing } from './app'

const Project = mongoose.model('Project', new Schema({ slug: String, currentDeployment: Schema.Types.ObjectId, deletingAt: Date }))
const Deployment = mongoose.model('Deployment', new Schema({ projectId: Schema.Types.ObjectId, runtime: Schema.Types.Mixed,
    status: String, previewKey: String, prunedAt: Date }))
const Domain = mongoose.model('Domain', new Schema({ name: String, projectId: Schema.Types.ObjectId, verifiedAt: Date }))

async function findProject(address: { project: string } | { domain: string }) {
    if ('project' in address) return Project.findOne({ slug: address.project }).lean()
    const domain = await Domain.findOne({ name: address.domain, verifiedAt: { $type: 'date' } }).lean()
    return domain ? Project.findById(domain.projectId).lean() : null
}

async function resolvePreview(previewKey: string): Promise<Routing | null> {
    const deployment = await Deployment.findOne({ previewKey, status: 'SUCCESS', prunedAt: null }).lean()
    const project = deployment && await Project.findOne({ _id: deployment.projectId, deletingAt: null }).lean()
    return project?.slug ? { slug: project.slug, deploymentId: deployment!._id.toString(), runtime: deployment!.runtime } : null
}

// The control plane moves currentDeployment only after verifying a build, so
// reading it here is what makes a release or a failed build atomic to visitors.
export async function resolveDeployment(address: Address): Promise<Routing | null> {
    if ('preview' in address) return resolvePreview(address.preview)
    const project = await findProject(address)
    if (!project?.slug || !project.currentDeployment) return null
    const deployment = await Deployment.findOne({ _id: project.currentDeployment, projectId: project._id }).lean()
    return { slug: project.slug, deploymentId: project.currentDeployment.toString(), runtime: deployment?.runtime }
}
