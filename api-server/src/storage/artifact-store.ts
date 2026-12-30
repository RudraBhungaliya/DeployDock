import { S3Client } from '@aws-sdk/client-s3'

const getAwsEndpoint = (): string | undefined => {
    const ep = process.env.AWS_ENDPOINT
    if (!ep) return undefined
    const trimmed = ep.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.toLowerCase() === 'undefined' || trimmed.toLowerCase() === 'null') {
        return undefined
    }
    try {
        new URL(trimmed)
        return trimmed
    } catch (e) {
        console.warn(`[AWS_ENDPOINT] Ignoring invalid AWS_ENDPOINT URL: "${trimmed}"`)
        return undefined
    }
}

const awsEndpoint = getAwsEndpoint()

export const s3Client = new S3Client({
    region: process.env.AWS_REGION || 'ap-south-1',
    endpoint: awsEndpoint,
    forcePathStyle: awsEndpoint ? true : undefined,
    ...(awsEndpoint ? { credentials: { accessKeyId: 'mock', secretAccessKey: 'mock' } } : {})
})
