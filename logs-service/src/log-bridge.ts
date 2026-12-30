import { Server } from 'socket.io'
import { history, subscriber } from './redis'

// Forwards every Redis log event to the Socket.IO room of the same name.
export function startLogBridge(io: Server) {
    async function initRedisSubscribe() {
        console.log('Subscribing to Redis logs...')

        subscriber.on('pmessage', (_pattern: string, channel: string, message: string) => {
            io.to(channel).emit('message', message)
        })

        await subscriber.psubscribe('logs:*')
    }

    // ioredis re-subscribes automatically; ask clients to fill the outage gap.
    subscriber.on('ready', () => {
        void subscriber.psubscribe('logs:*')
            .then(() => io.emit('logs:resync'))
            .catch(() => console.error('Redis resubscription failed'))
    })
    history.on('ready', () => io.emit('logs:resync'))
    initRedisSubscribe().catch(() => console.error('Initial Redis subscription failed; reconnecting'))
}
