import { Router, Request, Response } from 'express'
import { generateSlug } from 'random-word-slugs'
import { authMiddleware } from '../auth/auth.middleware'
import { User } from '../auth/user.model'
import { enqueueDeployment } from '../builds/build-queue'
import domainRoutes from '../domains/domains.routes'
import deploymentRoutes, { deploymentCallbackRoutes } from '../deployments/deployments.routes'
import { repositoryAccess, repositoryFromURL, githubGet } from '../github/github-app'
import { GitHubSourceError } from '../github/github-source'
import { IProject, Project } from './project.model'
import { requestProjectDeletion } from '../deployments/cleanup'
import { Deployment, IDeployment } from '../deployments/deployment.model'
import { applicationEnvironment } from '../builds/build-task'
import { seal } from '../../config/secrets'
import { createLimits } from '../../http/limits'
import { ownedProject } from './project-access'
import { buildSettings, environmentIssue, reservedProjectName, SettingsError, validProjectName } from './project-settings'
import repositoryRoutes from './repository.routes'

const router = Router()
const limits = createLimits()
const sealEnvironment = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, seal(value)]))

// Public routes. Everything after authMiddleware requires a user session.
router.post('/:slug/deployments/:deploymentId/status', limits.callbacks)
router.use(deploymentCallbackRoutes)

router.post('/webhook/github', async (req: Request, res: Response) => {
    return res.status(410).json({ error: 'Use the signed GitHub App webhook at /webhooks/github.' })
})

router.use(authMiddleware, limits.user)
router.post(['/', '/:slug/redeploy'], limits.deploy)
router.use('/github', repositoryRoutes)
router.use(deploymentRoutes)
router.use(domainRoutes)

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
        const { gitURL, project_name, envVars } = req.body
        const source = repositoryFromURL(gitURL)
        const settings = buildSettings({ ...req.body, sourceDir: req.body.sourceDir || '', branch: req.body.branch || 'main', deploymentTarget: req.body.deploymentTarget || 'auto' }, source)
        const projectSlug = typeof project_name === 'string' ? project_name.trim() : generateSlug()
        if (!validProjectName(projectSlug)) return res.status(400).json({ error: 'Invalid project name' })
        if (reservedProjectName(projectSlug)) return res.status(409).json({ error: 'Project name is reserved' })
        const envError = environmentIssue(envVars)
        if (envError) return res.status(400).json({ error: envError })
        if (await Project.exists({ slug: projectSlug })) return res.status(409).json({ error: 'Project name already taken' })
        const userId = res.locals.authUser.userId
        const access = await repositoryAccess(await User.findById(userId), source.owner, source.repo)
        const head = await githubGet(`/repos/${source.owner}/${source.repo}/commits/${encodeURIComponent(settings.branch || 'main')}`, access.token)
        const project: IProject = await Project.create({ ...settings, slug: projectSlug, gitUrl: access.repo.clone_url, userId,
            githubRepositoryId: access.repo.id, githubInstallationId: access.installationId,
            envVars: envVars ? sealEnvironment(envVars) : undefined, autoDeploy: !!access.installationId && req.body.autoDeploy !== false })
        const deployment = await enqueueDeployment(project, head.sha, 'manual', head.commit?.message)
        return res.status(202).json({ data: { projectSlug, url: `https://${projectSlug}.${process.env.BASE_DOMAIN || 'deploydock.dev'}`, project, deployment } })
    } catch (err: any) {
        // Two requests can pass the name check together; the index decides.
        if (err.code === 11000) return res.status(409).json({ error: 'Project name already taken' })
        const invalid = err instanceof GitHubSourceError || err instanceof SettingsError
        return res.status(invalid ? 400 : err.status || 500).json({ error: err.status || invalid ? err.message : 'Could not queue deployment' })
    }
})

router.get('/', async (req: Request, res: Response) => {
    const userId = res.locals.authUser.userId

    try {
        const projects = await Project.find({ userId, deletingAt: null }).sort({ createdAt: -1 })
        const latest: IDeployment[] = await Deployment.find({ _id: { $in: projects.flatMap(project => project.latestDeployment ? [project.latestDeployment] : []) } }).select('status commitHash commitMessage createdAt')
        const byId = new Map(latest.map(deployment => [deployment._id.toString(), deployment]))
        return res.json({ projects: projects.map(project => ({ ...project.toJSON(), latest: byId.get(String(project.latestDeployment)) || null })) })
    } catch (error) {
        console.error('Failed to fetch projects:', error)
        return res.status(500).json({ error: 'Failed to fetch projects' })
    }
})

