//go:build !windows

package main

// hideConsoles has nothing to do outside Windows, where programs started without a terminal open
// no window.
func hideConsoles() error { return nil }
