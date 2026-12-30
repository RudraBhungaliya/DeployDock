<div align="center">

# DeployDock

**Self-hosted GitHub-to-AWS deployment engine for static sites, full-stack Next.js applications, and Node.js backends.**

Automated Fargate builds · Real-time Socket.IO logs · Private S3 & native Lambda Web Functions · Wildcard HTTPS subdomains

</div>

---

## Overview

DeployDock provides a complete, self-hosted PaaS control plane that connects to selected GitHub repositories, builds applications inside ephemeral **AWS ECS Fargate** containers, and serves production workloads via **private Amazon S3** and **AWS Lambda Web Functions** behind **Cloudflare** and **Caddy** wildcard TLS.

![DeployDock system architecture](./docs/architecture/system-architecture.png)

The reasoning behind this design, and where each part lives in the code, is in [Design Principles](./docs/architecture/design-principles.md).

---

## Features

- **GitHub sign-in** with access to only the repositories you select
- **Framework detection** after choosing a repository, branch, and source folder
- **Static and server deployments** using private S3 storage and native AWS Lambda Web Functions
- **Automatic redeploys** when a push matches the project's branch and source folder
- **Real-time build logs** including dependency installation, compilation, upload, and health checks
- **Deployment history** with archived logs and the previous healthy deployment kept live after a failed build
- **Cancel, roll back and delete** from the dashboard; a rollback switches traffic without rebuilding
- **Editable settings and environment variables**, with values encrypted at rest and never shown again
- **GitHub deployment reporting** with build status, live URLs, and links to logs
- **Custom subdomains** for each project (`project-name.deploydock.dev`)
- **Wildcard SSL/TLS** issued and renewed by Caddy through Cloudflare DNS verification
- **On-demand builds** using ephemeral AWS ECS Fargate tasks

---

## System Architecture

### How It Works

```mermaid
flowchart TB
    subgraph Control["Control Plane & Build Pipeline"]
        direction LR
        GH["Developer / GitHub Push"] --> API["API Server"]
        API --> Kafka["Kafka"]
        Kafka --> Worker["Deployment Worker"]
        Worker --> Fargate["ECS Fargate (Go Build)"]
        Fargate --> S3["Private S3"]
        Fargate --> Lambda["Lambda Web Function"]
    end

    subgraph Edge["Visitor Request Path"]
        direction LR
        Visitor["Website Visitor"] --> CF["Cloudflare"]
        CF --> Caddy["Caddy (Wildcard TLS)"]
        Caddy --> Proxy["Application Proxy (SigV4)"]
        Proxy --> S3
        Proxy --> Lambda
    end
```

| Step | Description |
|------|-------------|
| **1** | User signs in with GitHub, connects selected repositories, and chooses a branch and source folder |
| **2** | A manual deployment or a verified GitHub push creates a deployment record in MongoDB |
| **3** | The API's publisher sends the deployment ID from the durable outbox to Kafka |
| **4** | The deployment worker consumes the job and starts an ECS Fargate build task |
| **5** | The Go build service clones the exact commit, installs dependencies, and builds the application |
| **6** | Build output streams through Redis -> Logs Service -> Dashboard using Socket.IO |
| **7** | Static assets are uploaded to S3; server applications are packaged into a Lambda Web Function |
| **8** | The API verifies the private build result and promotes the deployment after the required checks pass |
| **9** | Visitors reach the project subdomain through Cloudflare, Caddy, and the application proxy |
| **10** | Deployment status, the live URL, and log links are reported back to GitHub |

The API, deployment worker, Kafka, MongoDB, Redis, logs service, application proxy, and Caddy run on one VM through Docker Compose. Build containers run separately on Fargate. Deployed application servers run on Lambda Web Functions.

---

## Supported Projects

| Project | Hosting | Build Output / Start Command |
|---------|---------|------------------------------|
| **React, Vue, Svelte with Vite** | S3 | `dist` |
| **Create React App** | S3 | `build` |
| **Angular** | S3 | Select the generated folder, such as `dist/app/browser` |
| **Astro static sites** | S3 | `dist` |
| **Static HTML** | S3 | The source folder containing `index.html` |
| **Next.js static export** | S3 | `out`, with `output: 'export'` configured |
| **Next.js with SSR, API routes, or Server Actions** | Lambda Web Function + S3 | Managed standalone build; hashed assets under `/_next/static/` go to S3 |
| **Express, Hono, Fastify, Koa, NestJS, plain Node.js** | Lambda Web Function | A production command such as `node server.js` or `node dist/main.js` |

