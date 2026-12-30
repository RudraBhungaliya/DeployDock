// Runs the project API against a real MongoDB. S3, ECS and Lambda are replaced
// by in-memory versions. Set MONGO_TEST_URL without a database name.
process.env.JWT_SECRET ||= 'test-secret'
const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const url = process.env.MONGO_TEST_URL
const options = { skip: url ? false : 'set MONGO_TEST_URL' }

const mongoose = require('mongoose')
const { S3Client } = require('@aws-sdk/client-s3')
const { ECSClient } = require('@aws-sdk/client-ecs')
const { LambdaWebClient } = require('@aws-sdk/client-lambda-web')
const { createApp } = require('../dist/app')
const { signToken } = require('../dist/modules/auth/session-token')
const { Project } = require('../dist/modules/projects/project.model')
const { Deployment } = require('../dist/modules/deployments/deployment.model')
const { Domain } = require('../dist/modules/domains/domain.model')
const { GitHubDelivery, GitHubInstallation } = require('../dist/modules/github/github-connection.model')
const { processDelivery } = require('../dist/modules/github/github-events')
const { reportStates } = require('../dist/modules/github/github-deployments')
const github = require('../dist/modules/github/github-app')
const dns = require('node:dns/promises')
const { publishResult, webFunctionName } = require('../dist/modules/deployments/deployment-result')
const { stopPendingBuilds } = require('../dist/modules/deployments/cancellation')
const { removeDeletedProjects, pruneOldDeployments } = require('../dist/modules/deployments/cleanup')
const { triggerBuildTask } = require('../dist/modules/builds/build-task')
const { sealStoredSecrets } = require('../dist/database/seal-stored-secrets')
const { s3Client } = require('../dist/storage/artifact-store')

const userId = 'a'.repeat(24), otherId = 'b'.repeat(24)
const objects = new Map(), functions = new Set()
let ecs, server, stopped, original
const failure = name => Object.assign(new Error(name), { name })

before(async () => {
  if (!url) return
  await mongoose.connect(`${url}/deploydock_lifecycle_${process.pid}`)
  await Promise.all([Project.init(), Deployment.init(), Domain.init()])
  original = [S3Client, ECSClient, LambdaWebClient].map(client => [client, client.prototype.send])
  S3Client.prototype.send = async ({ constructor, input }) => {
    if (constructor.name === 'ListObjectsV2Command') return { Contents: [...objects.keys()].filter(key => key.startsWith(input.Prefix)).slice(0, 2).map(Key => ({ Key })) }
    if (constructor.name === 'DeleteObjectsCommand') { for (const { Key } of input.Delete.Objects) objects.delete(Key); return {} }
    if (!objects.has(input.Key)) throw failure('NoSuchKey')
    return { Body: { transformToString: async () => objects.get(input.Key) } }
  }
  ECSClient.prototype.send = async command => ecs(command.constructor.name, command.input)
  LambdaWebClient.prototype.send = async ({ input }) => { if (!functions.delete(input.functionName)) throw failure('ResourceNotFoundException') }
  Object.assign(process.env, { AWS_BUCKET_NAME: 'test', AWS_ECS_CLUSTER: 'test', AWS_ECS_TASK_DEFINITION: 'test', AWS_ECS_SUBNETS: 'subnet', AWS_ECS_SECURITY_GROUPS: 'sg', BUILD_REDIS_URL: 'redis://fixture' })
  server = createApp().listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
})
after(async () => {
  if (!url) return
  for (const [client, send] of original) client.prototype.send = send
  await new Promise(resolve => server.close(resolve))
  await mongoose.connection.dropDatabase(); await mongoose.disconnect()
})
beforeEach(async () => {
  if (!url) return
  objects.clear(); functions.clear(); stopped = []
  delete process.env.ENCRYPTION_KEY; delete process.env.DEPLOYMENT_RETENTION
  process.env.BASE_DOMAIN = 'example.test'; process.env.CUSTOM_DOMAIN_TARGET = 'sites.example.test'
  ecs = (name, input) => { if (name === 'StopTaskCommand') stopped.push(input.task); return { taskArns: [] } }
  await Promise.all([Project, Deployment, Domain, GitHubDelivery, GitHubInstallation].map(model => model.deleteMany({})))
})

