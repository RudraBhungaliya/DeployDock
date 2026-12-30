const { test } = require('node:test')
const assert = require('node:assert/strict')
const axios = require('axios').default
const { Deployment } = require('../dist/modules/deployments/deployment.model')
const { Project } = require('../dist/modules/projects/project.model')
const { dispatchBuild } = require('../dist/modules/builds/build-dispatcher')

async function dispatchWithSourceStatus(t, status) {
  const previous = { find: Deployment.findById, claim: Deployment.findOneAndUpdate, update: Deployment.updateOne, project: Project.findById, post: axios.post }
  t.after(() => { Deployment.findById = previous.find; Deployment.findOneAndUpdate = previous.claim; Deployment.updateOne = previous.update; Project.findById = previous.project; axios.post = previous.post })
  const deployment = { _id: 'a'.repeat(24), status: 'PENDING', projectId: 'project', createdAt: new Date() }
  let failure
  Deployment.findById = async () => deployment
  Deployment.findOneAndUpdate = () => ({ select: async () => deployment })
  Deployment.updateOne = async (_, update) => { if (update.$set?.status === 'FAILED') failure = update.$set.failureReason }
  Project.findById = async () => ({ slug: 'test' })
  axios.post = async () => { throw Object.assign(new Error('request failed'), { response: { status } }) }
  return { outcome: await dispatchBuild(deployment._id, async () => {}), failure }
}

for (const status of [403, 404]) test(`a permanent source error (HTTP ${status}) fails one build and releases the shared queue`, async t => {
  const { outcome, failure } = await dispatchWithSourceStatus(t, status)
  assert.equal(outcome, 'done'); assert.match(failure, /repository/i)
})
for (const status of [429, 503]) test(`a temporary source error (HTTP ${status}) keeps the build queued`, async t => {
  const { outcome, failure } = await dispatchWithSourceStatus(t, status)
  assert.equal(outcome, 'retry'); assert.equal(failure, undefined)
})
