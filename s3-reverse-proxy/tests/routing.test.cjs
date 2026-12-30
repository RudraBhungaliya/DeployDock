const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { Readable } = require('node:stream')
const { createApp, parseAddress } = require('../dist/app')
const { viewerHeaders } = require('../dist/web-function')

const runtime = { target: 'nextjs-web', region: 'ap-south-1', functionName: 'dd-demo-deployment-web', endpointUrl: 'https://abcd.b7t.lambda-web.ap-south-1.on.aws', staticPrefixes: ['/_next/static/'] }
function setup(t, overrides = {}) {
  const calls = { assets: [], forwards: [] }
  const deps = {
    baseDomain: 'deploydock.dev',
    resolve: async () => ({ slug: 'demo', deploymentId: 'deployment', runtime }),
    asset: async key => { calls.assets.push(key); return { body: Readable.from('static-ok'), contentType: 'text/plain', cacheControl: 'public, max-age=31536000, immutable' } },
    forward: async (runtime, req, res) => {
      const body = []; for await (const chunk of req) body.push(chunk)
      calls.forwards.push({ runtime, url: req.originalUrl, headers: viewerHeaders(req, new URL(runtime.endpointUrl).hostname), body: Buffer.concat(body) })
      res.setHeader('set-cookie', ['one=1; Path=/', 'two=2; Path=/']); res.end('runtime-ok')
    }, ...overrides
  }
  const server = createApp(deps).listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => server.close(resolve)))
  async function request(path, options = {}) {
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve))
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method: options.method || 'GET', headers: { host: 'demo.deploydock.dev', ...options.headers } }, res => {
        const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      }); req.on('error', reject); req.end(options.body)
    })
  }
  return { request, calls }
}
test('Next pages, APIs, RSC, images and public files reach one native HTTP server', async t => {
  const { request, calls } = setup(t)
  for (const path of ['/', '/api/items?value=a%20b&value=c', '/_next/data/build/page.json', '/_next/image?url=%2Fphoto.png&w=64&q=75', '/public.txt']) assert.equal((await request(path)).body.toString(), 'runtime-ok')
  assert.equal(calls.assets.length, 0)
  assert.equal(calls.forwards[1].url, '/api/items?value=a%20b&value=c')
})
test('POST streams original bytes and safely forwards viewer auth, cookies and action origin', async t => {
  const { request, calls } = setup(t)
  const body = Buffer.from('body 🌏 & data')
  const res = await request('/api/echo', { method: 'POST', body, headers: { authorization: 'Bearer viewer', 'x-deploydock-authorization': 'spoofed', origin: 'https://demo.deploydock.dev', 'x-forwarded-proto': 'https', cookie: 'session=1; app=2', 'x-amz-security-token': 'spoofed' } })
  assert.deepEqual(calls.forwards[0].body, body)
  const headers = calls.forwards[0].headers
  assert.equal(headers['x-deploydock-authorization'], 'Bearer viewer')
  assert.equal(headers.authorization, undefined)
  assert.equal(headers['x-amz-security-token'], undefined)
  assert.equal(headers['x-forwarded-host'], 'demo.deploydock.dev')
  assert.equal(headers.origin, 'https://demo.deploydock.dev')
  assert.equal(headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD')
  assert.equal(res.headers['set-cookie'].length, 2)
})
test('only immutable Next assets go to private S3 and missing assets never become HTML', async t => {
  const { request, calls } = setup(t, { asset: async key => { calls.assets.push(key); throw Object.assign(new Error(), { name: 'NoSuchKey' }) } })
  assert.equal((await request('/_next/static/missing.js', { headers: { accept: 'text/html' } })).status, 404)
  assert.deepEqual(calls.assets, ['__outputs/demo/deployment/_next/static/missing.js'])
  assert.equal(calls.forwards.length, 0)
})
test('static SPAs use S3 fallback; a Node plus SPA project keeps /api on its Web Function', async t => {
  const combined = { ...runtime, target: 'nodejs-web', staticPrefixes: ['/'] }
  const { request, calls } = setup(t, { resolve: async () => ({ slug: 'demo', deploymentId: 'deployment', runtime: combined }) })
  assert.equal((await request('/')).body.toString(), 'static-ok')
  assert.equal((await request('/api/hello')).body.toString(), 'runtime-ok')
  assert.equal(calls.forwards.length, 1)
})
test('backend-only Node projects route every method and path to their HTTP server', async t => {
  const { request, calls } = setup(t, { resolve: async () => ({ slug: 'demo', deploymentId: 'deployment', runtime: { ...runtime, target: 'nodejs-web', staticPrefixes: [] } }) })
  await request('/hello'); await request('/hello', { method: 'DELETE' })
  assert.equal(calls.forwards.length, 2); assert.equal(calls.assets.length, 0)
})

test('static generated pages resolve HTML files and directory indexes before SPA fallback', async t => {
  const files = new Map([
    ['__outputs/demo/deployment/index.html', 'home'],
    ['__outputs/demo/deployment/about/index.html', 'about'],
    ['__outputs/demo/deployment/contact.html', 'contact']
  ])
  const { request, calls } = setup(t, {
    resolve: async () => ({ slug: 'demo', deploymentId: 'deployment', runtime: { target: 'static' } }),
    asset: async key => {
      calls.assets.push(key)
      if (!files.has(key)) throw Object.assign(new Error(), { name: 'NoSuchKey' })
      return { body: Readable.from(files.get(key)), contentType: 'text/html' }
    }
  })
  for (const path of ['/about', '/about/']) assert.equal((await request(path)).body.toString(), 'about')
  assert.equal((await request('/contact')).body.toString(), 'contact')
  assert.equal((await request('/client/settings', { headers: { accept: 'text/html' } })).body.toString(), 'home')
  assert.equal((await request('/missing.js')).status, 404)
  assert.equal(calls.forwards.length, 0)
})
test('routing refuses arbitrary origins, malformed paths and internal health routes', async t => {
  const { request, calls } = setup(t, { resolve: async () => ({ slug: 'demo', deploymentId: 'deployment', runtime: { ...runtime, endpointUrl: 'https://attacker.on.aws' } }) })
  assert.equal((await request('/api/hello')).status, 503)
  assert.equal((await request('/%2e%2e/private')).status, 400)
  assert.equal((await request('/%zz')).status, 400)
  assert.equal((await request('/.deploydock/health')).status, 404)
  assert.equal(calls.forwards.length, 0)
})

const staticSite = files => ({
  resolve: async () => ({ slug: 'demo', deploymentId: 'deployment', runtime: { target: 'static' } }),
  asset: async (key, conditions = {}) => {
    const body = files[key.replace('__outputs/demo/deployment', '')]
    if (body === undefined) throw Object.assign(new Error(), { name: 'NoSuchKey' })
    if (conditions.ifNoneMatch === '"v1"') throw Object.assign(new Error(), { name: '304', $metadata: { httpStatusCode: 304 } })
    if (conditions.range === 'bytes=900-') throw Object.assign(new Error(), { name: 'InvalidRange', $metadata: { httpStatusCode: 416 } })
    if (conditions.range) return { body: Readable.from(body.slice(0, 2)), contentLength: 2, contentRange: `bytes 0-1/${body.length}`, etag: '"v1"' }
    return { body: Readable.from(body), contentLength: Buffer.byteLength(body), etag: '"v1"', contentType: 'text/html' }
  }
})
test('unchanged files answer 304 and media players can request byte ranges', async t => {
  const { request } = setup(t, staticSite({ '/index.html': 'home', '/clip.mp4': 'movie' }))
  const page = await request('/')
  assert.equal(page.headers.etag, '"v1"'); assert.equal(page.headers['content-length'], '4'); assert.equal(page.headers['x-content-type-options'], 'nosniff')
  const cached = await request('/', { headers: { 'if-none-match': '"v1"' } })
  assert.equal(cached.status, 304); assert.equal(cached.body.length, 0); assert.equal(cached.headers.etag, '"v1"')
  const part = await request('/clip.mp4', { headers: { range: 'bytes=0-1' } })
  assert.equal(part.status, 206); assert.equal(part.headers['content-range'], 'bytes 0-1/5'); assert.equal(part.body.toString(), 'mo')
  assert.equal((await request('/clip.mp4', { headers: { range: 'bytes=900-' } })).status, 416)
  const head = await request('/clip.mp4', { method: 'HEAD' })
  assert.equal(head.headers['content-length'], '5'); assert.equal(head.body.length, 0)
})
test('a site with its own 404 page returns it instead of the homepage', async t => {
  const { request } = setup(t, staticSite({ '/index.html': 'home', '/404.html': 'lost' }))
  const page = await request('/unknown', { headers: { accept: 'text/html' } })
  assert.equal(page.status, 404); assert.equal(page.body.toString(), 'lost')
})
test('the health check is answered only for the container itself', async t => {
  const { request } = setup(t, { ready: () => false })
  assert.equal((await request('/healthz', { headers: { host: '127.0.0.1' } })).status, 503)
  assert.equal((await request('/healthz')).body.toString(), 'runtime-ok')
})
test('live routes are cached briefly, shared between requests and kept through a database outage', async () => {
  const { cachedResolver } = require('../dist/route-cache')
  const demo = { project: 'demo' }
  let time = 0, calls = 0, result = { slug: 'demo', deploymentId: 'one' }
  const resolve = cachedResolver(async () => { calls++; if (result instanceof Error) throw result; return result }, { freshMs: 100, staleMs: 1000, now: () => time })
  await Promise.all([resolve(demo), resolve(demo)]); await resolve(demo); assert.equal(calls, 1)
  time = 150; result = { slug: 'demo', deploymentId: 'two' }; assert.equal((await resolve(demo)).deploymentId, 'two')
  time = 300; result = new Error('database down'); assert.equal((await resolve(demo)).deploymentId, 'two')
  await assert.rejects(resolve({ project: 'unknown' }), /database down/)
  time = 5000; await assert.rejects(resolve(demo), /database down/)
  result = null; assert.equal(await resolve(demo), null)
  result = { slug: 'demo', deploymentId: 'three' }; assert.equal((await resolve(demo)).deploymentId, 'three', 'A missing route must not be cached')
})
test('hostnames select a project, one deployment or a custom domain, and nothing else', async t => {
  const parse = host => parseAddress(host, 'deploydock.dev')
  assert.deepEqual(parse('Demo.deploydock.dev.'), { project: 'demo' }); assert.deepEqual(parse('demo.localhost'), { project: 'demo' })
  assert.deepEqual(parse(`d-${'a'.repeat(20)}.deploydock.dev`), { preview: 'a'.repeat(20) })
  // Another site's hostname must never be read as a project name.
  assert.deepEqual(parse('demo.shop.com'), { domain: 'demo.shop.com' }); assert.deepEqual(parse('demo.notdeploydock.dev'), { domain: 'demo.notdeploydock.dev' })
  for (const host of ['', 'deploydock.dev', 'a.demo.deploydock.dev', 'demo', '10.0.0.1', '_x.shop.com']) assert.equal(parse(host), null, host)
  const { request, calls } = setup(t, { ...staticSite({ '/index.html': 'home' }), })
  const preview = await request('/', { headers: { host: `d-${'a'.repeat(20)}.deploydock.dev` } })
  assert.equal(preview.body.toString(), 'home'); assert.equal(preview.headers['x-robots-tag'], 'noindex')
  assert.equal((await request('/', { headers: { host: 'www.shop.com' } })).headers['x-robots-tag'], undefined)
  assert.equal((await request('/', { headers: { host: '10.0.0.1' } })).status, 404)
  assert.equal(calls.forwards.length, 0)
})
