package database

import (
	"errors"
	"net/url"
	"strings"

	"github.com/ncruces/go-sqlite3/gormlite"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func Open(databaseURL string) (*gorm.DB, error) {
	if databaseURL == "" {
		return nil, errors.New("OPENGAMEBOX_DATABASE_URL is required")
	}
	scheme, location, _ := strings.Cut(databaseURL, ":")
	if location == "" {
		return nil, errors.New("database URL requires a location")
	}
	switch scheme {
	case "file":
		u, err := url.Parse(databaseURL)
		if err != nil {
			return nil, err
		}
		query := u.Query()
		if !query.Has("_txlock") {
			// Acquire the write lock before reading a state that the transaction will update.
			query.Set("_txlock", "immediate")
			u.RawQuery = query.Encode()
		}
		return gorm.Open(gormlite.Open(u.String()))
	case "postgres", "postgresql":
		return gorm.Open(postgres.Open(databaseURL))
	default:
		return nil, errors.New("database URL must use file:, postgres: or postgresql:")
	}
}
