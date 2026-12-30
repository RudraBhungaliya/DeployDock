import axios from 'axios'
import { IUser, User } from '../auth/user.model'
import { seal, unseal } from '../../config/secrets'

// 403 means the user must sign in again; 502 means the same request can be retried.
export class GitHubRefreshError extends Error {
    constructor(public status: 403 | 502) {
        super(status === 403 ? 'Please sign in with GitHub again' : 'GitHub could not be reached. Try again shortly.')
    }
}

const refreshing = new Map<string, Promise<string>>()

export function tokenFields(data: any, now = Date.now()) {
    if (typeof data.access_token !== 'string' || !data.access_token) throw new Error('GitHub token exchange failed')
    const expires = data.expires_in === undefined ? undefined : Number(data.expires_in)
    if (expires !== undefined && (!Number.isFinite(expires) || expires <= 0 || !data.refresh_token)) throw new Error('GitHub token lifetime is invalid')
    return {
        githubToken: data.access_token as string,
        githubRefreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
        githubTokenExpiresAt: expires === undefined ? undefined : new Date(now + expires * 1000),
        githubRefreshExpiresAt: Number(data.refresh_token_expires_in) > 0 ? new Date(now + Number(data.refresh_token_expires_in) * 1000) : undefined
    }
}

export function sealedTokenFields(fields: ReturnType<typeof tokenFields>) {
    return { ...fields, githubToken: seal(fields.githubToken),
        githubRefreshToken: fields.githubRefreshToken === undefined ? undefined : seal(fields.githubRefreshToken) }
}

export async function githubAccessToken(user: IUser | null): Promise<string> {
    if (!user?.githubToken) return ''
    if (!user.githubTokenExpiresAt || user.githubTokenExpiresAt.getTime() > Date.now() + 60000) return unseal(user.githubToken)
    const id = user._id.toString()
    const pending = refreshing.get(id)
    if (pending) return pending
    const work = (async () => {
        // Re-read after another request may have rotated the token pair.
        const current = await User.findById(id)
        if (!current?.githubToken) throw new GitHubRefreshError(403)
        if (!current.githubTokenExpiresAt || current.githubTokenExpiresAt.getTime() > Date.now() + 60000) return unseal(current.githubToken)
        if (!current.githubRefreshToken || (current.githubRefreshExpiresAt && current.githubRefreshExpiresAt.getTime() <= Date.now())) throw new GitHubRefreshError(403)
        let data: any
        try {
            const response = await axios.post('https://github.com/login/oauth/access_token', {
                client_id: current.githubTokenKind === 'app' ? process.env.GITHUB_APP_CLIENT_ID : process.env.GITHUB_CLIENT_ID,
                client_secret: current.githubTokenKind === 'app' ? process.env.GITHUB_APP_CLIENT_SECRET : process.env.GITHUB_CLIENT_SECRET,
                grant_type: 'refresh_token', refresh_token: unseal(current.githubRefreshToken)
            }, {headers: {Accept: 'application/json'}, timeout: 10000})
            data = response.data
        } catch { throw new GitHubRefreshError(502) }
        // GitHub reports a revoked or expired refresh token with HTTP 200.
        if (data?.error === 'bad_refresh_token') throw new GitHubRefreshError(403)
        const fields = tokenFields(data)
        const updated = await User.updateOne({_id: current._id, githubRefreshToken: current.githubRefreshToken}, {$set: sealedTokenFields(fields)})
        if (updated.modifiedCount !== 1) throw new Error('GitHub session changed; please retry')
        return fields.githubToken
    })()
    refreshing.set(id, work)
    try { return await work } finally { refreshing.delete(id) }
}
