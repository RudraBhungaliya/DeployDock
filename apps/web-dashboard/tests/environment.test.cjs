const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

test('apps/web-dashboard/.env.local overrides the shared root .env, which fills the gaps', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploydock-env-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const web = path.join(root, 'apps/web-dashboard'); fs.mkdirSync(web, { recursive: true })
  fs.symlinkSync(path.join(__dirname, '../node_modules'), path.join(web, 'node_modules'))
  fs.copyFileSync(path.join(__dirname, '../next.config.mjs'), path.join(web, 'next.config.mjs'))
  fs.writeFileSync(path.join(root, '.env'), 'NEXT_PUBLIC_API_URL=https://api.example.test\nNEXT_PUBLIC_LOGS_URL=https://logs.example.test\nBASE_DOMAIN=example.test\n')
  fs.writeFileSync(path.join(web, '.env.local'), 'NEXT_PUBLIC_API_URL=http://localhost:9000\n')
  const script = `require('@next/env').loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
    import('./next.config.mjs').then(() => console.log('RESULT' + JSON.stringify([process.env.NEXT_PUBLIC_API_URL, process.env.NEXT_PUBLIC_LOGS_URL, process.env.NEXT_PUBLIC_APP_DOMAIN])))`
  const output = execFileSync(process.execPath, ['-e', script], { cwd: web, encoding: 'utf8',
    env: { PATH: process.env.PATH, NODE_ENV: 'development' } })
  assert.deepEqual(JSON.parse(output.split('RESULT')[1]), ['http://localhost:9000', 'https://logs.example.test', 'example.test'])
})
