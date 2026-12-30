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
import { ownedProject } from '../projects/project-access'
import { cancelDeployment } from './cancellation'
import { PromotionError, promoteDeployment } from './promotion'

// Called by build tasks, which hold no user session. The callback is only a
// wake-up signal: the private S3 result is verified before status changes.
export const deploymentCallbackRoutes = Router()

deploymentCallbackRoutes.post('/:slug/deployments/:deploymentId/status', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    if (typeof deploymentId !== 'string' || !mongoose.isValidObjectId(deploymentId)) return res.status(400).json({ error: 'Invalid deployment' })
    try {
        const project = await Project.findOne({ slug, deletingAt: null })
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
        const project = await ownedProject(slug, userId)
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }

        const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 30))
        const { before } = req.query
        if (before !== undefined && (typeof before !== 'string' || !mongoose.isValidObjectId(before))) return res.status(400).json({ error: 'Invalid page' })
        const deployments = await Deployment.find({ projectId: project._id, ...(before ? { _id: { $lt: before } } : {}) }).sort({ _id: -1 }).limit(limit + 1)
        const more = deployments.length > limit
        if (more) deployments.pop()
        return res.json({ deployments, nextCursor: more ? deployments[deployments.length - 1]._id : null })
    } catch (error) {
        console.error('Failed to fetch deployments:', error)
        return res.status(500).json({ error: 'Failed to fetch deployments' })
    }
})

router.get('/:slug/deployments/:deploymentId', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    try {
        const project = await ownedProject(slug, res.locals.authUser.userId)
        const deployment = project && mongoose.isValidObjectId(deploymentId) ? await Deployment.findOne({ _id: deploymentId, projectId: project._id }) : null
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' })
        return res.json({ deployment })
    } catch { return res.status(500).json({ error: 'Failed to fetch the deployment' }) }
})

router.post('/:slug/deployments/:deploymentId/cancel', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    try {
        const project = await ownedProject(slug, res.locals.authUser.userId)
        if (!project || typeof deploymentId !== 'string' || !mongoose.isValidObjectId(deploymentId)) return res.status(404).json({ error: 'Deployment not found' })
        const deployment = await cancelDeployment(project, deploymentId)
        if (!deployment) return res.status(409).json({ error: 'This deployment has already finished.' })
        return res.json({ deployment })
    } catch { return res.status(500).json({ error: 'Could not cancel the deployment' }) }
})

router.post('/:slug/deployments/:deploymentId/promote', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    try {
        const project = await ownedProject(slug, res.locals.authUser.userId)
        if (!project || typeof deploymentId !== 'string' || !mongoose.isValidObjectId(deploymentId)) return res.status(404).json({ error: 'Deployment not found' })
        return res.json(await promoteDeployment(project, deploymentId))
    } catch (error) {
        if (error instanceof PromotionError) return res.status(error.status).json({ error: error.message })
        return res.status(500).json({ error: 'Could not make this deployment live' })
    }
})

router.get('/:slug/deployments/:deploymentId/logs', async (req: Request, res: Response) => {
    const { slug, deploymentId } = req.params
    const userId = res.locals.authUser.userId
    if (!mongoose.isValidObjectId(deploymentId)) return res.status(404).json({ error: 'Deployment not found' })
    let settled = false

    try {
        const project = await ownedProject(slug, userId)
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }

        const deployment = await Deployment.findOne({ _id: deploymentId, projectId: project._id })
        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' })
        }

        // A build stopped early may never have saved a log. Allow a stopped task
        // two minutes to upload it, then stop reporting it as on its way.
        settled = !['PENDING', 'BUILDING'].includes(deployment.status) &&
            (!deployment.taskArn || (!!deployment.finishedAt && Date.now() - deployment.finishedAt.getTime() > 120000))
        const command = new GetObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME as string,
            Key: `__logs/${project.slug}/${deploymentId}/build.log`
        })

        const s3Response = await s3Client.send(command)
        const logContent = await s3Response.Body?.transformToString() || ''
        
        return res.json({ logs: logContent })
    } catch (error: any) {
        if (error.name === 'NoSuchKey') {
            return res.json(settled ? { logs: 'This build ended before it saved a log.' } : { logs: 'No logs found for this deployment.', pending: true })
        }
        console.error('Failed to fetch logs from S3:', error)
        return res.status(500).json({ error: 'Failed to fetch logs' })
    }
})

router.post('/:slug/redeploy', async (req: Request, res: Response) => {
    const { slug } = req.params
    const userId = res.locals.authUser.userId

    try {
        const project = await ownedProject(slug, userId)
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
        const deployment = await enqueueDeployment(project, head.sha, 'manual', head.commit?.message)
        return res.status(202).json({ success: true, deployment })
    } catch (err: any) {
        return res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not queue redeployment' })
    }
})

export default router
