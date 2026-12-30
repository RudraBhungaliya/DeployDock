import { encryptionKey, isSealed, seal } from '../config/secrets'
import { User } from '../modules/auth/user.model'
import { Project } from '../modules/projects/project.model'

// Encrypts values written before ENCRYPTION_KEY was set. Each update matches the
// value it read, so a concurrent change is never overwritten. Safe to repeat.
export async function sealStoredSecrets() {
    if (!encryptionKey()) {
        console.warn('ENCRYPTION_KEY is not set; project environment variables and GitHub tokens are stored unencrypted')
        return
    }
    for await (const project of Project.find({ envVars: { $exists: true } }).select('envVars').cursor()) {
        for (const [key, value] of project.envVars || []) {
            if (!isSealed(value)) await Project.updateOne({ _id: project._id, [`envVars.${key}`]: value }, { $set: { [`envVars.${key}`]: seal(value) } })
        }
    }
    for (const field of ['githubToken', 'githubRefreshToken'] as const) {
        for await (const user of User.find({ [field]: { $exists: true, $not: /^enc:v1:/ } }).select(field).cursor()) {
            const value = user[field]
            if (value) await User.updateOne({ _id: user._id, [field]: value }, { $set: { [field]: seal(value) } })
        }
    }
}
