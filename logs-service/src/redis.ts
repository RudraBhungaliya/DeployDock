import Redis from 'ioredis'
import { REDIS_URL } from './config'

export const subscriber = new Redis(REDIS_URL)
subscriber.on('error', (err: Error) => console.error('Redis subscriber error:', err.message))
// A subscribed Redis connection cannot run history commands.
export const history = new Redis(REDIS_URL, {
    connectTimeout: 5000, commandTimeout: 5000, maxRetriesPerRequest: 1,
    enableOfflineQueue: false
})
history.on('error', () => {})
