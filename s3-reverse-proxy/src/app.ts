import express, { Request, Response } from 'express'
import { Readable } from 'stream'

export interface WebRuntime {
    target?: string
    region?: string
    endpointUrl?: string
    functionName?: string
    staticPrefixes?: string[]
}
export interface Routing { slug: string; deploymentId: string; runtime?: WebRuntime }
// What a hostname asks for: a project's live site, one deployment, or whatever
// project holds a verified custom domain.
export type Address = { project: string } | { preview: string } | { domain: string }
export interface AssetConditions { ifNoneMatch?: string; range?: string }
export interface Asset {
    body: Readable; contentType?: string; cacheControl?: string; etag?: string
    contentLength?: number; contentRange?: string; lastModified?: Date
}
export interface ProxyDependencies {
    baseDomain: string
    resolve(address: Address): Promise<Routing | null>
    asset(key: string, conditions?: AssetConditions): Promise<Asset>
    forward(runtime: WebRuntime, req: Request, res: Response): Promise<void>
    ready?(): boolean
}
export function validWebEndpoint(raw: string, region: string) {
    try {
        const url = new URL(raw)
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && url.pathname === '/' && !url.search && !url.hash &&
            new RegExp(`^[a-z0-9-]+\\.[a-z0-9-]+\\.lambda-web\\.${region.replace(/[^a-z0-9-]/g, '')}\\.on\\.aws$`).test(url.hostname)
    } catch { return false }
}
export function parseAddress(hostname: string, baseDomain: string): Address | null {
    const host = hostname.toLowerCase().replace(/\.$/, '')
    if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return null
    const base = [baseDomain, 'localhost'].find(name => host === name || host.endsWith(`.${name}`))
    if (!base) return host.includes('.') && /[a-z]/.test(host.slice(host.lastIndexOf('.'))) ? { domain: host } : null
    const label = host.slice(0, -base.length - 1)
    const preview = label.match(/^d-([a-f0-9]{20})$/)
    if (preview) return { preview: preview[1] }
    return /^[a-z0-9][a-z0-9-]{0,62}$/.test(label) ? { project: label } : null
}
const missing = (error: any) => ['NoSuchKey', 'NotFound'].includes(error.name)