async function call(method, path, body, user = userId) {
  const token = signToken({ userId: user, email: 'a@example.invalid', username: 'a' })
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}
const project = (slug = 'demo', fields = {}) => Project.create({ slug, gitUrl: 'https://github.com/owner/repo.git', userId, ...fields })
async function build(owner, status = 'SUCCESS', fields = {}) {
  const deployment = await Deployment.create({ projectId: owner._id, status, commitHash: 'c'.repeat(40), ...fields })
  const id = deployment._id.toString()
  if (status === 'SUCCESS') {
    const functionName = webFunctionName(owner.slug, id)
    deployment.runtime = { version: 2, projectId: owner.slug, deploymentId: id, target: 'nodejs-web', assetPrefix: `__outputs/${owner.slug}/${id}`, region: 'ap-south-1', functionName, endpointUrl: 'https://abcd.b7t.lambda-web.ap-south-1.on.aws' }
    await deployment.save(); functions.add(functionName)
    objects.set(`__deployments/${owner.slug}/${id}/result.json`, JSON.stringify({ status: 'SUCCESS', manifest: deployment.runtime }))
    for (const name of ['index.html', 'a.js', 'b.js']) objects.set(`__outputs/${owner.slug}/${id}/${name}`, name)
    objects.set(`__logs/${owner.slug}/${id}/build.log`, 'log')
  }
  await Project.updateOne({ _id: owner._id }, { $set: { latestDeployment: deployment._id, ...(status === 'SUCCESS' ? { currentDeployment: deployment._id } : {}) } })
  return deployment
}
const live = async owner => String((await Project.findById(owner._id)).currentDeployment)

test('settings are validated, saved for the next build and invisible to other accounts', options, async () => {
  await project()
  const saved = await call('PATCH', '/projects/demo', { buildCommand: ' npm run build ', outputDir: 'dist', sourceDir: 'apps/web', branch: 'next', watchPaths: ['shared', ''] })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.project.buildCommand, 'npm run build'); assert.deepEqual(saved.body.project.watchPaths, ['shared'])
  assert.equal((await call('PATCH', '/projects/demo', { buildCommand: '' })).body.project.buildCommand, '')
  for (const invalid of [{}, { sourceDir: '../etc' }, { deploymentTarget: 'docker' }, { buildCommand: 'a\nb' }, { branch: '' }, { userId: otherId }]) assert.equal((await call('PATCH', '/projects/demo', invalid)).status, 400, JSON.stringify(invalid))
  assert.equal(String((await Project.findOne({ slug: 'demo' })).userId), userId)
  const requests = [['PATCH', '/projects/demo', { branch: 'x' }], ['PATCH', '/projects/demo/env', { set: { A: '1' } }], ['DELETE', '/projects/demo', { confirm: 'demo' }], ['GET', '/projects/demo']]
  for (const [method, path, body] of requests) assert.equal((await call(method, path, body, otherId)).status, 404, path)
})

