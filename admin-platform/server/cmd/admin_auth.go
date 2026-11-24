package cmd

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"os"

	"github.com/LyricTian/gin-admin/v10/pkg/crypto/hash"
	"github.com/urfave/cli/v2"
	"golang.org/x/term"
)

func GenerateKeyCmd() *cli.Command {
	return &cli.Command{Name: "generate-key", Usage: "生成管理端密钥", Action: func(_ *cli.Context) error {
		var key [32]byte
		if _, err := rand.Read(key[:]); err != nil {
			return err
		}
		fmt.Println(base64.StdEncoding.EncodeToString(key[:]))
		return nil
	}}
}

func HashPasswordCmd() *cli.Command {
	return &cli.Command{Name: "hash-password", Usage: "生成超级管理员密码哈希", Action: func(_ *cli.Context) error {
		fd := int(os.Stdin.Fd())
		if !term.IsTerminal(fd) {
			return fmt.Errorf("请在交互式终端运行")
		}
		fmt.Fprint(os.Stderr, "输入管理员密码: ")
		password, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return err
		}
		defer clear(password)
		if err := hash.ValidatePassword(string(password)); err != nil {
			return err
		}
		fmt.Fprint(os.Stderr, "再次输入管理员密码: ")
		confirm, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return err
		}
		defer clear(confirm)
		if !bytes.Equal(password, confirm) {
			return fmt.Errorf("两次密码不一致")
		}
		encoded, err := hash.GeneratePassword(string(password))
		if err != nil {
			return err
		}
		fmt.Println(encoded)
		return nil
	}}
}
