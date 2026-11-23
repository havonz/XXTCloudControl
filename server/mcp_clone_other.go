//go:build !linux

package main

import "os"

func tryCloneMCPFile(out, in *os.File) (bool, error) {
	return false, nil
}