### Frontend and Backend Routing

A static React application is served entirely from S3. Browser interactivity and client-side routing do not require a Web Function.

An Express-only or other Node.js backend sends every path and HTTP method to its Web Function. The application can define routes such as `/users`, `/health`, or `/api/hello`.

Frontend and backend applications can also be separate projects, each with its own subdomain. Point the frontend's API base URL at the backend project and configure CORS in the backend to allow the frontend's origin.

For a Node.js project with a static frontend, configure its frontend output folder. The proxy serves frontend GET/HEAD requests from S3 and keeps `/api` and `/api/...` on the Web Function:

```text
my-app.deploydock.dev/            -> S3 frontend
my-app.deploydock.dev/dashboard   -> S3 frontend / SPA fallback
my-app.deploydock.dev/api/hello   -> Node.js Web Function
```

Next.js uses one project hostname for both pages and backend routes. Only `/_next/static/` assets are routed to S3; pages, API routes, Server Actions, public files, and image optimization reach the Next.js server.

### Current Scope

- Web Function packages use **Node.js 24 on Linux ARM64**. Compiled applications need a production Node entry point.
- Angular's output directory may need to be selected manually because its generated browser files are nested.
- Next.js cache files are local to each runtime instance. Shared cache and tag invalidation across instances are not implemented.
- Nuxt SSR and Remix are not supported deployment targets in the current detector.

---

## Tech Stack

