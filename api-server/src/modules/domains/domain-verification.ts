import { randomBytes } from 'crypto'
import { Resolver } from 'dns/promises'
import { domainToASCII } from 'url'
import { Project } from '../projects/project.model'
import { Domain } from './domain.model'

export const MAX_DOMAINS = 10

export class DomainError extends Error {
    constructor(message: string, public status = 400) { super(message) }
}

export const baseDomain = () => (process.env.BASE_DOMAIN || 'deploydock.dev').toLowerCase()
// The hostname that custom domains point at. Unset means the feature is off.
export const domainTarget = () => (process.env.CUSTOM_DOMAIN_TARGET || '').trim().toLowerCase()
export const recordName = (name: string) => `_deploydock.${name}`
export const recordValue = (token: string) => `deploydock-verify=${token}`

export function normalizeDomain(value: unknown): string {
    if (typeof value !== 'string' || value.length > 253) throw new DomainError('Enter a domain such as www.example.com.')
    const name = domainToASCII(value.trim().replace(/\.$/, '')).toLowerCase()
    const labels = name.split('.')
    // The verification record adds a label, which must also fit in a DNS name.
    if (labels.length < 2 || recordName(name).length > 253 || !/^(?=.*[a-z])[a-z0-9-]{2,}$/.test(labels[labels.length - 1]) ||
        labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new DomainError('Enter a domain such as www.example.com.')
    for (const own of [baseDomain(), domainTarget()]) {
        if (own && (name === own || name.endsWith(`.${own}`))) throw new DomainError('This domain belongs to the platform. Use your own domain.')
    }
    return name
}

export async function addDomain(projectId: any, value: unknown) {
    if (!domainTarget()) throw new DomainError('Custom domains are not enabled on this installation.', 409)
    const name = normalizeDomain(value)
    if (await Domain.exists({ projectId, name })) throw new DomainError('This domain is already added.', 409)
    if (await Domain.countDocuments({ projectId }) >= MAX_DOMAINS) throw new DomainError(`A project can have at most ${MAX_DOMAINS} domains.`, 409)
    try { return await Domain.create({ projectId, name, token: randomBytes(20).toString('hex') }) }
    catch (error: any) {
        if (error.code === 11000) throw new DomainError('This domain is already added.', 409)
        throw error
    }
}

export async function verifyDomain(domain: any) {
    if (domain.verifiedAt) return domain
    let records: string[][] = []
    try { records = await new Resolver({ timeout: 3000, tries: 2 }).resolveTxt(recordName(domain.name)) }
    catch (error: any) {
        if (!['ENOTFOUND', 'ENODATA'].includes(error.code)) throw new DomainError('The DNS lookup failed. Try again in a moment.', 503)
    }
    if (!records.some(parts => parts.join('') === recordValue(domain.token))) {
        throw new DomainError('The TXT record was not found yet. DNS changes can take a while to appear.', 409)
    }
    // Whoever controls the DNS now is the owner, so an earlier holder loses it.
    await Domain.updateMany({ name: domain.name, _id: { $ne: domain._id } }, { $unset: { verifiedAt: 1 } })
    try {
        const verified = await Domain.findOneAndUpdate({ _id: domain._id }, { $set: { verifiedAt: new Date() } }, { returnDocument: 'after' })
        if (!verified) throw new DomainError('Domain not found', 404)
        return verified
    } catch (error: any) {
        if (error.code === 11000) throw new DomainError('Another project verified this domain at the same time. Try again.', 409)
        throw error
    }
}

// Caddy asks before requesting a certificate, so that strangers cannot point
// arbitrary names here and exhaust the certificate authority's limits.
export async function servesDomain(value: unknown) {
    if (typeof value !== 'string' || value.length > 253) return false
    const domain = await Domain.findOne({ name: value.toLowerCase(), verifiedAt: { $type: 'date' } })
    return !!domain && !!await Project.exists({ _id: domain.projectId, deletingAt: null })
}
