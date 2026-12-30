import mongoose, { Schema, Document } from 'mongoose'

export interface IGitHubReport {
    installationId: number
    repositoryId: number
    owner: string
    repo: string
    environment: string
    logUrl: string
    siteUrl: string
    remoteId?: number
    createAttempted?: boolean
    sentStates: string[]
    pendingState?: string
    attempts: number
    nextAttemptAt: Date
    leaseUntil?: Date
    leaseToken?: string
    done: boolean
    lastError?: string
}

const GitHubReportSchema = new Schema<IGitHubReport>({
    installationId: { type: Number, required: true },
    repositoryId: { type: Number, required: true },
    owner: { type: String, required: true },
    repo: { type: String, required: true },
    environment: { type: String, required: true },
    logUrl: { type: String, required: true },
    siteUrl: { type: String, required: true },
    remoteId: Number,
    createAttempted: Boolean,
    sentStates: { type: [String], default: [] },
    pendingState: String,
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    leaseUntil: Date,
    leaseToken: String,
    done: { type: Boolean, default: false },
    lastError: String,
}, { _id: false })

export interface IDeployment extends Document {
    _id: mongoose.Types.ObjectId
    projectId: mongoose.Types.ObjectId
    status: 'PENDING' | 'BUILDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED'
    logUrl?: string
    commitHash?: string
    commitMessage?: string
    taskArn?: string
    runtime?: Record<string, any>
    failureReason?: string
    trigger?: 'manual' | 'push' | 'preview'
    branch?: string
    previewKey?: string
    queuePublishedAt?: Date
    queueLeaseUntil?: Date
    dispatchLeaseUntil?: Date
    dispatchAttempts?: number
    dispatchFailures?: number
    startedAt?: Date
    finishedAt?: Date
    stopPending?: boolean
    prunedAt?: Date
    pruned?: boolean
    dispatchRequest?: Record<string, any>
    cloneAuthHash?: string
    cloneAuthExpiresAt?: Date
    cloneAuthConsumedAt?: Date
    githubReport?: IGitHubReport
    createdAt: Date
    updatedAt: Date
}

const DeploymentSchema = new Schema<IDeployment>({
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    status: { type: String, enum: ['PENDING', 'BUILDING', 'SUCCESS', 'FAILED', 'CANCELLED'], default: 'PENDING' },
    logUrl: { type: String },
    commitHash: { type: String },
    commitMessage: { type: String },
    taskArn: { type: String },
    runtime: { type: Schema.Types.Mixed },
    failureReason: { type: String },
    trigger: { type: String, enum: ['manual', 'push', 'preview'], default: 'manual' },
    branch: String,
    // Unguessable part of the address that serves only this deployment.
    previewKey: String,
    queuePublishedAt: Date,
    queueLeaseUntil: Date,
    dispatchLeaseUntil: Date,
    dispatchAttempts: { type: Number, default: 0 },
    dispatchFailures: { type: Number, default: 0 },
    startedAt: Date,
    finishedAt: Date,
    // A build task may still be running and must be stopped.
    stopPending: Boolean,
    // Set before files are removed, and pruned once they are gone.
    prunedAt: Date,
    pruned: Boolean,
    dispatchRequest: { type: Schema.Types.Mixed, select: false },
    cloneAuthHash: { type: String, select: false },
    cloneAuthExpiresAt: { type: Date, select: false },
    cloneAuthConsumedAt: { type: Date, select: false },
    githubReport: { type: GitHubReportSchema, select: false },
}, { timestamps: true })

DeploymentSchema.index({ projectId: 1, _id: -1 })
DeploymentSchema.index({ stopPending: 1 }, { sparse: true })
DeploymentSchema.index({ status: 1, queuePublishedAt: 1 })
DeploymentSchema.index({ 'githubReport.done': 1, 'githubReport.nextAttemptAt': 1 })
DeploymentSchema.index({ previewKey: 1 }, { unique: true, sparse: true })
// Only unfinished previews are unique: a commit pushed again after its preview
// was cancelled or expired has to build again.
DeploymentSchema.index({ projectId: 1, branch: 1, commitHash: 1 }, { unique: true, partialFilterExpression: { trigger: 'preview', status: { $in: ['PENDING', 'BUILDING'] } } })
DeploymentSchema.index({ projectId: 1, commitHash: 1, trigger: 1 }, { unique: true, partialFilterExpression: { trigger: 'push', commitHash: { $type: 'string' } } })

// Scheduling details are internal; the dashboard needs only the outcome.
const internalFields = ['githubReport', 'taskArn', 'dispatchRequest', 'dispatchAttempts', 'dispatchFailures', 'dispatchLeaseUntil',
    'queuePublishedAt', 'queueLeaseUntil', 'cloneAuthHash', 'cloneAuthExpiresAt', 'cloneAuthConsumedAt', 'stopPending', 'pruned']
DeploymentSchema.set('toJSON', { transform(_doc, value: Record<string, any>) { for (const key of internalFields) delete value[key]; return value } })

export const Deployment = mongoose.model<IDeployment>('Deployment', DeploymentSchema)