test('environment values are encrypted at rest, merged by name and never returned', options, async () => {
  const demo = await project('demo', { envVars: { KEEP: 'old-secret' } })
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
  await sealStoredSecrets()
  assert.deepEqual((await call('PATCH', '/projects/demo/env', { set: { TOKEN: 'new-secret', TEMP: 'x' } })).body, { envKeys: ['KEEP', 'TEMP', 'TOKEN'] })
  assert.deepEqual((await call('PATCH', '/projects/demo/env', { remove: ['TEMP'] })).body, { envKeys: ['KEEP', 'TOKEN'] })
  assert.ok(!JSON.stringify(await Project.collection.findOne({ _id: demo._id })).includes('secret'))
  for (const path of ['/projects', '/projects/demo']) assert.ok(!JSON.stringify((await call('GET', path)).body).includes('enc:v1'), path)
  for (const invalid of [{}, { set: { AWS_KEY: 'x' } }, { set: { BIG: 'x'.repeat(7000) } }, { remove: ['a.b'] }]) assert.equal((await call('PATCH', '/projects/demo/env', invalid)).status, 400)
  // The build still receives the readable values, and the saved launch request does not expose them.
  const deployment = await build(demo, 'PENDING')
  let launched, saved
  ecs = async (name, input) => {
    if (name === 'ListTasksCommand') return { taskArns: [] }
    launched = input; saved = await Deployment.collection.findOne({ _id: deployment._id })
    return { tasks: [{ taskArn: 'arn:task' }] }
  }
  await triggerBuildTask(await Project.findById(demo._id), deployment, 'authorization')
  const env = Object.fromEntries(launched.overrides.containerOverrides[0].environment.map(item => [item.name, item.value]))
  assert.deepEqual(JSON.parse(env.USER_ENV_VARS), { KEEP: 'old-secret', TOKEN: 'new-secret' })
  assert.ok(saved.dispatchRequest.sealed); assert.ok(!JSON.stringify(saved).includes('new-secret'))
  assert.equal((await Deployment.collection.findOne({ _id: deployment._id })).dispatchRequest, undefined)
})

test('cancelling stops the task, keeps the live site and hands over to an older running build', options, async () => {
  const demo = await project()
  const good = await build(demo), older = await build(demo, 'BUILDING', { taskArn: 'arn:older' }), newer = await build(demo, 'BUILDING', { taskArn: 'arn:newer' })
  const result = await call('POST', `/projects/demo/deployments/${newer._id}/cancel`)
  assert.equal(result.body.deployment.status, 'CANCELLED'); assert.deepEqual(stopped, ['arn:newer'])
  assert.equal(await live(demo), String(good._id))
  assert.equal(String((await Project.findById(demo._id)).latestDeployment), String(older._id))
  assert.equal((await call('POST', `/projects/demo/deployments/${newer._id}/cancel`)).status, 409)
  assert.equal((await call('POST', `/projects/demo/deployments/${good._id}/cancel`)).status, 409)
  // A result that arrives anyway must not revive it.
  const manifest = { ...good.runtime, deploymentId: String(newer._id), assetPrefix: `__outputs/demo/${newer._id}`, functionName: webFunctionName('demo', String(newer._id)) }
  objects.set(`__deployments/demo/${newer._id}/result.json`, JSON.stringify({ status: 'SUCCESS', manifest }))
  await publishResult(s3Client, demo, await Deployment.findById(newer._id))
  assert.equal((await Deployment.findById(newer._id)).status, 'CANCELLED'); assert.equal(await live(demo), String(good._id))
})

test('a task launched while its deployment was being cancelled is still stopped', options, async () => {
  const demo = await project(), deployment = await build(demo, 'PENDING')
  ecs = async (name, input) => {
    if (name === 'ListTasksCommand') return { taskArns: [] }
    if (name === 'StopTaskCommand') { stopped.push(input.task); return {} }
    assert.equal((await call('POST', `/projects/demo/deployments/${deployment._id}/cancel`)).status, 200)
    return { tasks: [{ taskArn: 'arn:late' }] }
  }
  await triggerBuildTask(demo, deployment, 'authorization')
  assert.equal((await Deployment.findById(deployment._id)).status, 'CANCELLED')
  await stopPendingBuilds()
  assert.deepEqual(stopped, ['arn:late'])
  assert.equal(await Deployment.countDocuments({ stopPending: true }), 0)
})

test('a failed stop request is retried until ECS accepts it', options, async () => {
  const demo = await project(), deployment = await build(demo, 'BUILDING', { taskArn: 'arn:task' })
  ecs = () => { throw failure('ServerException') }
  assert.equal((await call('POST', `/projects/demo/deployments/${deployment._id}/cancel`)).status, 200)
  assert.equal(await Deployment.countDocuments({ stopPending: true }), 1)
  ecs = () => { throw Object.assign(failure('InvalidParameterException'), { message: 'The referenced task was not found.' }) }
  await stopPendingBuilds()
  assert.equal(await Deployment.countDocuments({ stopPending: true }), 0)
})

