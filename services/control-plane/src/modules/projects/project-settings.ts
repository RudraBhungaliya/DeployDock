// Caddy sends these hostnames to platform services, so a project using one
// would build successfully but never be reachable.
const reservedNames = new Set(['api', 'logs', 'www'])

export function validProjectName(name: unknown): name is string {
    // The name becomes a DNS label: at most 63 characters, no edge hyphens.
    return typeof name === 'string' && name.length <= 63 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
}

export function reservedProjectName(name: string) {
    return reservedNames.has(name)
}

// Mirrors services/build-worker/internal/config so mistakes are reported in the form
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
    return ''
}
