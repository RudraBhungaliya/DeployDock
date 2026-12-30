const { test } = require('node:test')
const assert = require('node:assert/strict')
const { validProjectName, reservedProjectName, environmentIssue } = require('../dist/modules/projects/project-settings')

test('project names must be routable DNS labels', () => {
  for (const name of ['app', 'my-app-2', 'a'.repeat(63)]) assert.equal(validProjectName(name), true, name)
  for (const name of ['', '-app', 'app-', 'a--b', 'App', 'a.b', 'a'.repeat(64), { $ne: null }, undefined]) assert.equal(validProjectName(name), false)
  for (const name of ['api', 'logs', 'www']) assert.equal(reservedProjectName(name), true)
  assert.equal(reservedProjectName('api-demo'), false)
})

test('environment variables the build worker would refuse are rejected before queueing', () => {
  assert.equal(environmentIssue(undefined), '')
  assert.equal(environmentIssue({ DATABASE_URL: 'x', _private: '' }), '')
  for (const value of ['text', [], { '1BAD': 'x' }, { 'a.b': 'x' }, { AWS_REGION: 'x' }, { SOURCE_DIR: 'x' }, { PATH: 'x' }, { COUNT: 1 }]) {
    assert.notEqual(environmentIssue(value), '', JSON.stringify(value))
  }
})
