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

export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/deploydock'
export const BASE_DOMAIN = (process.env.BASE_DOMAIN || 'deploydock.dev').toLowerCase()
export const PORT = Number(process.env.PORT || 8000)
export const REGION = process.env.AWS_REGION || 'ap-south-1'
export const BUCKET = process.env.AWS_BUCKET_NAME || 'deploydock-assets'
export const AWS_ENDPOINT = process.env.AWS_ENDPOINT || undefined
