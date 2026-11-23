package main

import (
	"os"

	"golang.org/x/sys/unix"
)

func tryCloneMCPFile(out, in *os.File) (bool, error) {
	err := unix.IoctlFileClone(int(out.Fd()), int(in.Fd()))
	switch err {
	case nil:
		return true, nil
	case unix.EOPNOTSUPP, unix.ENOTTY, unix.EXDEV:
		return false, nil
	default:
		// 其它克隆错误也可能允许普通复制，从空目标重试以免留下部分克隆的尾部。
		return false, out.Truncate(0)
	}
}
