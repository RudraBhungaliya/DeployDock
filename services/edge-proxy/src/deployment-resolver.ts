import mongoose, { Schema } from 'mongoose'
import { Routing } from './app'

const Project = mongoose.model('Project', new Schema({ slug: String, currentDeployment: Schema.Types.ObjectId }))
const Deployment = mongoose.model('Deployment', new Schema({ projectId: Schema.Types.ObjectId, runtime: Schema.Types.Mixed }))

// The control plane moves currentDeployment only after verifying a build, so
// reading it here is what makes a release or a failed build atomic to visitors.
export async function resolveDeployment(slug: string): Promise<Routing | null> {
    const project = await Project.findOne({ slug }).lean()
    if (!project?.currentDeployment) return null
    const deployment = await Deployment.findOne({ _id: project.currentDeployment, projectId: project._id }).lean()
    return { slug, deploymentId: project.currentDeployment.toString(), runtime: deployment?.runtime }
}
