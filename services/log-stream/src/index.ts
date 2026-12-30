import { createServer } from 'http'
import mongoose from 'mongoose'
import { Server } from 'socket.io'
import { MONGODB_URI, SOCKET_PORT } from './config'
import { authenticate } from './authenticate'
import { startLogBridge } from './log-bridge'
import { history, subscriber } from './redis'
import { handleSubscriptions } from './subscriptions'

mongoose.connect(MONGODB_URI)
    .then(() => console.log('Logs service connected to MongoDB'))
    // Exit so that Compose restarts the service; it cannot authorize anyone.
    .catch(err => { console.error('Logs service failed to connect to MongoDB:', err.name || 'Error'); process.exit(1) })

// Socket.IO answers its own path; everything else is the health check.
const server = createServer((req, res) => {
    if (req.url !== '/health') { res.writeHead(404).end(); return }
    const ready = mongoose.connection.readyState === 1 && subscriber.status === 'ready' && history.status === 'ready'
    res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: ready ? 'ready' : 'unavailable' }))
})
// Clients send only short subscription requests.
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 10000 })

io.use(authenticate)
io.on('connection', handleSubscriptions)
startLogBridge(io)

server.listen(SOCKET_PORT, () => console.log(`Secure Logs Service running on port ${SOCKET_PORT}`))

let stopping = false
function shutdown() {
    if (stopping) return
    stopping = true
    setTimeout(() => process.exit(0), 8000).unref()
    // Closing the sockets makes dashboards reconnect to the next instance.
    void io.close().then(async () => {
        subscriber.disconnect()
        history.disconnect()
        await mongoose.disconnect()
    }).finally(() => process.exit(0))
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
