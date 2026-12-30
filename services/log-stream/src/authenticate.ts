import jwt from 'jsonwebtoken'
import { Socket } from 'socket.io'
import { JWT_SECRET } from './config'

// Accepts only sessions signed by the control plane.
export function authenticate(socket: Socket, next: (error?: Error) => void) {
    // Not accepted in the query string, which proxies write to their logs.
    const token = socket.handshake.auth?.token
    if (!token) {
        return next(new Error('Authentication error: Token is required'))
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as any
        (socket as any).userId = decoded.userId
        next()
    } catch (err) {
        return next(new Error('Authentication error: Invalid token'))
    }
}
