import mongoose, { Schema, Document } from 'mongoose'

export interface IDomain extends Document {
    _id: mongoose.Types.ObjectId
    name: string
    projectId: mongoose.Types.ObjectId
    token: string
    verifiedAt?: Date
}

const DomainSchema = new Schema<IDomain>({
    name: { type: String, required: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    token: { type: String, required: true },
    verifiedAt: Date,
}, { timestamps: true })

// Anyone may request a name, but only one project can hold it once verified, so
// an unproven request never blocks the real owner.
DomainSchema.index({ projectId: 1, name: 1 }, { unique: true })
DomainSchema.index({ name: 1 }, { unique: true, name: 'verified_name', partialFilterExpression: { verifiedAt: { $type: 'date' } } })

export const Domain = mongoose.model<IDomain>('Domain', DomainSchema)
