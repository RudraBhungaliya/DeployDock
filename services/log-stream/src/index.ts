import mongoose from 'mongoose'
import { Server } from 'socket.io'
import { MONGODB_URI, SOCKET_PORT } from './config'
import { authenticate } from './authenticate'
import { startLogBridge } from './log-bridge'
import { handleSubscriptions } from './subscriptions'

mongoose.connect(MONGODB_URI)
    .then(() => console.log('Logs service connected to MongoDB'))
    .catch(err => console.error('Logs service failed to connect to MongoDB:', err))

const io = new Server(SOCKET_PORT, {
    cors: { origin: '*' }
})

io.use(authenticate)
io.on('connection', handleSubscriptions)
startLogBridge(io)

console.log(`Secure Logs Service running on port ${SOCKET_PORT}`)
console.log('Redis log subscriber configured')
