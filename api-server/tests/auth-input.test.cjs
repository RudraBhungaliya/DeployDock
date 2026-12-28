const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { User } = require('../dist/src/models/User')

test('password routes reject query operators before MongoDB is queried', async t => {
  const previous = User.findOne
  let queries = 0
  User.findOne = async () => { queries++; return null }
  const app = express(); app.use(express.json()); app.use('/auth', require('../dist/src/routes/auth').default)
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
  t.after(async () => { User.findOne = previous; await new Promise(resolve => server.close(resolve)) })
  const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}/auth/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await post('login', { email: { $ne: null }, password: 'x' })).status, 400)
  assert.equal((await post('register', { email: { $gt: '' }, username: 'x', password: 'x' })).status, 400)
  assert.equal(queries, 0)
  assert.equal((await post('login', { email: 'a@example.invalid', password: 'x' })).status, 401)
  assert.equal(queries, 1)
})
