import { Socket } from 'socket.io'
import { history } from './redis'
import { Deployment, Project } from './models'

// Lets a client follow one project's logs after checking that the user owns it.
export function handleSubscriptions(socket: Socket) {
    const userId = (socket as any).userId
    console.log(`Authenticated client connected: ${socket.id} (user: ${userId})`)

    let subscriptionVersion = 0
    socket.on('subscribe', async (channel: string) => {
        const version = ++subscriptionVersion
        if (typeof channel !== 'string' || !/^logs:[a-zA-Z0-9_-]+(?::[a-fA-F0-9]{24})?$/.test(channel)) {
            socket.emit('error', 'Invalid log channel')
            return
        }
        const [, projectSlug, requestedDeployment] = channel.split(':')
        
        try {
            // Verify project ownership
            const project = await Project.findOne({ slug: projectSlug })
            if (!project) {
                socket.emit('error', 'Project not found')
                return
            }

            if (project.userId.toString() !== userId) {
                socket.emit('error', 'Unauthorized access to project logs')
                console.log(`Unauthorized subscription attempt by user ${userId} to project ${projectSlug}`)
                return
            }

            // Validate the deployment as well as the project before replaying history.
            const deployment = requestedDeployment
                ? await Deployment.findOne({ _id: requestedDeployment, projectId: project._id })
                : await Deployment.findOne({ projectId: project._id }).sort({ createdAt: -1 })
            if (requestedDeployment && !deployment) {
                socket.emit('error', 'Deployment not found')
                return
            }
            if (version !== subscriptionVersion || !socket.connected) return
            for (const room of socket.rooms) if (room.startsWith('logs:')) await socket.leave(room)
            await socket.join(channel)
            // Join before reading history: concurrent live events can overlap the replay.
            // Event IDs allow clients to merge and deduplicate that overlap.
            if (deployment) {
                try {
                    const entries = await history.lrange(`logs:history:${projectSlug}:${deployment._id}`, 0, -1)
                    if (version === subscriptionVersion && socket.connected) socket.emit('history', entries)
                } catch {
                    socket.emit('log_warning', 'Recent log history is unavailable; live output will continue.')
                }
            }
            if (version !== subscriptionVersion || !socket.connected) return
            socket.emit('subscribed', { channel })
            console.log(`User ${userId} successfully subscribed to logs for: ${projectSlug}`)
        } catch (err) {
            console.error('Subscription error:', err)
            socket.emit('error', 'Internal server error during subscription')
        }
    })

    socket.on('disconnect', () => {
        subscriptionVersion++
        console.log(`Client disconnected: ${socket.id}`)
    })
}
