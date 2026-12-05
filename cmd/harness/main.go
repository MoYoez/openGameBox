package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"

	"github.com/MoYoez/openGameBox/internal/harness"
)

func main() {
	core := flag.String("core", "", "Studio HTTP address")
	id := flag.String("id", "", "registered Harness ID")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if e := harness.Run(ctx, os.Getenv("OPENGAMEBOX_HARNESS_CONFIG"), *core, *id); e != nil {
		log.Fatal(e)
	}
}
