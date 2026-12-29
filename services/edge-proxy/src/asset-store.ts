import { Readable } from 'stream'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { AWS_ENDPOINT, BUCKET, REGION } from './config'

const s3 = new S3Client({ region: REGION, endpoint: AWS_ENDPOINT, forcePathStyle: !!AWS_ENDPOINT, ...(AWS_ENDPOINT ? { credentials: { accessKeyId: 'mock', secretAccessKey: 'mock' } } : {}) })

export async function readAsset(key: string) {
    const output = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }), { abortSignal: AbortSignal.timeout(30000) })
    return { body: output.Body as Readable, contentType: output.ContentType, cacheControl: output.CacheControl, etag: output.ETag }
}
