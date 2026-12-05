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
	if err := studio.Run(ctx, os.Getenv("OPENGAMEBOX_DATABASE_URL")); err != nil {
		log.Fatal(err)
	}
}
