import dotenv from 'dotenv'
import { existsSync } from 'fs'
import { dirname, join } from 'path'

// Local runs share the repository-level .env with the API. Containers have no
// such file and receive their settings from Compose.
for (let directory = __dirname; ; directory = dirname(directory)) {
    const file = join(directory, '.env')
    if (existsSync(file)) { dotenv.config({ path: file }); break }
    if (dirname(directory) === directory) break
}

export const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379'
export const SOCKET_PORT = parseInt(process.env.SOCKET_PORT || '9002')
export const JWT_SECRET = process.env.JWT_SECRET || ''
export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/deploydock'

// A default secret would let anyone forge a session and read build logs.
if (!JWT_SECRET) {
    console.error('JWT_SECRET is required and must match the API server. Set it in the root .env file.')
    process.exit(1)
}