test('rolling back moves traffic, pauses pushes and survives a repeated callback', options, async () => {
  const demo = await project('demo', { githubInstallationId: 1 })
  const first = await build(demo), second = await build(demo)
  const failed = await build(demo, 'FAILED')
  assert.equal((await call('POST', `/projects/demo/deployments/${failed._id}/promote`)).status, 409)
  assert.equal((await call('POST', `/projects/demo/deployments/${second._id}/promote`)).status, 409)
  const moved = await call('POST', `/projects/demo/deployments/${first._id}/promote`)
  assert.equal(moved.status, 200); assert.equal(moved.body.autoDeploy, false)
  assert.equal(await live(demo), String(first._id))
  // The completion route is public, so anyone can repeat the second build's callback.
  assert.equal((await call('POST', `/projects/demo/deployments/${second._id}/status`)).status, 200)
  assert.equal(await live(demo), String(first._id))
  await build(demo, 'BUILDING')
  assert.equal((await call('POST', `/projects/demo/deployments/${second._id}/promote`)).status, 409)
})

test('history is paged and an old deployment can be opened directly', options, async () => {
  const demo = await project(), ids = []
  for (let index = 0; index < 5; index++) ids.unshift(String((await build(demo, 'FAILED'))._id))
  const first = (await call('GET', '/projects/demo/deployments?limit=3')).body
  assert.deepEqual(first.deployments.map(item => item._id), ids.slice(0, 3))
  const second = (await call('GET', `/projects/demo/deployments?limit=3&before=${first.nextCursor}`)).body
  assert.deepEqual(second.deployments.map(item => item._id), ids.slice(3)); assert.equal(second.nextCursor, null)
  assert.equal((await call('GET', `/projects/demo/deployments/${ids[4]}`)).body.deployment._id, ids[4])
  assert.equal((await call('GET', '/projects/demo/deployments?before=x')).status, 400)
  assert.equal((await call('GET', '/projects')).body.projects[0].latest.status, 'FAILED')
})

test('deleting a project takes it offline, removes only its own resources and then frees the name', options, async () => {
  const demo = await project(), neighbour = await project('demo-two')
  await build(demo); const running = await build(demo, 'BUILDING', { taskArn: 'arn:running' })
  const kept = await build(neighbour)
  assert.equal((await call('DELETE', '/projects/demo', { confirm: 'wrong' })).status, 400)
  assert.equal((await call('DELETE', '/projects/demo', { confirm: 'demo' })).status, 202)
  assert.equal((await call('GET', '/projects/demo')).status, 404)
  assert.equal((await Project.findById(demo._id)).currentDeployment, undefined); assert.deepEqual(stopped, ['arn:running'])
  assert.equal((await Deployment.findById(running._id)).status, 'CANCELLED')
  assert.equal((await call('GET', '/projects/check-name?name=demo')).body.available, false)
  await removeDeletedProjects()
  assert.ok(await Project.findById(demo._id), 'Cleanup waits for the stopped task to exit')
  await Project.updateOne({ _id: demo._id }, { $set: { cleanupAt: new Date(0) } })
  await removeDeletedProjects()
  assert.equal(await Project.findById(demo._id), null); assert.equal(await Deployment.countDocuments({ projectId: demo._id }), 0)
  assert.ok([...objects.keys()].every(key => key.includes('/demo-two/'))); assert.equal(objects.size, 5)
  assert.deepEqual([...functions], [webFunctionName('demo-two', String(kept._id))])
  assert.equal((await call('GET', '/projects/check-name?name=demo')).body.available, true)
})

