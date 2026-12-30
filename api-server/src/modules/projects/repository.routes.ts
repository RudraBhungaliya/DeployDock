import { Router, Request, Response } from 'express'
import axios from 'axios'
import { User } from '../auth/user.model'
import { appConfigured, repositoryAccess, userRepositories, pages, GitHubAccessError } from '../github/github-app'
import { githubSource, githubContentsUrl, GitHubSourceError } from '../github/github-source'
import { detectFramework } from './framework-detector'

// Repository browsing for the launch wizard. Mounted behind authMiddleware.
const router = Router()

router.get('/repos', async (req: Request, res: Response) => {
    const userId = res.locals.authUser.userId
    try {
        const user = await User.findById(userId)
        if (!appConfigured()) return res.status(503).json({ error: 'The DeployDock GitHub App setup is incomplete. Repository access is unavailable until it is configured.' })
        if (user?.githubTokenKind !== 'app') return res.json({ repos: [], connectionRequired: true, signInRequired: true })
        const data = await userRepositories(user)
        const repos = data.map((repo: any) => ({
            name: repo.name,
            fullName: repo.full_name,
            gitUrl: repo.clone_url,
            private: repo.private,
            defaultBranch: repo.default_branch
        }))

        return res.json({ repos, connectionRequired: repos.length === 0 })
    } catch (err: any) {
        return res.status(err.status || 502).json({ error: err.message || 'Could not load connected repositories' })
    }
})

router.get('/branches', async (req: Request, res: Response) => {
    const userId = res.locals.authUser.userId
    try {
        const { owner, repo } = githubSource(req.query)
        const { token } = await repositoryAccess(await User.findById(userId), owner, repo)
        const data = await pages(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`, token)
        const branches = data.map((b: any) => b.name)
        return res.json({ branches })
    } catch (err: any) {
        return res.status(err instanceof GitHubSourceError ? 400 : err.status || 502).json({ error: err.message || 'Could not load branches' })
    }
})

// Lists the folders directly below a path so the dashboard can offer a folder
// picker instead of asking people to type a monorepo path from memory.
router.get('/tree', async (req: Request, res: Response) => {
    const userId = res.locals.authUser.userId

    try {
        const { owner, repo, branch, path } = githubSource(req.query)
        const { token: githubToken } = await repositoryAccess(await User.findById(userId), owner, repo)

        const { data } = await axios.get(
            githubContentsUrl(owner, repo, path),
            {
                params: { ref: branch },
                timeout: 15000,
                headers: {
                    ...(githubToken ? { Authorization: `token ${githubToken}` } : {}),
                    'User-Agent': 'DeployDock-App',
                    Accept: 'application/vnd.github.v3+json'
                }
            }
        )

        if (!Array.isArray(data)) {
            return res.status(400).json({ error: 'Choose a folder, not a file.' })
        }

        const directories = data
            .filter(entry => entry?.type === 'dir' && typeof entry.name === 'string' && typeof entry.path === 'string')
            .map(entry => ({ name: entry.name, path: entry.path }))
            .sort((a, b) => a.name.localeCompare(b.name))

        return res.json({
            path,
            directories,
            hasPackageJson: data.some(entry => entry?.type === 'file' && entry.name === 'package.json'),
            // GitHub's Contents API caps each directory at 1,000 entries.
            truncated: data.length >= 1000
        })
    } catch (err: any) {
        if (err instanceof GitHubSourceError) return res.status(400).json({ error: err.message })
        if (err instanceof GitHubAccessError) return res.status(err.status).json({ error: err.message })
        const status = err.response?.status
        console.error('Failed to list repository folders:', status || err.code || 'unknown')
        if (status === 404 || status === 409) {
            return res.status(404).json({ error: 'That branch or folder could not be found.' })
        }
        if (status === 403 || status === 429) {
            return res.status(status).json({ error: 'GitHub denied access or its request limit was reached. Check repository access and try again.' })
        }
        return res.status(500).json({ error: 'Failed to list repository folders' })
    }
})

router.get('/detect', async (req: Request, res: Response) => {
    const userId = res.locals.authUser.userId

    try {
        const { owner, repo, path, branch } = githubSource(req.query)
        const access = await repositoryAccess(await User.findById(userId), owner, repo)

        const result = await detectFramework(
            owner,
            repo,
            path,
            branch,
            access.token
        )

        return res.json({ detection: { ...result, autoDeployAvailable: !!access.installationId } })
    } catch (err: any) {
        if (err instanceof GitHubSourceError) return res.status(400).json({ error: err.message })
        if (err instanceof GitHubAccessError) return res.status(err.status).json({ error: err.message })
        console.error('Failed to detect framework:', err.response?.data || err.message)
        return res.status(500).json({ error: 'Failed to analyze repository contents' })
    }
})

export default router
