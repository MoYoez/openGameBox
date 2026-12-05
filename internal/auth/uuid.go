package auth

import (
	"crypto/rand"
	"fmt"

	"gorm.io/gorm"
)

// newUUID returns a random version 4 UUID.
func newUUID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func (a *Author) BeforeCreate(*gorm.DB) error {
	a.UUID = newUUID()
	return nil
}

// MigrateUUID gives every author created before UUIDs existed its own UUID.
func MigrateUUID(db *gorm.DB) error {
	var ids []uint64
	if err := db.Model(&Author{}).Where("uuid IS NULL OR uuid = ''").Pluck("id", &ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		if err := db.Model(&Author{}).Where("id = ?", id).UpdateColumn("uuid", newUUID()).Error; err != nil {
			return err
		}
	}
	return nil
}
