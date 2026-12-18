// The gateway embeds Caddy. Management commands operate on a local directory,
// never on an HTTP admin endpoint.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"

	caddycmd "github.com/caddyserver/caddy/v2/cmd"
	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

var username = regexp.MustCompile("^[a-zA-Z0-9_-]{1,48}$")

type account struct {
	Digest   string `json:"digest"`
	Limit    int    `json:"limit"`
	Until    int64  `json:"until"`
	Disabled bool   `json:"disabled"`
}

func (a account) valid() bool {
	return !a.Disabled && a.Limit > 0 && (a.Until == 0 || time.Now().Unix() < a.Until)
}
func digest(password string) string {
	sum := sha256.Sum256([]byte(password))
	return hex.EncodeToString(sum[:])
}
func (a account) matches(password string) bool {
	return a.valid() && subtle.ConstantTimeCompare([]byte(a.Digest), []byte(digest(password))) == 1
}
func load(dir, name string) (account, error) {
	var a account
	if !username.MatchString(name) {
		return a, errors.New("invalid account name")
	}
	b, err := os.ReadFile(filepath.Join(dir, name+".json"))
	if err != nil {
		return a, err
	}
	err = json.Unmarshal(b, &a)
	return a, err
}
func store(file string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(file), ".update-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	cerr := f.Close()
	if err != nil {
		return err
	}
	if cerr != nil {
		return cerr
	}
	if err := os.Chmod(f.Name(), 0640); err != nil {
		return err
	}
	return os.Rename(f.Name(), file)
}
func manage(args []string) error {
	usage := errors.New("gateway account DIR list | add NAME [LIMIT [DAYS]] | rotate NAME | disable NAME | enable NAME | delete NAME")
	if len(args) < 2 {
		return usage
	}
	dir, op := args[0], args[1]
	if op == "list" {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if filepath.Ext(e.Name()) != ".json" {
				continue
			}
			name := e.Name()[:len(e.Name())-5]
			a, err := load(dir, name)
			if err != nil {
				return err
			}
			expiry := "never"
			if a.Until != 0 {
				expiry = time.Unix(a.Until, 0).UTC().Format(time.RFC3339)
			}
			fmt.Printf("%s active=%t limit=%d expires=%s\n", name, a.valid(), a.Limit, expiry)
		}
		return nil
	}
	if len(args) < 3 || len(args) > 5 || !username.MatchString(args[2]) || (op != "add" && len(args) != 3) {
		return usage
	}
	name := args[2]
	file := filepath.Join(dir, name+".json")
	a, err := load(dir, name)
	if op == "add" {
		if !os.IsNotExist(err) {
			return errors.New("account exists or is unreadable")
		}
		a = account{Limit: 32}
		if len(args) > 3 {
			n, e := strconv.Atoi(args[3])
			if e != nil || n < 1 || n > 4096 {
				return usage
			}
			a.Limit = n
		}
		if len(args) > 4 {
			days, e := strconv.Atoi(args[4])
			if e != nil || days < 1 || days > 3650 {
				return usage
			}
			a.Until = time.Now().AddDate(0, 0, days).Unix()
		}
		if err = os.MkdirAll(dir, 0700); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	switch op {
	case "delete":
		return os.Remove(file)
	case "disable", "enable":
		a.Disabled = op == "disable"
	case "add", "rotate":
		var secret [32]byte
		if _, err = rand.Read(secret[:]); err != nil {
			return err
		}
		password := base64.RawURLEncoding.EncodeToString(secret[:])
		a.Digest = digest(password)
		if err = store(file, a); err != nil {
			return err
		}
		fmt.Println(password)
		return nil
	default:
		return usage
	}
	return store(file, a)
}
func main() {
	if len(os.Args) > 1 && os.Args[1] == "account" {
		if err := manage(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	caddycmd.Main()
}
