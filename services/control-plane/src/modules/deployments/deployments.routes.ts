import { Router, Request, Response } from 'express'
import { GetObjectCommand } from '@aws-sdk/client-s3'
import mongoose from 'mongoose'
import { s3Client } from '../../storage/artifact-store'
import { User } from '../auth/user.model'
import { enqueueDeployment } from '../builds/build-queue'
import { repositoryAccess, repositoryFromURL, githubGet } from '../github/github-app'
import { Project } from '../projects/project.model'
import { Deployment } from './deployment.model'
import { publishResult } from './deployment-result'

// Called by build tasks, which hold no user session. The callback is only a
// wake-up signal: the private S3 result is verified before status changes.
export const deploymentCallbackRoutes = Router()

deploymentCallbackRoutes.post('/:slug/deployments/:deploymentId/status', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    if (typeof deploymentId !== 'string' || !mongoose.isValidObjectId(deploymentId)) return res.status(400).json({ error: 'Invalid deployment' })
    try {
        const project = await Project.findOne({ slug })
        if (!project) return res.status(404).json({ error: 'Project not found' })
        const deployment = await Deployment.findOne({ _id: deploymentId, projectId: project._id })
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' })
        const result = await publishResult(s3Client, project, deployment)
        return res.json({ success: true, status: result.status })
    } catch {
        return res.status(409).json({ error: 'Verified deployment result is not available yet' })
    }
})

// Deployment history, archived logs and redeploys. Mounted behind authMiddleware.
const router = Router()

router.get('/:slug/deployments', async (req: Request, res: Response) => {
    const { slug } = req.params
    const userId = res.locals.authUser.userId

    try {
        const project = await Project.findOne({ slug, userId })
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }

        const deployments = await Deployment.find({ projectId: project._id }).sort({ createdAt: -1 })
        return res.json({ deployments })
    } catch (error) {
        console.error('Failed to fetch deployments:', error)
        return res.status(500).json({ error: 'Failed to fetch deployments' })
    }
})

router.get('/:slug/deployments/:deploymentId/logs', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    const userId = res.locals.authUser.userId
    if (!mongoose.isValidObjectId(deploymentId)) return res.status(404).json({ error: 'Deployment not found' })

    try {
        const project = await Project.findOne({ slug, userId })
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }

        const deployment = await Deployment.findOne({ _id: deploymentId, projectId: project._id })
        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' })
        }

        const command = new GetObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME as string,
            Key: `__logs/${project.slug}/${deploymentId}/build.log`
        })

        const s3Response = await s3Client.send(command)
        const logContent = await s3Response.Body?.transformToString() || ''
        
        return res.json({ logs: logContent })
    } catch (error: any) {
        if (error.name === 'NoSuchKey') {
            return res.json({ logs: 'No logs found for this deployment.', pending: true })
        }
        console.error('Failed to fetch logs from S3:', error)
        return res.status(500).json({ error: 'Failed to fetch logs' })
    }
})

router.post('/:slug/redeploy', async (req: Request, res: Response) => {
    const { slug } = req.params
    const userId = res.locals.authUser.userId

    try {
        const project = await Project.findOne({ slug, userId })
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }

        const source = repositoryFromURL(project.gitUrl)
        const access = await repositoryAccess(await User.findById(userId), source.owner, source.repo)
        if (project.githubRepositoryId && project.githubRepositoryId !== access.repo.id) {
            return res.status(403).json({ error: 'Connect this project repository to the DeployDock GitHub App first.' })
        }
        project.githubRepositoryId = access.repo.id
        project.githubInstallationId = access.installationId
        project.gitUrl = access.repo.clone_url
        if (!access.installationId) project.autoDeploy = false
        await project.save()
        const head = await githubGet(`/repos/${source.owner}/${source.repo}/commits/${encodeURIComponent(project.branch || 'main')}`, access.token)
        const deployment = await enqueueDeployment(project, head.sha)
        return res.status(202).json({ success: true, deployment })
    } catch (err: any) {
        return res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not queue redeployment' })
    }
})

export default router
