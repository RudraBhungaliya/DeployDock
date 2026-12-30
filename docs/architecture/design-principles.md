# Design Principles

These are the rules the platform is built on, and the code that enforces each one.

![System architecture](./system-architecture.png)

## Separate the control plane from the data plane

The control plane accepts requests and decides what should be live. The data plane serves visitors. The edge proxy needs only MongoDB and the private assets, so published sites keep working while the API, Kafka or the deployment worker is down.

- Control plane: `services/control-plane`
- Data plane: `services/edge-proxy`, `infra/gateway`

## Record the work before queueing it

Accepting a deployment writes one MongoDB record, which is also the outbox entry. A publisher sends its ID to Kafka afterwards. If Kafka is down, the request waits in the database instead of being lost. Kafka carries only deployment IDs, never settings or secrets.

- `modules/builds/build-queue.ts`: `enqueueDeployment`, `publishPending`

## Expect duplicates and make them harmless

Kafka can deliver a message twice, and an AWS call can time out after succeeding. The worker commits an offset only once the job is settled. Before calling ECS it stores the exact request with an idempotency token, so a retry cannot start a second build.

- `worker.ts`, `modules/builds/build-dispatcher.ts`, `modules/builds/build-task.ts`

## Apply backpressure at the queue

Builds beyond the concurrency limit stay in Kafka until a slot opens. The topic has one partition, so one dispatcher owns the capacity check. Permanent errors fail their own build at once so that they cannot block the queue.

- `BUILD_MAX_CONCURRENT`, `modules/builds/build-dispatcher.ts`

## Treat customer code as untrusted

Every build gets its own short-lived Fargate task. The task receives no API, VM or Cloudflare credentials. It does hold the Redis address for logs, which is kept out of the environment passed to customer commands. It exchanges a single-use authorization for a read-only repository token before any customer script runs.

- `modules/builds/build-source.routes.ts`, `services/build-worker/internal/infra/source.go`

## Verify results instead of trusting callbacks

Anyone could call the completion endpoint, so it only prompts the API to look. The API reads the result from private S3 and validates it before changing anything. A reconciler does the same on a timer, which covers lost callbacks and stopped tasks.

- `modules/deployments/deployment-result.ts`, `modules/deployments/reconciler.ts`

## Release by moving a pointer

Each build uploads to its own versioned prefix. Going live is one update to the project's `currentDeployment`. A failed build never moves the pointer, and an older build that finishes late cannot replace a newer one.

Rolling back uses the same pointer, so nothing is rebuilt. It also pauses automatic deployments, because the next push would otherwise undo it. The proxy remembers a pointer for two seconds, so a release reaches visitors almost at once, and it reuses the last known pointer if MongoDB is unreachable.

- `modules/deployments/deployment-result.ts`, `modules/deployments/promotion.ts`, `services/edge-proxy/src/route-cache.ts`

## Record the intent, then clean up

Cancelling a build or deleting a project changes the database first and AWS afterwards. The user sees the effect immediately, and a failed AWS call is retried until it succeeds. A deleted project keeps its name reserved until its files are gone, so a new project can never inherit them.

- `modules/deployments/cancellation.ts`, `modules/deployments/cleanup.ts`

## Protect secrets where they are stored

Environment variables, GitHub tokens and saved launch requests are encrypted before they reach MongoDB, with a key that is not in the database. The API returns variable names, never values.

- `config/secrets.ts`, `database/seal-stored-secrets.ts`

## Keep live logs separate from durable logs

Redis gives the dashboard low-latency output and a short replay history. S3 keeps the permanent archive. If Redis is unavailable, live logs are affected but the archive is still written.

- `services/build-worker/internal/infra/logs.go`, `services/log-stream`

## Depend on interfaces at the edges

The Go pipeline depends on interfaces in `domain`, and the proxy's routing receives its lookup, storage and forwarding functions as arguments. Tests replace those parts without AWS.

- `services/build-worker/internal/domain`, `services/edge-proxy/src/app.ts`

## Known limits

- All VM services run on one host, with one Kafka broker and one MongoDB node. Losing the host stops both deployments and site traffic.
- The single dispatcher limits how fast builds start. Adding Kafka partitions first needs a shared capacity allocator.
