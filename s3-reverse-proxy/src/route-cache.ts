import { Routing } from './app'

type Resolve = (slug: string) => Promise<Routing | null>
type Entry = { route: Routing | null; at: number }

// Remembers live routes for a moment so that one page load does not repeat the
// same lookup for every asset. If the database is unreachable, sites already
// known here keep working from their last route. Unknown names are never cached:
// a first deployment has to appear as soon as it is promoted.
export function cachedResolver(resolve: Resolve, { freshMs = 2000, staleMs = 3600000, limit = 5000, now = Date.now } = {}): Resolve {
    const entries = new Map<string, Entry>()
    const pending = new Map<string, Promise<Routing | null>>()
    return async slug => {
        const known = entries.get(slug)
        if (known && now() - known.at < freshMs) return known.route
        let lookup = pending.get(slug)
        if (!lookup) {
            lookup = resolve(slug).then(route => {
                entries.delete(slug)
                if (route) {
                    entries.set(slug, { route, at: now() })
                    if (entries.size > limit) entries.delete(entries.keys().next().value!)
                }
                return route
            }).finally(() => pending.delete(slug))
            pending.set(slug, lookup)
        }
        try { return await lookup }
        catch (error) {
            if (known && now() - known.at < staleMs) return known.route
            throw error
        }
    }
}
