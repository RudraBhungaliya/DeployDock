// Runs the platform as separate processes and follows two deployments through it:
//
//   outbox -> Kafka -> deployment worker -> RunTask -> Go build worker
//     -> S3 + Redis -> callback -> verified promotion -> edge proxy
//
// Kafka, MongoDB, Redis and every DeployDock service are real. Only the AWS APIs
// (S3 and ECS) are local fixtures. The source is a small public GitHub repository,
// so this needs network access but no AWS or GitHub credentials.
//
// Requires KAFKA_BROKERS, MONGO_TEST_URL (no database name), REDIS_TEST_URL and
// BUILD_SERVER_BINARY. Build the Node.js services first.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const net = require('node:net')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')
const { createRequire } = require('node:module')

const root = path.resolve(__dirname, '../..')
const apiRequire = createRequire(path.join(root, 'api-server/package.json'))
const clientRequire = createRequire(path.join(root, 'client/package.json'))
const required = ['KAFKA_BROKERS', 'MONGO_TEST_URL', 'REDIS_TEST_URL', 'BUILD_SERVER_BINARY']
const missing = required.filter(name => !process.env[name])
const source = { url: 'https://github.com/octocat/Spoon-Knife.git', id: 1300192, commit: 'd0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9' }

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const freePort = () => new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) }) })
const readBody = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks) }
function decodeChunks(raw, encoding = '') {
  if (!encoding.includes('aws-chunked')) return raw
  const parts = []
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf('\r\n', offset), size = parseInt(raw.subarray(offset, end).toString(), 16)
    if (!size) break
    parts.push(raw.subarray(end + 2, end + 2 + size)); offset = end + 2 + size + 2
  }
  return Buffer.concat(parts)
}

