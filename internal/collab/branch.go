package collab

import (
	"fmt"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// fileEditName names the branch of an author's own edit, which no Agent names.
const fileEditName = "file-edit"

// namedBranch reports whether branch is the feature branch numbered n under an English feature name.
func namedBranch(branch string, n uint64) bool {
	suffix := fmt.Sprintf("-%d", n)
	if !strings.HasPrefix(branch, wire.FeaturePrefix) || !strings.HasSuffix(branch, suffix) {
		return false
	}
	name := strings.TrimSuffix(strings.TrimPrefix(branch, wire.FeaturePrefix), suffix)
	return len(name) <= wire.FeatureNameLimit && wire.FeatureName.MatchString(name)
}