test('retention removes old files but never the live or rolled-back deployment, and is off by default', options, async () => {
  const demo = await project()
  const [first, second, third, fourth] = [await build(demo), await build(demo), await build(demo), await build(demo)]
  await pruneOldDeployments()
  assert.equal(functions.size, 4)
  await call('POST', `/projects/demo/deployments/${first._id}/promote`)
  process.env.DEPLOYMENT_RETENTION = '1'
  await pruneOldDeployments()
  assert.deepEqual([...functions].sort(), [first, fourth].map(item => webFunctionName('demo', String(item._id))).sort())
  assert.ok(objects.has(`__logs/demo/${second._id}/build.log`)); assert.ok(!objects.has(`__outputs/demo/${second._id}/index.html`))
  assert.match((await call('POST', `/projects/demo/deployments/${third._id}/promote`)).body.error, /retention/)
})

test('a cancelled queued build does not promise a log that will never arrive', options, async () => {
  const demo = await project(), queued = await build(demo, 'PENDING'), running = await build(demo, 'BUILDING', { taskArn: 'arn:task' })
  for (const item of [queued, running]) await call('POST', `/projects/demo/deployments/${item._id}/cancel`)
  assert.equal((await call('GET', `/projects/demo/deployments/${queued._id}/logs`)).body.pending, undefined)
  assert.equal((await call('GET', `/projects/demo/deployments/${running._id}/logs`)).body.pending, true)
})

test('readiness follows the database', options, async () => {
  assert.deepEqual((await call('GET', '/ready')).body, { status: 'ready' })
})

const allowed = async name => (await fetch(`http://127.0.0.1:${server.address().port}/internal/domains?domain=${name}`)).status
test('a custom domain is served only for the account that proves it controls the DNS', options, async t => {
  const records = {}, lookup = dns.Resolver.prototype.resolveTxt
  t.after(() => { dns.Resolver.prototype.resolveTxt = lookup })
  dns.Resolver.prototype.resolveTxt = async name => { if (!records[name]) throw Object.assign(failure('ENOTFOUND'), { code: 'ENOTFOUND' }); return records[name] }
  await project(); await project('rival', { userId: otherId })
  for (const name of ['', 'localhost', '10.0.0.1', 'a b.com', '-x.com', 'http://x.com', 'demo.example.test', 'example.test', 'x'.repeat(250) + '.com']) {
    assert.equal((await call('POST', '/projects/demo/domains', { name })).status, 400, name)
  }
  // The rival asks first, which must not block or serve anything.
  const rival = (await call('POST', '/projects/rival/domains', { name: 'www.shop.com' }, otherId)).body.domain
  const mine = (await call('POST', '/projects/demo/domains', { name: 'WWW.Shop.com.' })).body.domain
  assert.equal(mine.name, 'www.shop.com'); assert.notEqual(mine.record.value, rival.record.value)
  assert.equal((await call('POST', '/projects/demo/domains', { name: 'www.shop.com' })).status, 409)
  assert.equal((await call('POST', '/projects/demo/domains/www.shop.com/verify')).status, 409)
  assert.equal(await allowed('www.shop.com'), 404)
  records[mine.record.name] = [['v=spf1'], [mine.record.value.slice(0, 20), mine.record.value.slice(20)]]
  assert.equal((await call('POST', '/projects/rival/domains/www.shop.com/verify', undefined, otherId)).status, 409)
  assert.ok((await call('POST', '/projects/demo/domains/www.shop.com/verify')).body.domain.verifiedAt)
  assert.equal(await allowed('www.shop.com'), 200); assert.equal(await allowed('other.shop.com'), 404)
  // When the domain changes hands, the new owner's record moves it.
  records[mine.record.name] = [[rival.record.value]]
  assert.equal((await call('POST', '/projects/rival/domains/www.shop.com/verify', undefined, otherId)).status, 200)
  assert.equal(await Domain.countDocuments({ name: 'www.shop.com', verifiedAt: { $type: 'date' } }), 1)
  assert.equal((await call('GET', '/projects/demo/domains')).body.domains[0].verifiedAt, null)
  assert.equal((await call('GET', '/projects/rival/domains')).status, 404)
  assert.equal((await call('DELETE', '/projects/rival', { confirm: 'rival' }, otherId)).status, 202)
  assert.equal(await allowed('www.shop.com'), 404)
  await removeDeletedProjects(); assert.equal(await Domain.countDocuments({}), 1)
  assert.equal((await call('DELETE', '/projects/demo/domains/www.shop.com')).status, 200)
  delete process.env.CUSTOM_DOMAIN_TARGET
  assert.equal((await call('POST', '/projects/demo/domains', { name: 'www.shop.com' })).status, 409)
})

