package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/MoYoez/openGameBox/internal/studio"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err := studio.Run(ctx, studio.Options{
		DatabaseURL: os.Getenv("OPENGAMEBOX_DATABASE_URL"),
		Seed:        "config/studio.yaml",
		Listening:   func(addr string) { log.Printf("openGameBox listening on %s", addr) },
	})
	if err != nil {
		log.Fatal(err)
	}
}
