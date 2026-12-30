const { test } = require('node:test')
const assert = require('node:assert/strict')
const { seal, unseal, isSealed, encryptionKey } = require('../dist/config/secrets')
const { applicationEnvironment } = require('../dist/modules/builds/build-task')
const { Project } = require('../dist/modules/projects/project.model')

function withKey(t, value) {
  const previous = process.env.ENCRYPTION_KEY
  t.after(() => { if (previous === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = previous })
  if (value === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = value
}

test('stored secrets are encrypted with a random nonce and detect tampering', t => {
  withKey(t, 'ab'.repeat(32))
  const first = seal('value 🌏'), second = seal('value 🌏')
  assert.ok(isSealed(first)); assert.notEqual(first, second)
  assert.equal(unseal(first), 'value 🌏')
  const raw = Buffer.from(first.slice(7), 'base64'); raw[raw.length - 1] ^= 1
  assert.throws(() => unseal('enc:v1:' + raw.toString('base64')))
  process.env.ENCRYPTION_KEY = 'cd'.repeat(32)
  assert.throws(() => unseal(first))
})

test('installations without a key keep working and existing plain values stay readable after adding one', t => {
  withKey(t, undefined)
  assert.equal(seal('plain'), 'plain')
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
  assert.deepEqual(applicationEnvironment({ envVars: new Map([['OLD', 'plain'], ['NEW', seal('hidden')]]) }), { OLD: 'plain', NEW: 'hidden' })
  process.env.ENCRYPTION_KEY = 'short'
  assert.throws(() => encryptionKey(), /64 hexadecimal/)
})

test('project responses list environment names without values', () => {
  const json = JSON.stringify(new Project({ slug: 'demo', gitUrl: 'https://github.com/a/b', userId: 'a'.repeat(24), envVars: { TOKEN: 'private-value' }, deletingAt: new Date() }))
  assert.ok(!json.includes('private-value')); assert.ok(!json.includes('deletingAt'))
  assert.deepEqual(JSON.parse(json).envKeys, ['TOKEN'])
})
