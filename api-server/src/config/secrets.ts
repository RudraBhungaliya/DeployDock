import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'

// Encrypts application settings and GitHub tokens stored in MongoDB. Without
// ENCRYPTION_KEY values stay readable, so existing installations keep working
// and can add a key later.
const prefix = 'enc:v1:'

export function encryptionKey(): Buffer | undefined {
    const value = process.env.ENCRYPTION_KEY
    if (!value) return undefined
    if (!/^[a-fA-F0-9]{64}$/.test(value)) throw new Error('ENCRYPTION_KEY must be 64 hexadecimal characters (openssl rand -hex 32)')
    return Buffer.from(value, 'hex')
}

export const isSealed = (value: string) => value.startsWith(prefix)

export function seal(value: string): string {
    const key = encryptionKey()
    if (!key) return value
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return prefix + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

export function unseal(value: string): string {
    if (!isSealed(value)) return value
    const key = encryptionKey()
    if (!key) throw new Error('ENCRYPTION_KEY is required to read stored secrets')
    const raw = Buffer.from(value.slice(prefix.length), 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 })
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}
