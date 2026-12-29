const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

test('accounts can only be created or opened through GitHub', async t => {
  const app = express(); app.use(express.json()); app.use('/auth', require('../dist/modules/auth/auth.routes').default)
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  for (const path of ['login', 'register']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/${path}`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@example.invalid', username: 'a', password: 'x' }) })
    assert.equal(response.status, 404)
  }
})