test('a deployment goes live, and a failed one leaves it live', { skip: missing.length ? `set ${missing.join(', ')}` : false, timeout: 90000 }, async t => {
  const mongoose = apiRequire('mongoose'), jwt = apiRequire('jsonwebtoken')
  const { io } = clientRequire('socket.io-client')
  const slug = `e2e-${process.pid}`, secret = 'e2e-session-secret'
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'deploydock-e2e-'))
  const [apiPort, logsPort, proxyPort] = [await freePort(), await freePort(), await freePort()]
  const api = `http://127.0.0.1:${apiPort}`
  const children = [], output = {}, objects = new Map(), tasks = []

  function start(name, command, args, cwd, env) {
    const child = spawn(command, args, { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    output[name] = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output[name] = (output[name] + data).slice(-6000) })
    children.push(child)
    return child
  }
  async function until(check, label) {
    for (const deadline = Date.now() + 40000; Date.now() < deadline; await wait(200)) { const value = await check(); if (value) return value }
    throw new Error(`${label}\n${Object.entries(output).map(([name, text]) => `--- ${name}\n${text}`).join('\n')}`)
  }

  const s3 = http.createServer(async (req, res) => {
    const key = decodeURIComponent(req.url.split('?')[0]).replace('/e2e-assets/', '')
    if (req.method === 'PUT') { objects.set(key, { body: decodeChunks(await readBody(req), req.headers['content-encoding']), type: req.headers['content-type'] }); return res.writeHead(200, { ETag: '"e2e"' }).end() }
    const object = objects.get(key)
    if (!object) return res.writeHead(404, { 'Content-Type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>')
    res.writeHead(200, { 'Content-Type': object.type, 'Content-Length': object.body.length }).end(object.body)
  }).listen(0, '127.0.0.1')
  const ecs = http.createServer(async (req, res) => {
    const action = String(req.headers['x-amz-target']).split('.').pop(), body = JSON.parse(await readBody(req))
    res.setHeader('Content-Type', 'application/x-amz-json-1.1')
    if (action !== 'RunTask') return res.end(JSON.stringify({ taskArns: [], tasks: [] }))
    const settings = Object.fromEntries(body.overrides.containerOverrides[0].environment.map(({ name, value }) => [name, value]))
    tasks.push(settings)
    res.end(JSON.stringify({ tasks: [{ taskArn: `arn:aws:ecs:ap-south-1:000000000000:task/e2e/${tasks.length}` }] }))
    // The Go worker redeems this only over HTTPS, so check it here and let the
    // worker clone the public repository directly.
    const redeem = () => fetch(`${api}/build-source/${settings.DEPLOYMENT_ID}`, { method: 'POST', headers: { Authorization: `Bearer ${settings.SOURCE_AUTHORIZATION}` } })
    const first = await redeem(), second = await redeem()
    settings.redeemed = [first.status, second.status]
    const { SOURCE_AUTHORIZATION, SOURCE_CREDENTIAL_URL, redeemed, ...env } = settings
    start(`build-${tasks.length}`, process.env.BUILD_SERVER_BINARY, [], work, { ...env, BUILD_WORK_DIR: path.join(work, 'build'), AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test',
      AWS_ENDPOINT: `http://127.0.0.1:${s3.address().port}`, GIT_CONFIG_GLOBAL: '/dev/null' })
  }).listen(0, '127.0.0.1')
  await Promise.all([s3, ecs].map(server => server.listening || new Promise(resolve => server.once('listening', resolve))))

  const database = `${process.env.MONGO_TEST_URL}/deploydock_e2e_${process.pid}`
  const db = await mongoose.createConnection(database).asPromise()
  let socket
  t.after(async () => {
    socket?.disconnect()
    // Stop the way Compose does. A killed worker stays in the Kafka consumer group
    // until its session expires, which delays the next worker by up to a minute.
    await Promise.all(children.filter(child => child.exitCode === null && child.signalCode === null).map(child => new Promise(resolve => {
      const force = setTimeout(() => child.kill('SIGKILL'), 10000)
      child.once('exit', () => { clearTimeout(force); resolve() }); child.kill('SIGTERM')
    })))
    await db.dropDatabase(); await db.close(); s3.close(); ecs.close(); s3.closeAllConnections(); ecs.closeAllConnections()
    fs.rmSync(work, { recursive: true, force: true })
  })

  const shared = { MONGODB_URI: database, JWT_SECRET: secret, WORKER_API_TOKEN: 'e'.repeat(40), KAFKA_BROKERS: process.env.KAFKA_BROKERS, KAFKA_BUILD_TOPIC: `deploydock.e2e.${process.pid}`,
    BASE_DOMAIN: 'example.test', AWS_REGION: 'ap-south-1', AWS_BUCKET_NAME: 'e2e-assets', AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_ENDPOINT: `http://127.0.0.1:${s3.address().port}`,
    AWS_ECS_ENDPOINT: `http://127.0.0.1:${ecs.address().port}`, AWS_ECS_CLUSTER: 'e2e', AWS_ECS_TASK_DEFINITION: 'e2e', AWS_ECS_SUBNETS: 'subnet-e2e', AWS_ECS_SECURITY_GROUPS: 'sg-e2e',
    REDIS_URL: process.env.REDIS_TEST_URL, BUILD_REDIS_URL: process.env.REDIS_TEST_URL, INTERNAL_API_URL: api, BUILD_CALLBACK_BASE_URL: api, GITHUB_DEPLOYMENTS_ENABLED: 'false', ENCRYPTION_KEY: 'ab'.repeat(32) }
  const service = name => path.join(root, name)
  start('api', process.execPath, ['dist/api.js'], service('api-server'), { ...shared, PORT: String(apiPort) })
  await until(() => output.api.includes('API Server running'), 'API did not start')
  start('worker', process.execPath, ['dist/worker.js'], service('api-server'), shared)
  start('logs-service', process.execPath, ['dist/index.js'], service('logs-service'), { ...shared, SOCKET_PORT: String(logsPort) })
  start('s3-reverse-proxy', process.execPath, ['dist/index.js'], service('s3-reverse-proxy'), { ...shared, PORT: String(proxyPort) })
  await until(() => output['s3-reverse-proxy'].includes('listening') && output['logs-service'].includes('connected to MongoDB'), 'Services did not start')

  const userId = new mongoose.Types.ObjectId(), projectId = new mongoose.Types.ObjectId(), now = new Date()
  const projects = db.collection('projects'), deployments = db.collection('deployments')
  await projects.insertOne({ _id: projectId, slug, userId, gitUrl: source.url, branch: 'main', sourceDir: '', deploymentTarget: 'static', githubRepositoryId: source.id, autoDeploy: false, envVars: { E2E_SETTING: 'private-setting' }, createdAt: now, updatedAt: now })
  const queue = async () => {
    const id = new mongoose.Types.ObjectId()
    await deployments.insertOne({ _id: id, projectId, status: 'PENDING', commitHash: source.commit, trigger: 'manual', previewKey: id.toString().slice(-20), createdAt: new Date(), updatedAt: new Date() })
    return id
  }
  const finished = id => until(async () => { const value = await deployments.findOne({ _id: id }); return ['SUCCESS', 'FAILED'].includes(value.status) && value }, 'Deployment did not finish')
  const visit = (host = `${slug}.example.test`) => new Promise((resolve, reject) => http.get({ port: proxyPort, host: '127.0.0.1', headers: { Host: host, Accept: 'text/html' } }, async res => resolve({ status: res.statusCode, body: (await readBody(res)).toString() })).on('error', reject))

  assert.equal((await visit()).status, 404)

  const first = await queue()
  const session = jwt.sign({ userId: userId.toString(), email: 'e2e@example.invalid', username: 'e2e' }, secret)
  const logs = []
  socket = io(`http://127.0.0.1:${logsPort}`, { transports: ['websocket'], auth: { token: session } })
  socket.on('history', entries => logs.push(...entries)); socket.on('message', entry => logs.push(entry))
  socket.on('connect', () => socket.emit('subscribe', `logs:${slug}:${first}`))
  const live = await finished(first)
  assert.equal(live.status, 'SUCCESS', live.failureReason)
  assert.deepEqual(tasks[0].redeemed, [200, 401], 'Clone authorization must work exactly once')
  assert.deepEqual(JSON.parse(tasks[0].USER_ENV_VARS), { E2E_SETTING: 'private-setting' })
  assert.ok(!JSON.stringify(await deployments.findOne({ _id: first })).includes('private-setting'), 'A stored deployment exposed a setting')
  assert.ok(!('AWS_SECRET_ACCESS_KEY' in tasks[0]), 'Platform credentials reached the build task')
  await until(() => logs.some(entry => entry.includes('SUCCESS')), 'Build logs did not reach the dashboard client')
  await until(async () => String((await projects.findOne({ _id: projectId })).currentDeployment) === String(first), 'Verified build was not promoted')
  const page = await visit()
  assert.equal(page.status, 200); assert.match(page.body, /Fork me/i)
  // The same build answers on its own address and on a verified custom domain.
  const domains = db.collection('domains'), previewHost = `d-${first.toString().slice(-20)}.example.test`
  assert.deepEqual(await visit(previewHost), page)
  await domains.insertOne({ name: `${slug}.customer.test`, projectId, token: 'fixture' })
  assert.equal((await visit(`${slug}.customer.test`)).status, 404)
  await domains.updateOne({ projectId }, { $set: { verifiedAt: new Date() } })
  assert.deepEqual(await visit(`${slug}.customer.test`), page)

  const history = await fetch(`${api}/projects/${slug}/deployments/${first}/logs`, { headers: { Authorization: `Bearer ${session}` } })
  assert.match((await history.json()).logs, /SUCCESS/)

  await projects.updateOne({ _id: projectId }, { $set: { outputDir: 'missing-folder' } })
  const second = await queue()
  assert.equal((await finished(second)).status, 'FAILED')
  assert.equal(String((await projects.findOne({ _id: projectId })).currentDeployment), String(first))
  assert.deepEqual(await visit(), page)
})
