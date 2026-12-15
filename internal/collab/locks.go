package collab

import "sync"

// projectLocks hands out one mutex per project.
type projectLocks struct {
	mu    sync.Mutex
	locks map[uint64]*sync.Mutex
}

// lock locks the project's mutex and returns its unlock.
func (l *projectLocks) lock(id uint64) func() {
	l.mu.Lock()
	m := l.locks[id]
	if m == nil {
		m = &sync.Mutex{}
		l.locks[id] = m
	}
	l.mu.Unlock()
	m.Lock()
	return m.Unlock
}