router.get('/:slug', async (req: Request, res: Response) => {
    const { slug } = req.params
    const userId = res.locals.authUser.userId

    try {
        const project = await ownedProject(slug, userId)
        if (!project) {
            return res.status(404).json({ error: 'Project not found' })
        }
        const user = await User.findById(userId).select('githubTokenKind')
        return res.json({ project: { ...project.toJSON(), githubSignInRequired: user?.githubTokenKind !== 'app' } })
    } catch (error) {
        console.error('Failed to fetch project:', error)
        return res.status(500).json({ error: 'Failed to fetch project' })
    }
})

router.patch('/:slug/automation', async (req: Request, res: Response) => {
    try {
        const project = await ownedProject(req.params.slug, res.locals.authUser.userId)
        if (!project) return res.sendStatus(404)
        if (typeof req.body.autoDeploy !== 'boolean') return res.status(400).json({ error: 'autoDeploy must be a boolean' })
        if (req.body.autoDeploy && !project.githubInstallationId) return res.status(409).json({ error: 'Connect this repository before enabling automatic deployments.' })
        project.autoDeploy = req.body.autoDeploy
        await project.save()
        return res.json({ autoDeploy: project.autoDeploy })
    } catch { return res.status(500).json({ error: 'Could not update automatic deployments' }) }
})

// Settings apply to the next build; the live deployment is not touched.
router.patch('/:slug', async (req: Request, res: Response) => {
    try {
        const project = await ownedProject(req.params.slug, res.locals.authUser.userId)
        if (!project) return res.status(404).json({ error: 'Project not found' })
        const settings = buildSettings(req.body || {}, repositoryFromURL(project.gitUrl))
        if (!Object.keys(settings).length) return res.status(400).json({ error: 'No settings were provided' })
        project.set(settings)
        await project.save()
        return res.json({ project })
    } catch (err: any) {
        if (err instanceof SettingsError || err instanceof GitHubSourceError) return res.status(400).json({ error: err.message })
        return res.status(500).json({ error: 'Could not save project settings' })
    }
})

// Values are write-only. Clients send only what changes: names to set and names
// to remove, so hidden values never have to be sent back.
router.patch('/:slug/env', async (req: Request, res: Response) => {
    try {
        const project = await ownedProject(req.params.slug, res.locals.authUser.userId)
        if (!project) return res.status(404).json({ error: 'Project not found' })
        const { set = {}, remove = [] } = req.body || {}
        if (!Array.isArray(remove) || remove.some(key => typeof key !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key))) return res.status(400).json({ error: 'Invalid variable names to remove' })
        const invalid = environmentIssue(set)
        if (invalid) return res.status(400).json({ error: invalid })
        const removed = remove.filter((key: string) => !Object.keys(set).includes(key))
        const next = { ...applicationEnvironment(project), ...set }
        for (const key of removed) delete next[key]
        const issue = environmentIssue(next)
        if (issue) return res.status(400).json({ error: issue })
        const change: Record<string, any> = {}
        if (Object.keys(set).length) change.$set = Object.fromEntries(Object.entries(sealEnvironment(set)).map(([key, value]) => [`envVars.${key}`, value]))
        if (removed.length) change.$unset = Object.fromEntries(removed.map((key: string) => [`envVars.${key}`, 1]))
        if (!change.$set && !change.$unset) return res.status(400).json({ error: 'No changes were provided' })
        const updated = await Project.findOneAndUpdate({ _id: project._id, deletingAt: null }, change, { returnDocument: 'after' })
        if (!updated) return res.status(404).json({ error: 'Project not found' })
        return res.json({ envKeys: (updated.toJSON() as any).envKeys })
    } catch { return res.status(500).json({ error: 'Could not save environment variables' }) }
})

router.delete('/:slug', async (req: Request, res: Response) => {
    try {
        const project = await ownedProject(req.params.slug, res.locals.authUser.userId)
        if (!project) return res.status(404).json({ error: 'Project not found' })
        if (req.body?.confirm !== project.slug) return res.status(400).json({ error: 'Type the project name to confirm deletion' })
        await requestProjectDeletion(project)
        return res.status(202).json({ success: true })
    } catch { return res.status(500).json({ error: 'Could not delete the project. Try again.' }) }
})

export default router
