// Starts the real service. Requires MONGO_TEST_URL (no database name) and REDIS_TEST_URL.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const path = require('node:path')
const { spawn } = require('node:child_process')
const mongoose = require('mongoose')
const jwt = require('jsonwebtoken')
const Redis = require('ioredis')
const { io } = require('socket.io-client')

const missing = ['MONGO_TEST_URL', 'REDIS_TEST_URL'].filter(name => !process.env[name])
const secret = 'logs-service-test'
const freePort = () => new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) }) })

test('owners replay and follow a build; everyone else is refused; shutdown is clean', { skip: missing.length ? `set ${missing.join(', ')}` : false, timeout: 30000 }, async t => {
  const database = `${process.env.MONGO_TEST_URL}/deploydock_logs_${process.pid}`
  const db = await mongoose.createConnection(database).asPromise(), redis = new Redis(process.env.REDIS_TEST_URL)
  const port = await freePort(), sockets = []
  const child = spawn(process.execPath, ['dist/index.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore',
    env: { PATH: process.env.PATH, MONGODB_URI: database, REDIS_URL: process.env.REDIS_TEST_URL, JWT_SECRET: secret, SOCKET_PORT: String(port) } })
  const exited = new Promise(resolve => child.once('exit', resolve))
  const owner = new mongoose.Types.ObjectId(), projectId = new mongoose.Types.ObjectId(), deploymentId = new mongoose.Types.ObjectId()
  const slug = `logs-${process.pid}`, channel = `logs:${slug}:${deploymentId}`, historyKey = `logs:history:${slug}:${deploymentId}`
  t.after(async () => { sockets.forEach(socket => socket.disconnect()); child.kill('SIGKILL'); await redis.del(historyKey); redis.disconnect(); await db.dropDatabase(); await db.close() })
  await db.collection('projects').insertOne({ _id: projectId, slug, userId: owner })
  await db.collection('deployments').insertOne({ _id: deploymentId, projectId, createdAt: new Date() })
  await redis.rpush(historyKey, 'earlier line')

  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break } catch { /* starting */ }
    assert.ok(attempt < 100, 'The service did not become ready'); await new Promise(resolve => setTimeout(resolve, 100))
  }
  const connect = token => { const socket = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], auth: { token }, reconnection: false }); sockets.push(socket); return socket }
  const event = (socket, name) => new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(`No ${name} event`)), 5000); socket.once(name, value => { clearTimeout(timer); resolve(value) }) })
  const session = (userId, key = secret) => jwt.sign({ userId: String(userId) }, key)

  assert.match((await event(connect(session(owner, 'another-secret')), 'connect_error')).message, /Invalid token/)
  assert.match((await event(connect(undefined), 'connect_error')).message, /required/)

  const follower = connect(session(owner)); await event(follower, 'connect')
  const history = event(follower, 'history'), subscribed = event(follower, 'subscribed')
  follower.emit('subscribe', channel)
  assert.deepEqual(await history, ['earlier line']); await subscribed
  const message = event(follower, 'message'); await redis.publish(channel, 'live line'); assert.equal(await message, 'live line')

  const stranger = connect(session(new mongoose.Types.ObjectId())); await event(stranger, 'connect')
  const received = []; stranger.on('message', value => received.push(value)); stranger.on('history', value => received.push(value))
  for (const [name, expected] of [[channel, /Unauthorized/], ['logs:*', /Invalid/], [`logs:unknown:${deploymentId}`, /not found/]]) {
    const refused = event(stranger, 'error'); stranger.emit('subscribe', name); assert.match(await refused, expected)
  }
  await redis.publish(channel, 'private line'); await new Promise(resolve => setTimeout(resolve, 200)); assert.deepEqual(received, [])

  const closed = event(follower, 'disconnect'); child.kill('SIGTERM'); await closed
  assert.equal(await exited, 0)
})
