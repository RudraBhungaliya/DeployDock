import { githubSource } from '../github/github-source'
import type { IProject } from './project.model'

// Caddy sends these hostnames to platform services, so a project using one
// would build successfully but never be reachable.
const reservedNames = new Set(['api', 'logs', 'www'])

export class SettingsError extends Error {}

export function validProjectName(name: unknown): name is string {
    // The name becomes a DNS label: at most 63 characters, no edge hyphens.
    return typeof name === 'string' && name.length <= 63 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
}

export function reservedProjectName(name: string) {
    // d-<key> addresses open one deployment instead of a project.
    return reservedNames.has(name) || /^d-[a-f0-9]{20}$/.test(name)
}

// Mirrors build-server/internal/config so mistakes are reported in the form
// instead of failing after a Fargate task has started.
export function environmentIssue(value: unknown): string {
    if (value === undefined || value === null) return ''
    if (typeof value !== 'object' || Array.isArray(value)) return 'Environment variables must be an object of string values.'
    for (const [key, entry] of Object.entries(value)) {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) return `Invalid environment variable name: ${key.slice(0, 100)}`
        if (/^(AWS|LAMBDA|CACHE|REVALIDATION|SOURCE)_/.test(key) || ['GIT_ASKPASS', 'GITHUB_TOKEN', 'PATH'].includes(key)) {
            return `The environment variable ${key} is reserved by the build platform.`
        }
        if (typeof entry !== 'string') return `The environment variable ${key} must be a string.`
    }
    // ECS accepts 8 KiB of task overrides, which also hold the build settings.
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 6144) return 'Environment variables are too large. Keep names and values below 6 KB in total.'
    return ''
}

const commands = ['installCommand', 'buildCommand', 'startCommand', 'outputDir'] as const
const targets = ['auto', 'static', 'nextjs-web', 'nodejs-web']

// Validates the build settings present in a request. An empty string clears a
// setting, and settings that are not sent are left out of the result.
type BuildSettings = Partial<Pick<IProject, typeof commands[number] | 'sourceDir' | 'branch' | 'deploymentTarget' | 'watchPaths' | 'previewBranches'>>
export function buildSettings(body: any, source: { owner: string; repo: string }): BuildSettings {
    const settings: BuildSettings = {}
    for (const field of commands) {
        const value = body[field]
        if (value === undefined || value === null) continue
        if (typeof value !== 'string' || value.length > 1000 || /[\x00-\x1f\x7f]/.test(value.trim())) throw new SettingsError(`${field} must be a single line of at most 1,000 characters.`)
        settings[field] = value.trim()
    }
    if (body.sourceDir !== undefined) settings.sourceDir = githubSource({ ...source, path: body.sourceDir || '' }).path
    if (body.branch !== undefined) settings.branch = githubSource({ ...source, branch: body.branch }).branch
    if (body.deploymentTarget !== undefined) {
        if (!targets.includes(body.deploymentTarget)) throw new SettingsError('Invalid deployment target')
        settings.deploymentTarget = body.deploymentTarget
    }
    if (body.previewBranches !== undefined) {
        if (typeof body.previewBranches !== 'boolean') throw new SettingsError('previewBranches must be a boolean')
        settings.previewBranches = body.previewBranches
    }
    if (body.watchPaths !== undefined) {
        if (!Array.isArray(body.watchPaths) || body.watchPaths.length > 50) throw new SettingsError('Use at most 50 additional watch paths')
        settings.watchPaths = body.watchPaths.map((path: unknown) => githubSource({ ...source, path }).path).filter(Boolean)
    }
    return settings
}
