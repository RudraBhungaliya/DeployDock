import { Router, Request, Response } from 'express'
import { generateSlug } from 'random-word-slugs'
import { authMiddleware } from '../auth/auth.middleware'
import { User } from '../auth/user.model'
import { enqueueDeployment } from '../builds/build-queue'
import deploymentRoutes, { deploymentCallbackRoutes } from '../deployments/deployments.routes'
import { repositoryAccess, repositoryFromURL, githubGet } from '../github/github-app'
import { githubSource, GitHubSourceError } from '../github/github-source'
import { Project } from './project.model'
import { environmentIssue, reservedProjectName, validProjectName } from './project-settings'
import repositoryRoutes from './repository.routes'

const router = Router()

// Public routes. Everything after authMiddleware requires a user session.
router.use(deploymentCallbackRoutes)

router.post('/webhook/github', async (req: Request, res: Response) => {
    return res.status(410).json({ error: 'Use the signed GitHub App webhook at /webhooks/github.' })
})

router.use(authMiddleware)
router.use('/github', repositoryRoutes)
router.use(deploymentRoutes)

router.get('/check-name', async (req: Request, res: Response) => {
    const { name } = req.query
    if (typeof name !== 'string' || !name) {
        return res.status(400).json({ error: 'name query parameter is required' })
    }

    const slug = name.trim().toLowerCase()
    if (!validProjectName(slug)) {
        return res.status(400).json({ error: 'Invalid project name format' })
    }
    if (reservedProjectName(slug)) return res.json({ available: false })

    try {
        const existing = await Project.findOne({ slug })
        if (existing) {
            return res.json({ available: false })
        }
        return res.json({ available: true })
    } catch (error) {
        console.error('Failed to check project name:', error)
        return res.status(500).json({ error: 'Internal server error' })
    }
})

router.post('/', async (req: Request, res: Response) => {
    try {
        const { gitURL, project_name, buildCommand, startCommand, installCommand, outputDir, envVars } = req.body
        const source = repositoryFromURL(gitURL)
        const { path: sourceDir, branch } = githubSource({ ...source, path: req.body.sourceDir || '', branch: req.body.branch || 'main' })
        const projectSlug = typeof project_name === 'string' ? project_name.trim() : generateSlug()
        if (!validProjectName(projectSlug)) return res.status(400).json({ error: 'Invalid project name' })
        if (reservedProjectName(projectSlug)) return res.status(409).json({ error: 'Project name is reserved' })
        const envError = environmentIssue(envVars)
        if (envError) return res.status(400).json({ error: envError })
        const deploymentTarget = req.body.deploymentTarget || 'auto'
        if (!['auto', 'static', 'nextjs-web', 'nodejs-web'].includes(deploymentTarget)) return res.status(400).json({ error: 'Invalid deployment target' })
        const watchPaths = req.body.watchPaths || []
        if (!Array.isArray(watchPaths) || watchPaths.length > 50) return res.status(400).json({ error: 'Use at most 50 additional watch paths' })
        for (const path of watchPaths) githubSource({ ...source, path })
        if (await Project.exists({ slug: projectSlug })) return res.status(409).json({ error: 'Project name already taken' })
        const userId = res.locals.authUser.userId
        const access = await repositoryAccess(await User.findById(userId), source.owner, source.repo)
        const head = await githubGet(`/repos/${source.owner}/${source.repo}/commits/${encodeURIComponent(branch)}`, access.token)
        const project = await Project.create({ slug: projectSlug, gitUrl: access.repo.clone_url, sourceDir, userId, branch,
            githubRepositoryId: access.repo.id, githubInstallationId: access.installationId,
            buildCommand: typeof buildCommand === 'string' ? buildCommand.trim() : undefined,
            startCommand: typeof startCommand === 'string' ? startCommand.trim() : undefined,
            installCommand: typeof installCommand === 'string' ? installCommand.trim() : undefined,
            outputDir: typeof outputDir === 'string' ? outputDir.trim() : undefined,
            envVars, deploymentTarget, watchPaths, autoDeploy: !!access.installationId && req.body.autoDeploy !== false })
        const deployment = await enqueueDeployment(project, head.sha)
        return res.status(202).json({ data: { projectSlug, url: `https://${projectSlug}.${process.env.BASE_DOMAIN || 'deploydock.dev'}`, project, deployment } })
    } catch (err: any) {
        return res.status(err instanceof GitHubSourceError ? 400 : err.status || 500).json({ error: err.status || err instanceof GitHubSourceError ? err.message : 'Could not queue deployment' })
    }
})

router.get('/', async (req: Request, res: Response) => {
    const userId = res.locals.authUser.userId

    try {
        const projects = await Project.find({ userId }).sort({ createdAt: -1 })
        return res.json({ projects })
    } catch (error) {
        console.error('Failed to fetch projects:', error)
        return res.status(500).json({ error: 'Failed to fetch projects' })
    }
})

router.get('/:slug', async (req: Request, res: Response) => {
    const { slug } = req.params
    const userId = res.locals.authUser.userId

    try {
        const project = await Project.findOne({ slug, userId })
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }
        const user = await User.findById(userId).select('githubTokenKind')
        return res.json({ project: { ...project.toObject(), githubSignInRequired: user?.githubTokenKind !== 'app' } })
    } catch (error) {
        console.error('Failed to fetch project:', error)
        return res.status(500).json({ error: 'Failed to fetch project' })
    }
})

router.patch('/:slug/automation', async (req: Request, res: Response) => {
    try {
        const project = await Project.findOne({ slug: req.params.slug, userId: res.locals.authUser.userId })
        if (!project) return res.sendStatus(404)
        if (typeof req.body.autoDeploy !== 'boolean') return res.status(400).json({ error: 'autoDeploy must be a boolean' })
        if (req.body.autoDeploy && !project.githubInstallationId) return res.status(409).json({ error: 'Connect this repository before enabling automatic deployments.' })
        project.autoDeploy = req.body.autoDeploy
        await project.save()
        return res.json({ autoDeploy: project.autoDeploy })
    } catch { return res.status(500).json({ error: 'Could not update automatic deployments' }) }
})

export default router
