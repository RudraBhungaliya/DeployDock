import mongoose, { Schema } from 'mongoose'

// Minimal Mongoose model for project verification
interface IProject {
    slug: string
    userId: mongoose.Types.ObjectId
}
const ProjectSchema = new Schema<IProject>({
    slug: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, required: true }
})
export const Project = mongoose.model<IProject>('Project', ProjectSchema)
export const Deployment = mongoose.model('Deployment', new Schema({
    projectId: Schema.Types.ObjectId,
    createdAt: Date
}))
