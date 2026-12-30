process.env.JWT_SECRET ||= 'test-secret'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createApp } = require('../dist/app')

test('only health, sign-in and signed or token-checked routes answer without a session', async t => {
  const server = createApp().listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
  t.after(() => server.close())
  const id = 'a'.repeat(24)
  const status = async (method, path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method })).status
  for (const [method, path] of [
    ['GET', '/projects'], ['POST', '/projects'], ['GET', '/projects/check-name?name=demo'], ['GET', '/projects/demo'],
    ['GET', '/projects/github/repos'], ['GET', '/projects/github/branches'], ['GET', '/projects/github/tree'], ['GET', '/projects/github/detect'],
    ['GET', '/projects/demo/deployments'], ['GET', `/projects/demo/deployments/${id}/logs`],
    ['POST', '/projects/demo/redeploy'], ['PATCH', '/projects/demo/automation'],
    ['PATCH', '/projects/demo'], ['DELETE', '/projects/demo'], ['PATCH', '/projects/demo/env'], ['GET', `/projects/demo/deployments/${id}`],
    ['POST', `/projects/demo/deployments/${id}/cancel`], ['POST', `/projects/demo/deployments/${id}/promote`],
    ['POST', `/internal/builds/${id}/source`], ['POST', `/build-source/${id}`]
  ]) assert.equal(await status(method, path), 401, `${method} ${path}`)
  assert.equal(await status('GET', '/health'), 200)
  assert.equal(await status('GET', '/ready'), 503, 'Readiness needs the database')
  // Build tasks have no session. This route trusts only the private S3 result.
  assert.equal(await status('POST', '/projects/demo/deployments/not-an-id/status'), 400)
  assert.equal(await status('POST', '/projects/webhook/github'), 410)
})