![Tech Stack](https://go-skill-icons.vercel.app/api/icons?i=go,nodejs,expressjs,nextjs,docker,aws,redis,socketio,cloudflare)

| Layer | Technology |
|-------|------------|
| **Client** | Next.js, React, TypeScript, Tailwind CSS, Framer Motion |
| **API Server** | Node.js, Express, TypeScript, JWT |
| **Build Queue** | Apache Kafka, MongoDB deployment outbox |
| **Deployment Worker** | Node.js, Kafka consumer, AWS ECS SDK |
| **Build Server** | Go, Node.js build tools, Docker, AWS ECS Fargate |
| **Application Runtime** | AWS Lambda Web Functions, Node.js 24, ARM64 |
| **Real-time Logs** | Socket.IO, Redis Pub/Sub |
| **Database** | MongoDB |
| **Storage** | Private Amazon S3 |
| **Runtime Logs** | Amazon CloudWatch |
| **Gateway** | Caddy, wildcard certificates, Cloudflare DNS challenge |
| **CDN / DNS** | Cloudflare |
| **Container Images** | Amazon ECR |
| **VM Services** | Docker Compose |

---

## Core Services

### API Server

Central service managing accounts, projects, and deployment state.

Handles:

- GitHub sign-in and selected repository access
- Branch and folder browsing, framework detection, and build settings
- Signed GitHub webhooks and branch/source-folder matching
- Durable deployment records and Kafka publication
- Build-result verification, live deployment promotion, and GitHub reporting

### Deployment Worker

Consumes deployment IDs from Kafka and starts Fargate tasks.

- Loads project settings and checks available build capacity
- Obtains a one-use authorization for repository checkout
- Retries transient failures without dropping the queued job
- Uses a persisted ECS request and idempotency token to avoid duplicate task launches

Compose currently allows **two concurrent build tasks**. Additional builds wait in the queue. This build limit is separate from application request concurrency.

### Build Server (ECS Fargate)

An ephemeral container running the Go build service:

- Clones the exact source commit and selects the configured application folder
- Runs dependency installation and build commands with streamed output
- Selects a static, Next.js, or Node.js adapter
- Uploads versioned static assets and packages server code
- Creates the Web Function and checks its HTTP readiness when a server is required
- Archives build logs, persists the result, and calls back to the API
- Exits after the job finishes

The service is organized into `bootstrap`, `pipeline`, `framework`, `infra`, and `domain` packages. Framework-specific build and packaging behavior lives in `framework`.

### Logs Service

Authenticated Socket.IO server that:

- Verifies project ownership before allowing subscriptions
- Subscribes to Redis Pub/Sub and replays recent log history
- Streams install, build, upload, and deployment output to the dashboard

Completed build logs are archived in S3. Application runtime logs are separate and go to CloudWatch.

### Application Reverse Proxy

Resolves each subdomain to its active deployment using MongoDB.

- Streams static files from the private S3 bucket
- Resolves generated `/page.html` and `/page/index.html` files before SPA fallback
- Returns a site's own `404.html` with status 404 for unknown paths; without that file, unknown paths load `index.html`
- Supports conditional requests (`304`) and byte ranges for video and downloads
- Keeps serving recently visited projects from memory for up to an hour if MongoDB is unreachable
- Forwards Node.js and Next.js requests over HTTPS to the Web Function
- Signs runtime requests with AWS Signature Version 4 for IAM authentication
- Preserves request methods, bodies, application authorization, cookies, and streamed responses

Static objects are stored under a versioned deployment prefix:

```text
__outputs/<project>/<deployment-id>/...
```

### Caddy and Cloudflare

Cloudflare handles DNS, edge HTTPS, and cacheable static responses. Caddy handles HTTPS at the VM and routes requests by hostname:

| Hostname | Destination |
|----------|-------------|
| `api.<base-domain>` | API Server |
| `logs.<base-domain>` | Logs Service |
| `<project>.<base-domain>` | Application Reverse Proxy: the live deployment |
| `d-<key>.<base-domain>` | Application Reverse Proxy: one specific deployment |
| Verified custom domains | Application Reverse Proxy |

Caddy obtains and renews wildcard certificates through the **Cloudflare DNS-01 challenge**. The Cloudflare token is supplied only to Caddy. Certificates for custom domains are requested on the first visit, and only after the API confirms that a project has verified the name.

---

## Request Flow

### Deployment Flow

```mermaid
flowchart TD
    D["Dashboard: manual deploy"] --> API["API Server"]
    G["GitHub: signed push webhook"] --> API
    API --> Outbox[("MongoDB Deployment Outbox")]
    Outbox -->|"Outbox publisher"| Kafka["Apache Kafka"]
    Kafka --> Worker["Deployment Worker"]
    Worker -->|"Idempotent RunTask + 1-time clone auth"| Fargate["ECS Fargate Build Task"]
    Fargate --> S3["Private S3 (Static assets + result.json)"]
    Fargate --> Web["Lambda Web Function (ARM64 Node 24)"]
    S3 --> Verify["API verifies result.json + health check"]
    Web --> Verify
    Verify --> Promote["Atomic live deployment promotion"]
```

GitHub sends push webhooks to the API, which verifies the signature and evaluates the project's auto-deploy settings. GitHub does not publish directly to Kafka.

### Build Log Flow

```mermaid
flowchart LR
    Proc["Build stdout / stderr (redacted)"] -->|"200ms batched flush"| Redis[("Redis Pub/Sub + 24h history")]
    Redis -->|"JWT + ownership check"| Logs["Logs Service (Socket.IO)"]
    Logs --> Dashboard["Dashboard Live Terminal"]
    Proc -->|"20 MiB cap"| S3[("S3 Build Log Archive")]
```

### Serving Flow

```mermaid
flowchart TD
    Visitor["Visitor (*.deploydock.dev)"] --> CF["Cloudflare Edge"]
    CF --> Caddy["Caddy (Wildcard TLS)"]
    Caddy --> Proxy["Application Reverse Proxy"]
    Proxy --> Resolve["Resolve active deployment (MongoDB)"]
    Resolve -->|"Static / SPA / _next/static/*"| S3[("Private Amazon S3")]
    Resolve -->|"SSR / API / Server Actions"| Web["Lambda Web Function (IAM SigV4 HTTPS)"]
```

Cacheable static responses can be served from Cloudflare's edge. A build switches traffic only after its result is verified. A failed build keeps the previous healthy deployment live.

---

## Getting Started

### Prerequisites

- A Linux host with Docker Engine and Docker Compose v2
- A domain managed through Cloudflare
- Existing AWS resources for S3, ECS Fargate, ECR, IAM, and Lambda Web Functions
- A GitHub App for sign-in, selected repository access, and push events
- Node.js 24 for local development and Go 1.26+ when working on the build service
- AWS CLI and Docker Buildx when publishing the build worker image

### AWS Resources

Compose starts the VM services. Supply the following AWS resources through the root `.env`:

- A **private S3 bucket** for static output, runtime packages, results, and archived logs
- An **ECR repository** named `deploydock-build-worker`
- An **ECS cluster and Linux ARM64 Fargate task definition**, using the worker image and a container named `build-server`
- An **ECS execution role** for image pulls and build-task logging
- A **build task role** allowed to use the artifact bucket, manage Web Functions, and pass the runtime execution role
- A **Web Function execution role** trusted by Lambda, with application log permissions
- AWS credentials for the VM services, including ECS dispatch, S3 access, Web Function invocation, and the required role-passing permissions

Cancelling builds, deleting projects and retention need these permissions on the VM credentials. Without them builds and hosting still work, but stopped tasks and deleted files are retried in the background and stay in AWS:

| Permission | Used for |
|------------|----------|
| `ecs:StopTask` on the cluster's tasks | Stopping a cancelled or stuck build |
| `ecs:ListTasks` | Finding a task whose launch response was lost |
| `s3:ListBucket`, `s3:DeleteObject` on the artifact bucket | Removing a deleted project's files and logs |
| The delete permission for Web Functions | Removing old application servers |

The artifact bucket must permit Lambda to retrieve the runtime packages. Include access to object versions when bucket versioning is enabled.

Fargate must be able to reach the API callback endpoint and the configured Redis address. Bind Redis to the host's private interface and restrict port `6379` to the build task's security group.

### Environment Variables

For a fresh installation, copy the root template and fill in its values:

```bash
cp .env.example .env
```

Keep the existing `.env` when updating an installation. The template contains the complete setting list.

| Settings | Purpose |
|----------|---------|
| `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `REDIS_PASSWORD` | Credentials for the Compose data services |
| `JWT_SECRET`, `WORKER_API_TOKEN` | Dashboard sessions and internal worker authentication |
| `ENCRYPTION_KEY` | Optional but recommended. Encrypts stored environment variables and GitHub tokens. Generate it with `openssl rand -hex 32` and back it up separately from the database |
| `DEPLOYMENT_RETENTION` | Optional. Number of recent successful deployments kept per project besides the live one; empty keeps all |
| `AWS_REGION`, `AWS_BUCKET_NAME`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | AWS region, artifact bucket, and VM credentials |
| `AWS_SESSION_TOKEN` | Required when using temporary AWS credentials |
| `LAMBDA_WEB_ROLE_ARN` | Existing Web Function execution role |
| `AWS_ECS_CLUSTER`, `AWS_ECS_TASK_DEFINITION`, `AWS_ECS_SUBNETS`, `AWS_ECS_SECURITY_GROUPS` | Fargate build placement |
| `BUILD_REDIS_BIND_IP`, `BUILD_REDIS_URL` | Private Redis interface and Fargate-reachable connection URL |
| `BASE_DOMAIN`, `CF_API_TOKEN` | Project domain and scoped Cloudflare DNS token |
| `CUSTOM_DOMAIN_TARGET` | Optional. Hostname that users' own domains point at; empty turns custom domains off |
| `GITHUB_APP_*`, `GITHUB_WEBHOOK_SECRET` | GitHub App credentials and callbacks |
| `FRONTEND_URL` | Dashboard URL used by authentication redirects and deployment log links |
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_LOGS_URL` | Public API and Socket.IO endpoints used by the dashboard |
| `NEXT_PUBLIC_APP_DOMAIN` | Domain shown for deployed projects; defaults to `BASE_DOMAIN` when the root `.env` is available |

Compose supplies internal MongoDB, Redis, and Kafka addresses to its services. The Fargate build task uses its AWS task role; VM access keys and the Cloudflare token are not copied into its task overrides.

### GitHub App Setup

From the API directory:

```bash
cd api-server
npm ci
npm run github:setup
```

Open `http://127.0.0.1:3101` and review the app registration in GitHub. The helper saves generated credentials to the ignored root `.env` and `.secrets/github-app.pem`.

The app uses:

| Permission | Access |
|------------|--------|
| **Email addresses** | Read-only for sign-in |
| **Repository contents and metadata** | Read-only on selected repositories |
| **Deployments** | Read/write for deployment statuses and URLs |
| **Push events** | Signed webhooks to the API |

Install the app using **Only select repositories**. Its webhook is `https://api.<base-domain>/webhooks/github`, and its sign-in callback is `https://api.<base-domain>/auth/github-app/callback`.

### Publish the Build Worker

Authenticate an AWS CLI profile, then run the helper from the repository root:

**macOS / Linux:**
```bash
./scripts/push-build-server.sh --profile DeployDock --region ap-south-1
```

**Windows (PowerShell):**
```powershell
.\scripts\push-build-server.ps1 -Profile DeployDock -Region ap-south-1
```

The script builds the Linux ARM64 image and pushes it to ECR. New Fargate tasks pull the updated `latest` image.

### Run the VM Stack

Point the wildcard DNS record `*.<base-domain>` at the VM. Allow inbound ports `80` and `443`, and give Caddy a Cloudflare token with **Zone Read** and **DNS Edit** permissions restricted to that zone.

From the repository root:

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

MongoDB, Redis, and Kafka use persistent Docker volumes. `scripts/mongo-init.js` creates the application database user on MongoDB's first startup.

### Custom Domains

1. Create a **DNS-only** record, for example `sites.<base-domain>`, that points at the VM. A record proxied by Cloudflare does not work here, because Cloudflare rejects CNAMEs from other accounts.
2. Set `CUSTOM_DOMAIN_TARGET` to that hostname and restart the stack.

Users add a domain in the project's settings, create the TXT and CNAME records shown there, and select **Verify**. The TXT record proves ownership. If a domain changes hands, the new owner's verification moves it to their project.

### Branch Previews

Every new successful deployment has its own unguessable address, `d-<key>.<base-domain>`, which search engines are asked not to index. With **Branch previews** turned on in a project's settings, pushes to other branches are built at such an address without changing the live site. A new push replaces an unfinished preview of the same branch, and deleting the branch removes its previews.

Previews use the project's environment variables and share the build slots with production. Set `DEPLOYMENT_RETENTION` to limit how many are kept per project.

### Update an Installation

1. Deploy the dashboard first. It accepts sign-in responses from both the older and the current API.
2. Add `ENCRYPTION_KEY` to `.env`. Existing values are encrypted the next time the API starts. An older API version cannot read them afterwards, so back up MongoDB first.
3. Add the AWS permissions listed above.
4. Run `docker compose up -d --build`. The API creates new database indexes on startup.

### Operations

- `GET /health` on the API reports that the process is running; `GET /ready` also checks MongoDB. The logs service and the application proxy have container health checks, shown by `docker compose ps`.
- The API writes one JSON line per request with a request ID, which is also returned in the `X-Request-Id` header. Query strings are never logged.
- Back up MongoDB regularly, as described below. It holds every project, setting and live-deployment pointer. S3 holds the built files and archived logs.
- Deleting a project takes it offline immediately. Its files, logs and Web Functions are removed in the background, and its name becomes available after that.

### Back Up and Restore

`scripts/backup-mongodb.sh` saves a compressed copy to `backups/` and keeps the newest 14. Run it daily with cron and copy the files off the VM:

```bash
0 3 * * * /path/to/DeployDock/scripts/backup-mongodb.sh /var/backups/deploydock 14
```

Backups contain account data. Store `ENCRYPTION_KEY` separately, because encrypted values cannot be read without it. Restoring replaces the current database:

```bash
docker compose stop api-server deployment-worker
docker compose exec -T mongodb sh -c 'mongorestore --username admin --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive --gzip --drop' < backups/<file>
docker compose start api-server deployment-worker
```

### Dashboard

The public website and dashboard are in **`client`**:

```bash
cd client
npm ci
npm run dev
```

Open `http://localhost:3000`. Values in `client/.env.local` take precedence, and the shared root `.env` fills in the rest. To use local services, create `client/.env.local`:

```bash
NEXT_PUBLIC_API_URL=http://localhost:9000
NEXT_PUBLIC_LOGS_URL=http://localhost:9002
```

### Run the Services Locally

With MongoDB on port `27017` and Redis on port `6379`, run each service in its own terminal after `npm ci`. They read the root `.env`:

```bash
npm run dev:api    # http://localhost:9000
npm run dev:logs   # http://localhost:9002
```

For real sign-in, set these in the root `.env` and add the same callback URL to the GitHub App's settings:

```bash
FRONTEND_URL=http://localhost:3000
GITHUB_APP_CALLBACK_URL=http://localhost:9000/auth/github-app/callback
```

The API logs `Build queue unavailable` until Kafka is reachable; deployments stay queued in MongoDB. Real builds also need the AWS resources, and Fargate must be able to reach the API over public HTTPS.

For client hosting, set the project's Root Directory to **`client`**, configure its public API/logs environment values, and use `npm run build`. Set the API's `FRONTEND_URL` to that hosted dashboard URL.

To explore the UI locally without GitHub or AWS:

```bash
cd client
npm run preview
```

Open `http://127.0.0.1:3201`. This uses an in-memory preview API, sample projects, and simulated build logs. It does not create real deployments.

---

## Security & Reliability

- **Transactional Outbox & Idempotent Dispatch**: Deployment records act as a durable outbox in MongoDB before Kafka publication; Fargate `RunTask` persists its request and `clientToken` to prevent duplicate build containers on retry.
- **Zero-Secret Build Containers**: Build tasks receive no API, AWS VM, or Cloudflare credentials. Source checkout redeems a single-use, 20-minute HTTPS authorization for a scoped, read-only GitHub installation token.
- **Zero-Trust Promotion**: Worker callbacks act strictly as wake-up signals. The API reads and validates `result.json` directly from private S3 via IAM before promoting `currentDeployment`, keeping the last healthy site live if a build fails.
- **Secrets at Rest**: With `ENCRYPTION_KEY` set, project environment variables, GitHub tokens and pending launch requests are stored with AES-256-GCM. The API returns variable names only.
- **Abuse Limits**: Requests are limited per signed-in user, with a lower limit for starting builds. Builds that run for more than two hours are stopped.
- **IAM-Authenticated Runtimes**: Lambda Web Functions deploy with `IAM` auth and are invoked over HTTPS signed with AWS Signature Version 4 (`@smithy/signature-v4`), with `/.deploydock/health` verified before traffic cutover.

---

## Testing

Install the dependencies once, then run every unit suite, the dashboard typecheck, and the Go tests. Set `MONGO_TEST_URL` and `REDIS_TEST_URL` as below to include the project lifecycle and log service tests, which are skipped otherwise:

```bash
npm run setup
npm test
```

The end-to-end test runs the real API, deployment worker, Go build server, logs service, and reverse proxy against Kafka, MongoDB, and Redis. S3 and ECS are local fixtures, so it needs no AWS account. It clones a small public GitHub repository.

```bash
npm run build
KAFKA_BROKERS=127.0.0.1:9092 \
MONGO_TEST_URL=mongodb://127.0.0.1:27017 \
REDIS_TEST_URL=redis://127.0.0.1:6379 \
BUILD_SERVER_BINARY="$PWD/build-server/dist/build-server" \
npm run test:e2e
```

Live deployment checks have covered 15 application cases: Angular, React/Vite, Vue, Svelte, Create React App, Astro, static HTML, Next.js SSR/API, Next.js static export, Express, Hono, Fastify, Koa, NestJS, and plain Node.js. These checks used small applications and included private repository builds, static navigation, browser interactions, backend authentication, and JSON requests.

---

GitHub Actions runs all of these for pull requests, builds the container images and checks dependencies for known vulnerabilities (`.github/workflows/ci.yml`).

---

## Project Structure

```text
DeployDock/
├── client/                      # Public website, dashboard, deployment wizard
├── api-server/                  # API and deployment worker (one image, two processes)
│   └── src/
│       ├── api.ts               # API process: HTTP, outbox publisher, reconciler
│       ├── worker.ts            # Deployment worker process: Kafka consumer
│       └── modules/             # auth, github, projects, builds, deployments
├── build-server/                # Go build job that runs on Fargate
│   └── internal/
│       ├── bootstrap/           # Wires dependencies for one job
│       ├── pipeline/            # Clone, install, build, publish, report
│       ├── framework/           # Static, Next.js and Node.js packaging
│       ├── infra/               # Git, S3, Lambda, Redis and processes
│       ├── config/              # Build job settings
│       └── domain/              # Shared types and interfaces
├── logs-service/                # Authenticated live build logs
├── s3-reverse-proxy/            # Project hostname to S3 or Web Function
├── caddy/                       # Gateway image
├── Caddyfile                    # Gateway routes
├── scripts/                     # Publish the build image, create the database user
├── tests/e2e/                   # Whole-platform deployment test
├── docs/architecture/           # Diagram and design principles
├── docker-compose.yml           # VM services and persistent volumes
└── .env.example                 # Shared configuration template
```

Some runtime names differ from their directories because existing installations depend on them:

| Directory | Compose service | Other fixed names |
|-----------|-----------------|-------------------|
| `api-server` | `api-server`, `deployment-worker` | |
| `logs-service` | `logs-service` | |
| `s3-reverse-proxy` | `reverse-proxy` | |
| `caddy` | `gateway` | |
| `build-server` | Runs on Fargate | ECS container `build-server`, ECR repository `deploydock-build-worker` |