test('branch previews build beside production, never go live by themselves and end with their branch', options, async t => {
  const saved = [github.installationToken, github.githubGet]
  t.after(() => { [github.installationToken, github.githubGet] = saved })
  let head
  github.installationToken = async () => 'fixture'
  github.githubGet = async path => { assert.match(path, /commits\/feature%2Fnew$/); return { sha: head, commit: { message: 'Work' } } }
  const demo = await project('demo', { githubInstallationId: 1, githubRepositoryId: 2, branch: 'main', autoDeploy: false })
  const production = await build(demo)
  const push = async (commit, extra) => { head = commit; await processDelivery({ _id: new mongoose.Types.ObjectId(), event: 'push', payload: { installationId: 1, repositoryId: 2, ref: 'refs/heads/feature/new', after: commit, ...extra } }) }
  const previews = () => Deployment.find({ trigger: 'preview' }).sort({ _id: 1 }).select('+githubReport')
  await push('1'.repeat(40)); assert.equal((await previews()).length, 0, 'Previews are off by default')
  assert.equal((await call('PATCH', '/projects/demo', { previewBranches: 'yes' })).status, 400)
  assert.equal((await call('PATCH', '/projects/demo', { previewBranches: true })).body.project.previewBranches, true)
  await push('1'.repeat(40)); await push('1'.repeat(40)); await push('2'.repeat(40))
  let [first, second] = await previews()
  assert.equal((await previews()).length, 2, 'A repeated delivery must not build twice')
  assert.deepEqual([first.status, second.status], ['CANCELLED', 'PENDING']); assert.equal(second.branch, 'feature/new')
  assert.match(second.previewKey, /^[a-f0-9]{20}$/); assert.equal(second.githubReport.siteUrl, `https://d-${second.previewKey}.example.test/`)
  await push('1'.repeat(40)); assert.equal((await previews()).length, 3, 'A cancelled commit can be built again')
  const third = (await previews())[2], id = String(third._id)
  // Neither finishing a preview nor cancelling production may promote it.
  const waiting = await build(demo, 'PENDING')
  assert.equal((await call('POST', `/projects/demo/deployments/${waiting._id}/cancel`)).status, 200)
  const manifest = { ...production.runtime, deploymentId: id, assetPrefix: `__outputs/demo/${id}`, functionName: webFunctionName('demo', id) }
  objects.set(`__deployments/demo/${id}/result.json`, JSON.stringify({ status: 'SUCCESS', manifest })); objects.set(`__outputs/demo/${id}/index.html`, 'x'); functions.add(manifest.functionName)
  assert.equal((await call('POST', `/projects/demo/deployments/${id}/status`)).body.status, 'SUCCESS')
  assert.equal(await live(demo), String(production._id))
  assert.deepEqual(reportStates(await Deployment.findById(id), await Project.findById(demo._id)).slice(-1), ['success'])
  await push('0'.repeat(40), { deleted: true })
  assert.ok((await Deployment.findById(id)).prunedAt); assert.equal((await Project.findById(demo._id)).autoDeploy, false)
  await pruneOldDeployments()
  assert.ok(!objects.has(`__outputs/demo/${id}/index.html`)); assert.ok(functions.has(production.runtime.functionName))
  assert.equal(functions.size, 1)
  await push('1'.repeat(40)); assert.equal((await previews()).length, 4, 'A recreated branch builds again')
})
