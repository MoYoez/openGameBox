// Package buildinfo describes the running Studio or runner binary.
package buildinfo

import (
	"fmt"
	"log"
	"runtime"
	"runtime/debug"
	"strings"
)

const logo = ` ###  ####  ##### #   #   ####   #   #   # #####  ####   ###  #   #
#   # #   # #     ##  #  #      # #  ## ## #      #   # #   #  # #
#   # ####  ####  # # #  #  ## #   # # # # ####   ####  #   #   #
#   # #     #     #  ##  #   # ##### #   # #      #   # #   #  # #
 ###  #     ##### #   #   ###  #   # #   # #####  ####   ###  #   #`

// Set with -ldflags -X. Go's vcs.time is the commit time, not the build time.
var (
	version   = "dev"
	buildTime string
	commit    string
)

type Info struct {
	Version   string `json:"version"`
	BuildTime string `json:"buildTime,omitempty"`
	Commit    string `json:"commit,omitempty"`
	Nightly   bool   `json:"nightly"`
}

var Current = Info{
	Version:   version,
	BuildTime: buildTime,
	Commit:    revision(),
	Nightly:   strings.Contains(strings.ToLower(version), "nightly"),
}

func revision() string {
	if commit != "" {
		return commit
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, s := range info.Settings {
			if s.Key == "vcs.revision" {
				return s.Value
			}
		}
	}
	return ""
}

func Print(role string) {
	label := Current.Version
	if Current.Nightly {
		label += " [Nightly]"
	}
	fmt.Fprintln(log.Writer(), logo)
	log.Printf("Starting OpenGameBox %s %s (%s/%s, %s)", role, label, runtime.GOOS, runtime.GOARCH, runtime.Version())
	if Current.BuildTime != "" {
		log.Printf("Build time: %s", Current.BuildTime)
	}
	if Current.Commit != "" {
		log.Printf("Commit: %.8s", Current.Commit)
	}
}
