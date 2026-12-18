package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEndpoint(t *testing.T) {
	for _, s := range []string{"https://proxy.example:443", "https://127.0.0.1:8080", "https://Test-1:65535"} {
		if !valid(s) {
			t.Fatal(s)
		}
	}
	for _, s := range []string{"", "http://a:1", "https://user:pass@a:1", "https://host:443/", "https://host:443,direct://", "https://host:443;http=direct://", "https://host:1#", "https://host:00", "https://host:65536", "https://0x7f000001:123", "https://127.1:443", "https://bad..test:1", "https://host:443\r\n"} {
		if valid(s) {
			t.Fatal(s)
		}
	}
}

// The child records argv in an isolated home in place of launching a browser.
func TestMain(m *testing.M) {
	if path := os.Getenv("DESKTOP_TEST_CAPTURE"); path != "" {
		b, _ := json.Marshal(os.Args[1:])
		if os.WriteFile(path, b, 0600) != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}
func TestLaunch(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"XDG_CONFIG_HOME", "AppData", "HOME"} {
		t.Setenv(name, root)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	oldArgs, oldFlags := os.Args, flag.CommandLine
	defer func() { os.Args, flag.CommandLine = oldArgs, oldFlags }()
	var first string
	for i, endpoint := range []string{"https://a.test:443", "", "https://b.test:443"} {
		file := filepath.Join(root, fmt.Sprintf("%d.json", i))
		t.Setenv("DESKTOP_TEST_CAPTURE", file)
		flag.CommandLine = flag.NewFlagSet("test", flag.ContinueOnError)
		os.Args = []string{exe, "-browser", exe}
		if endpoint == "" {
			os.Args = append(os.Args, "-saved")
			endpoint = "https://a.test:443"
		} else {
			os.Args = append(os.Args, "-endpoint", endpoint)
		}
		if err = run(); err != nil {
			t.Fatal(err)
		}
		var args []string
		for j := 0; j < 200; j++ {
			data, e := os.ReadFile(file)
			if e == nil && json.Unmarshal(data, &args) == nil {
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
		if len(args) != 6 || args[3] != "--proxy-server="+endpoint || !strings.HasPrefix(args[2], "--user-data-dir=") {
			t.Fatal(args)
		}
		if i == 0 {
			first = args[2]
		} else if (i == 1) != (args[2] == first) {
			t.Fatal("unexpected profile reuse")
		}
	}
}
