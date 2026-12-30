import { loadEnvironment } from './config/environment'
loadEnvironment()
import { encryptionKey } from './config/secrets'
import { connectDB } from './database/connection'
import { kafkaClient, BUILD_TOPIC, BUILD_GROUP, ensureBuildTopic, parseBuildMessage } from './modules/builds/build-queue'
import { dispatchBuild } from './modules/builds/build-dispatcher'
import { Deployment } from './modules/deployments/deployment.model'

async function main() {
    encryptionKey()
    await connectDB()
    await Deployment.init()
    const kafka = kafkaClient('deploydock-deployment-worker')
    await ensureBuildTopic(kafka)
    const consumer = kafka.consumer({ groupId: BUILD_GROUP, sessionTimeout: 60000, heartbeatInterval: 3000 })
    await consumer.connect()
    await consumer.subscribe({ topic: BUILD_TOPIC, fromBeginning: true })
    let stopping = false
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
        stopping = true
        void consumer.stop().then(() => consumer.disconnect()).then(() => process.exit(0))
    })
    await consumer.run({ autoCommit: false, eachMessage: async ({ topic, partition, message, heartbeat }) => {
        const commit = () => consumer.commitOffsets([{ topic, partition, offset: (BigInt(message.offset) + BigInt(1)).toString() }])
        let id: string
        try { id = parseBuildMessage(message.value?.toString() || '').deploymentId }
        catch {
            // Only a deployment ID travels through Kafka, and the outbox publishes
            // unfinished ones again. Skipping loses nothing; retrying an unreadable
            // message would block every later build.
            console.error(`Skipped an invalid build message at ${topic}/${partition}/${message.offset}`)
            await commit()
            return
        }
        while (!stopping) {
            await heartbeat()
            const outcome = await dispatchBuild(id, heartbeat)
            if (outcome === 'done') {
                await commit()
                return
            }
            // Keep the message uncommitted when capacity is full, an API is
            // unavailable, or another dispatcher still holds its lease.
            for (let i = 0; i < 5 && !stopping; i++) {
                await new Promise(resolve => setTimeout(resolve, 1000))
                await heartbeat()
            }
        }
    } })
}
main().catch(() => { console.error('Deployment worker stopped; Kafka retains uncommitted jobs for restart'); process.exit(1) })
