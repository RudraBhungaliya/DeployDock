import { Router, Request, Response } from 'express'
import { ownedProject } from '../projects/project-access'
import { addDomain, DomainError, domainTarget, recordName, recordValue, servesDomain, verifyDomain } from './domain-verification'
import { Domain } from './domain.model'

export const domainCheckRoutes = Router()

domainCheckRoutes.get('/', async (req: Request, res: Response) => {
    try { return res.sendStatus(await servesDomain(req.query.domain) ? 200 : 404) }
    catch { return res.sendStatus(503) }
})

// Mounted behind authMiddleware.
const router = Router()
const view = (domain: any) => ({ name: domain.name, verifiedAt: domain.verifiedAt || null,
    record: { name: recordName(domain.name), value: recordValue(domain.token) } })

function handle(action: (project: any, req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
        try {
            const project = await ownedProject(req.params.slug, res.locals.authUser.userId)
            if (!project) return res.status(404).json({ error: 'Project not found' })
            return await action(project, req, res)
        } catch (error) {
            if (error instanceof DomainError) return res.status(error.status).json({ error: error.message })
            return res.status(500).json({ error: 'Could not update domains' })
        }
    }
}
async function find(project: any, name: unknown) {
    const domain = typeof name === 'string' ? await Domain.findOne({ projectId: project._id, name }) : null
    if (!domain) throw new DomainError('Domain not found', 404)
    return domain
}

router.get('/:slug/domains', handle(async (project, _req, res) =>
    res.json({ target: domainTarget() || null, domains: (await Domain.find({ projectId: project._id }).sort({ _id: 1 })).map(view) })))

router.post('/:slug/domains', handle(async (project, req, res) =>
    res.status(201).json({ domain: view(await addDomain(project._id, req.body?.name)) })))

router.post('/:slug/domains/:name/verify', handle(async (project, req, res) =>
    res.json({ domain: view(await verifyDomain(await find(project, req.params.name))) })))

router.delete('/:slug/domains/:name', handle(async (project, req, res) => {
    await Domain.deleteOne({ _id: (await find(project, req.params.name))._id })
    return res.json({ success: true })
}))

export default router
