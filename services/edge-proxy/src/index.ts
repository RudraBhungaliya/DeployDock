import mongoose from 'mongoose'
import { MONGODB_URI, PORT } from './config'
import { createApp } from './app'
import { readAsset } from './asset-store'
import { resolveDeployment } from './deployment-resolver'
import { forwardWeb } from './web-function'

const app = createApp({ resolve: resolveDeployment, asset: readAsset, forward: forwardWeb })

mongoose.connect(MONGODB_URI)
    .then(() => app.listen(PORT, () => console.log('DeployDock deployment proxy listening')))
    .catch(() => { console.error('Proxy cannot connect to MongoDB'); process.exitCode = 1 })
