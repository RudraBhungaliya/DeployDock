package bootstrap

import (
	"context"
	"fmt"
	"os"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/lambdaweb"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	appconfig "deploydock/build-server/internal/config"
	"deploydock/build-server/internal/framework"
	"deploydock/build-server/internal/infra"
	"deploydock/build-server/internal/pipeline"
)

// Run handles one deployment job. ECS/Docker owns scheduling; this worker does
// not open an HTTP port or keep an idle server alive between deployments.
func Run(ctx context.Context) int {
	r, err := appconfig.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Build configuration:", err)
		return 1
	}
	private := []string{os.Getenv("GITHUB_TOKEN"), r.SourceAuthorization, os.Getenv("AWS_SECRET_ACCESS_KEY"), os.Getenv("AWS_SESSION_TOKEN"), r.RedisURL}
	for _, v := range r.UserEnv {
		if len(v) >= 4 {
			private = append(private, v)
		}
	}
	var sink infra.LogSink
	if r.RedisURL != "" {
		sink, err = infra.NewRedisLogs(r.RedisURL)
		if err != nil {
			fmt.Fprintln(os.Stderr, "Build configuration: invalid Redis address")
			return 1
		}
	}
	logger, err := infra.NewLogger(r.ProjectID, r.DeploymentID, private, sink, os.Stdout)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Cannot initialize build logs")
		return 1
	}
	defer func() { logger.Close(); os.Remove(logger.Path()) }()
	if r.RedisURL == "" {
		logger.Log("prepare", "warn", "", "REDIS_URL is not configured; logs are available through stdout and the build archive")
	}
	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(r.Region))
	if err != nil {
		logger.Log("prepare", "error", "", "Cannot initialize AWS configuration")
		return 1
	}
	store := infra.S3{Bucket: r.Bucket, Log: logger.Log, Client: s3.NewFromConfig(cfg, func(o *s3.Options) {
		if r.Endpoint != "" {
			o.BaseEndpoint = &r.Endpoint
			o.UsePathStyle = true
		}
	})}
	process := infra.Process{Log: logger.Log, Heartbeat: r.Heartbeat}
	runtime := infra.WebRuntime{Client: lambdaweb.NewFromConfig(cfg), Credentials: cfg.Credentials, Store: store, Log: logger.Log}
	build := pipeline.Build{Source: infra.Git{Runner: process}, Runner: process, Store: store, Runtime: runtime, Callback: infra.HTTPCallback{}, Adapters: framework.New(framework.Static{Runner: process}, framework.NextWeb{Runner: process}, framework.NodeWeb{Runner: process}), Log: logger.Log, ArchivePath: logger.Path()}
	if _, err = build.Run(ctx, r); err != nil {
		return 1
	}
	return 0
}
