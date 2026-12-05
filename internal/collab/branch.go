package collab

import (
	"fmt"
	"regexp"
	"strings"
)

// featurePrefix names the branch each piece of work lands on before the author merges it into main.
const featurePrefix = "opengamebox-feat/"

// featureLimit is the longest feature name taken from the request, in characters.
const featureLimit = 20

var branchUnsafe = regexp.MustCompile(`[\s~^:?*\[\]\\@{}"'<>|/.,，。！？、；：（）()#+=!$%&;\x60]+`)

// featureBranch names a new branch after what the author asked for. The counter keeps names unique.
func featureBranch(request string, n uint64) string {
	name := []rune(strings.Trim(branchUnsafe.ReplaceAllString(strings.TrimSpace(request), "-"), "-"))
	if len(name) > featureLimit {
		name = name[:featureLimit]
	}
	short := strings.Trim(string(name), "-")
	if short == "" {
		short = "改动"
	}
	return fmt.Sprintf("%s%s-%d", featurePrefix, short, n)
}
