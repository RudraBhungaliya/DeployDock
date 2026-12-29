import axios from 'axios'
import { githubContentsUrl } from '../github/github-source'

// Suggests build settings from a repository folder's manifest.
export async function detectFramework(owner: string, repo: string, pathStr: string, branch: string, token: string) {
    const headers = {
        ...(token ? { Authorization: `token ${token}` } : {}),
        'User-Agent': 'DeployDock-App',
        Accept: 'application/vnd.github.v3+json'
    }

    const getFileContent = async (filePath: string): Promise<string> => {
        const url = githubContentsUrl(owner, repo, filePath)
        const { data } = await axios.get(url, { headers, params: { ref: branch }, timeout: 15000 })
        
        if (data.encoding === 'base64' && data.content) {
            return Buffer.from(data.content, 'base64').toString('utf8')
        }
        
        if (typeof data === 'string') return data
        throw new Error('Unexpected response format from GitHub API')
    }

    const basePath = pathStr ? `${pathStr}/` : ''

    try {
        const packageJsonStr = await getFileContent(`${basePath}package.json`)
        let pkg: any
        try {
            pkg = JSON.parse(packageJsonStr)
        } catch {
            throw new Error('Failed to parse package.json')
        }

        const deps = { ...pkg.dependencies, ...pkg.devDependencies }

        // 1. Next.js
        if (deps['next']) {
            const configNames = ['next.config.js', 'next.config.mjs', 'next.config.ts']
            let hasStaticExport = false
            for (const name of configNames) {
                try {
                    const configContent = await getFileContent(`${basePath}${name}`)
                    if (/\boutput\s*:\s*['"]export['"]/.test(configContent)) {
                        hasStaticExport = true
                        break
                    }
                } catch (e) {}
            }

            if (hasStaticExport) {
                return {
                    framework: 'Next.js (Static Export)',
                    supported: 'YES',
                    installCommand: 'npm install',
                    buildCommand: 'npm run build',
                    outputDir: 'out',
                    notes: 'Next.js static export is fully supported.'
                }
            } else {
                return {
                    framework: 'Next.js',
                    supported: 'YES',
                    installCommand: 'npm install',
                    buildCommand: 'npm run build',
                    outputDir: '',
                    notes: 'One native Lambda Web Function serves pages, API routes, actions and images. Immutable assets are served from S3 on the same project URL.'
                }
            }
        }

        // Node HTTP servers take precedence over a frontend build tool in a
        // full-stack project. Users can select an optional SPA output folder.
        const serverFramework = [['express', 'Express'], ['fastify', 'Fastify'], ['hono', 'Hono'], ['koa', 'Koa'], ['@nestjs/core', 'NestJS']].find(([name]) => deps[name])
        const startCommand = /^node\s+/.test(pkg.scripts?.['start:prod'] || '') ? pkg.scripts['start:prod'] : pkg.scripts?.start
        if (serverFramework || /^node\s+/.test(startCommand || '')) {
            return {
                framework: serverFramework?.[1] || 'Node.js HTTP Server', supported: 'YES',
                installCommand: 'npm install', buildCommand: pkg.scripts?.build ? 'npm run build' : '',
                startCommand: startCommand || (pkg.main ? `node ${pkg.main}` : ''), outputDir: '',
                notes: 'Runs on native Lambda Web Functions with Node.js 24 and ARM64. Use a production start command such as node dist/server.js. Leave output empty for a backend, or set a static SPA folder and use /api for server routes.'
            }
        }

        // 2. Vite (React, Vue, Svelte, etc.)
        if (deps['vite']) {
            return {
                framework: 'Vite Project',
                supported: 'YES',
                installCommand: 'npm install',
                buildCommand: 'npm run build',
                outputDir: 'dist',
                notes: 'Vite projects are fully supported.'
            }
        }

        // 3. Create React App
        if (deps['react-scripts']) {
            return {
                framework: 'Create React App',
                supported: 'YES',
                installCommand: 'npm install',
                buildCommand: 'npm run build',
                outputDir: 'build',
                notes: 'Create React App projects are fully supported.'
            }
        }

        // 4. Astro
        if (deps['astro']) {
            return {
                framework: 'Astro (Static)',
                supported: 'YES',
                installCommand: 'npm install',
                buildCommand: 'npm run build',
                outputDir: 'dist',
                notes: 'Astro static site generation is fully supported.'
            }
        }

        // 5. Angular
        if (deps['@angular/core']) {
            return {
                framework: 'Angular',
                supported: 'PARTIAL',
                installCommand: 'npm install',
                buildCommand: 'npm run build',
                outputDir: 'dist',
                notes: 'Angular builds output files to nested directories like dist/<project-name>/browser. Please specify the nested folder in the output directory if needed.'
            }
        }

        // 6. Nuxt
        if (deps['nuxt']) {
            return {
                framework: 'Nuxt (SSR)',
                supported: 'NO',
                notes: 'Nuxt SSR requires a server. Only static Nuxt generation (generating output directory) is supported.'
            }
        }

        // 7. Remix
        if (deps['@remix-run/react']) {
            return {
                framework: 'Remix',
                supported: 'NO',
                notes: 'Remix requires a Node.js runtime environment and cannot be hosted statically.'
            }
        }

        // 8. React (plain, without build tool)
        if (deps['react']) {
            return {
                framework: 'React (Custom Setup)',
                supported: 'PARTIAL',
                installCommand: 'npm install',
                buildCommand: 'npm run build',
                outputDir: 'dist',
                notes: 'React project detected with a custom build setup. Ensure it outputs static HTML/JS/CSS assets and set the correct output directory.'
            }
        }

        return {
            framework: 'Custom Node.js Project',
            supported: 'PARTIAL',
            installCommand: 'npm install',
            buildCommand: 'npm run build',
            outputDir: 'dist',
            notes: 'Choose a static output folder or the Node.js Web Function target with a production Node start command.'
        }

    } catch (err: any) {
        // package.json not found — check for static HTML fallback
        const isNotFound = err.response?.status === 404 || err.message?.includes('Failed to parse')
        if (isNotFound) {
            try {
                await getFileContent(`${basePath}index.html`)
                return {
                    framework: 'Static HTML',
                    supported: 'YES',
                    installCommand: '',
                    buildCommand: '',
                    outputDir: '',
                    notes: 'Static HTML pages are fully supported.'
                }
            } catch (e) {
                return {
                    framework: 'Unknown Project',
                    supported: 'NO',
                    notes: 'No package.json or index.html found. Select a folder containing a Node.js app or static website.'
                }
            }
        }
        throw err
    }
}
