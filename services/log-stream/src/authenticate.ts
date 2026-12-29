import jwt from 'jsonwebtoken'
import { Socket } from 'socket.io'
import { JWT_SECRET } from './config'

// Accepts only sessions signed by the control plane.
export function authenticate(socket: Socket, next: (error?: Error) => void) {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token
    if (!token) {
        return next(new Error('Authentication error: Token is required'))
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET) as any
        (socket as any).userId = decoded.userId
        next()
    } catch (err) {
        return next(new Error('Authentication error: Invalid token'))
    }
}
