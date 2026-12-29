const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ECSClient } = require('@aws-sdk/client-ecs')
const { S3Client } = require('@aws-sdk/client-s3')
const { Deployment } = require('../dist/modules/deployments/deployment.model')
const { Project } = require('../dist/modules/projects/project.model')
const { reconcileOnce } = require('../dist/modules/deployments/reconciler')

function fixture(t, deployments, describe) {
  const previous = { ecs: ECSClient.prototype.send, s3: S3Client.prototype.send, find: Deployment.find, update: Deployment.updateOne, project: Project.findById }
  t.after(() => { ECSClient.prototype.send = previous.ecs; S3Client.prototype.send = previous.s3; Deployment.find = previous.find; Deployment.updateOne = previous.update; Project.findById = previous.project })
  const failed = []
  Deployment.find = async () => deployments
  Project.findById = async () => ({ _id: 'project', slug: 'test' })
  S3Client.prototype.send = async () => { throw Object.assign(new Error('missing'), { name: 'NoSuchKey' }) }
  ECSClient.prototype.send = async command => describe(command.input.tasks[0])
  Deployment.updateOne = async (filter, update) => { if (update.$set?.status === 'FAILED') failed.push(filter._id) }
  return failed
}

test('one failing AWS lookup does not stop later builds from being reconciled', async t => {
  const failed = fixture(t, [{ _id: 'one', taskArn: 'arn:one' }, { _id: 'two', taskArn: 'arn:two' }], async arn => {
    if (arn === 'arn:one') throw new Error('AWS unavailable')
    return { tasks: [{ lastStatus: 'STOPPED' }] }
  })
  await reconcileOnce()
  assert.deepEqual(failed, ['two'])
})

test('a task missing right after launch is failed only when it stays missing', async t => {
  const failed = fixture(t, [{ _id: 'new', taskArn: 'arn:new' }], async () => ({ tasks: [], failures: [{ reason: 'MISSING' }] }))
  const now = Date.now
  t.after(() => { Date.now = now })
  await reconcileOnce()
  assert.deepEqual(failed, [])
  Date.now = () => now() + 6 * 60000
  await reconcileOnce()
  assert.deepEqual(failed, ['new'])
})