// Browsers get a readable page; other clients keep the plain message.
function refuse(req: Request, res: Response, status: number, title: string, message: string) {
    res.status(status).setHeader('Cache-Control', 'no-store')
    if (!(req.headers.accept || '').includes('text/html')) return res.type('text/plain').send(message)
    return res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="margin:0;background:#080808;color:#f5f5f5;font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh"><main style="padding:32px;max-width:480px"><p style="color:#ff8a3d;font:12px ui-monospace,monospace;margin:0">${status}</p><h1 style="font-size:24px;margin:8px 0">${title}</h1><p style="color:#a3a3a3;margin:0">${message}</p></main></body></html>`)
}

export function createApp(deps: ProxyDependencies) {
    const app = express()
    app.disable('x-powered-by')
    app.get('/healthz', (req, res, next) => {
        // Reachable only from inside the container: Caddy never sends this host.
        if (!['127.0.0.1', 'localhost'].includes(req.hostname)) return next()
        const ready = deps.ready?.() !== false
        res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' })
    })
    app.use(async (req, res) => {
        try {
            const address = parseAddress(req.hostname || '', deps.baseDomain)
            if (!address) return refuse(req, res, 404, 'Project not found', 'There is no project at this address.')
            const route = await deps.resolve(address)
            if (!route) return refuse(req, res, 404, 'Nothing is live here yet', 'No active deployment found for this project.')
            const slug = route.slug
            // Previews are copies of the site and should not appear in search results.
            if ('preview' in address) res.setHeader('X-Robots-Tag', 'noindex')
            let path: string
            try { path = decodeURIComponent(req.originalUrl.split('?')[0]) }
            catch { return res.status(400).send('Invalid asset path') }
            if (path.includes('\0') || path.includes('\\') || path.split('/').some(part => part === '..' || part === '.')) return res.status(400).send('Invalid asset path')
            if (path === '/.deploydock/health') return res.status(404).end()
            const runtime = route.runtime
            const web = ['nextjs-web', 'nodejs-web'].includes(runtime?.target || '')
            if (runtime?.target && runtime.target !== 'static' && !web) return res.status(503).send('Redeploy this project to configure its runtime')
            const spa = web && runtime?.staticPrefixes?.includes('/')
            const isAsset = !web || (['GET', 'HEAD'].includes(req.method) &&
                (spa ? path !== '/api' && !path.startsWith('/api/') : runtime?.staticPrefixes?.some(prefix => prefix !== '/' && path.startsWith(prefix))))
            if (isAsset) {
                if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).send('Method not allowed')
                const prefix = `__outputs/${slug}/${route.deploymentId}`
                const conditions: AssetConditions = { ifNoneMatch: req.headers['if-none-match'],
                    range: req.method === 'GET' && !req.headers['if-range'] ? req.headers.range : undefined }
                let asset: Asset | undefined
                let status = 200
                try { asset = await deps.asset(prefix + (path === '/' ? '/index.html' : path), conditions) }
                catch (error: any) {
                    if ((!spa && web) || !missing(error)) throw error
                    // Static generators emit either /page.html or /page/index.html.
                    // Resolve those pages before falling back to a client-side router.
                    const htmlPaths = path.endsWith('/') ? [path + 'index.html'] :
                        !path.split('/').pop()?.includes('.') ? [path + '.html', path + '/index.html'] : []
                    for (const htmlPath of htmlPaths) {
                        try { asset = await deps.asset(prefix + htmlPath, conditions); break }
                        catch (pageError: any) {
                            if (!missing(pageError)) throw pageError
                        }
                    }
                    if (!asset) {
                        if (!(req.headers.accept || '').includes('text/html')) return res.status(404).send('Not found')
                        // A site that ships its own 404 page is not a client-side
                        // app, so unknown addresses must not return the homepage.
                        try { asset = await deps.asset(prefix + '/404.html'); status = 404 }
                        catch (pageError: any) {
                            if (!missing(pageError)) throw pageError
                            asset = await deps.asset(prefix + '/index.html', { ifNoneMatch: conditions.ifNoneMatch })
                        }
                    }
                }
                res.status(asset.contentRange ? 206 : status)
                res.setHeader('X-Content-Type-Options', 'nosniff')
                res.setHeader('Accept-Ranges', 'bytes')
                if (asset.contentRange) res.setHeader('Content-Range', asset.contentRange)
                if (asset.contentLength !== undefined) res.setHeader('Content-Length', asset.contentLength)
                if (asset.lastModified) res.setHeader('Last-Modified', asset.lastModified.toUTCString())
                if (asset.contentType) res.setHeader('Content-Type', asset.contentType)
                if (asset.cacheControl) res.setHeader('Cache-Control', asset.cacheControl)
                if (asset.etag) res.setHeader('ETag', asset.etag)
                if (req.method === 'HEAD') { asset.body.destroy(); return res.end() }
                asset.body.on('error', () => res.destroy())
                res.on('close', () => asset.body.destroy())
                return asset.body.pipe(res)
            }
            if (!runtime?.endpointUrl || !runtime.region || !validWebEndpoint(runtime.endpointUrl, runtime.region) ||
                !/^dd-[a-z0-9-]+-web$/.test(runtime.functionName || '')) return res.status(503).send('Web Function is not configured')
            await deps.forward(runtime, req, res)
        } catch (error: any) {
            if (res.headersSent) return res.destroy()
            const upstream = error.$metadata?.httpStatusCode
            if (upstream === 304) {
                if (req.headers['if-none-match']) res.setHeader('ETag', error.$response?.headers?.etag || req.headers['if-none-match'])
                return res.status(304).end()
            }
            if (upstream === 416) return res.status(416).send('Range not satisfiable')
            if (missing(error)) return res.status(404).send('Not found')
            console.error('Deployment routing failed:', error.name || 'Error')
            return refuse(req, res, 502, 'Temporarily unavailable', 'Deployment is temporarily unavailable')
        }
    })
    return app
}
