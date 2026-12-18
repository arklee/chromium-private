// Desktop launcher: the installed browser owns all TLS and authentication.
package main

import (
	"crypto/sha256"
	"errors"
	"flag"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

var label = regexp.MustCompile("^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$")
var number = regexp.MustCompile("^(?:[0-9]+|0[xX][a-fA-F0-9]*)$")

func valid(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil || u.User != nil || u.Hostname() == "" || len(u.Hostname()) > 253 || endpoint != "https://"+u.Host {
		return false
	}
	port, e := strconv.Atoi(u.Port())
	if e != nil || port < 1 || port > 65535 || strconv.Itoa(port) != u.Port() {
		return false
	}
	labels := strings.Split(u.Hostname(), ".")
	for _, v := range labels {
		if !label.MatchString(v) {
			return false
		}
	}
	if number.MatchString(labels[len(labels)-1]) {
		ip, e := netip.ParseAddr(u.Hostname())
		return e == nil && ip.Is4()
	}
	return true
}
func findBrowser() string {
	var paths []string
	if runtime.GOOS == "windows" {
		for _, root := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
			if base := os.Getenv(root); base != "" {
				paths = append(paths, filepath.Join(base, "Google/Chrome/Application/chrome.exe"), filepath.Join(base, "Chromium/Application/chrome.exe"))
			}
		}
	} else {
		home, _ := os.UserHomeDir()
		for _, root := range []string{"/Applications", filepath.Join(home, "Applications")} {
			for _, name := range []string{"Google Chrome", "Chromium"} {
				paths = append(paths, filepath.Join(root, name+".app", "Contents", "MacOS", name))
			}
		}
	}
	for _, p := range paths {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}
func dialog(prompt, initial string) (string, error) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		exe := filepath.Join(os.Getenv("SystemRoot"), "System32/WindowsPowerShell/v1.0/powershell.exe")
		cmd = exec.Command(exe, "-NoProfile", "-NonInteractive", "-STA", "-Command",
			`Add-Type -AssemblyName Microsoft.VisualBasic; [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Microsoft.VisualBasic.Interaction]::InputBox($env:PROXY_PROMPT,'Desktop HTTPS Proxy',$env:PROXY_DEFAULT)`)
		cmd.Env = append(os.Environ(), "PROXY_PROMPT="+prompt, "PROXY_DEFAULT="+initial)
	case "darwin":
		cmd = exec.Command("/usr/bin/osascript", "-e", `on run argv
return text returned of (display dialog (item 1 of argv) default answer (item 2 of argv) with title "Desktop HTTPS Proxy")
end run`, prompt, initial)
	default:
		return "", errors.New("specify -endpoint and -browser")
	}
	b, err := cmd.Output()
	return strings.TrimSpace(strings.TrimPrefix(string(b), "\ufeff")), err
}
func run() error {
	endpoint := flag.String("endpoint", "", "HTTPS proxy URL with port")
	browser := flag.String("browser", "", "absolute path to Chrome or Chromium")
	saved := flag.Bool("saved", false, "start with last endpoint without showing settings")
	flag.Parse()
	root, e := os.UserConfigDir()
	if e != nil {
		return e
	}
	root = filepath.Join(root, "DesktopHTTPSProxy")
	file := filepath.Join(root, "endpoint.txt")
	if *endpoint == "" {
		b, err := os.ReadFile(file)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		previous := strings.TrimSpace(string(b))
		if *saved {
			*endpoint = previous
		} else {
			if !valid(previous) {
				previous = ""
			}
			*endpoint, e = dialog("HTTPS 代理地址 / Proxy URL (https://proxy.example.com:443)", previous)
			if e != nil {
				return e
			}
			if *endpoint == "" {
				return nil
			}
		}
	}
	if !valid(*endpoint) {
		return errors.New("请输入完整 HTTPS 地址和端口，不含路径或密码 / Invalid HTTPS endpoint")
	}
	if *browser == "" {
		*browser = findBrowser()
	}
	if !filepath.IsAbs(*browser) {
		return errors.New("未找到 Chrome / Chrome not found. Use -browser with the full executable path")
	}
	if e = os.MkdirAll(root, 0700); e != nil {
		return e
	}
	// Isolate Chrome's singleton and auth cache between endpoints.
	profile := filepath.Join(root, fmt.Sprintf("Profile-%x", sha256.Sum256([]byte(*endpoint))))
	if e = os.MkdirAll(profile, 0700); e != nil {
		return e
	}
	if e = os.WriteFile(file, []byte(*endpoint+"\n"), 0600); e != nil {
		return e
	}
	args := []string{"--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profile, "--proxy-server=" + *endpoint, "--new-window", "about:blank"}
	cmd := exec.Command(*browser, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
			_, _ = dialog("启动失败 / Launch failed: "+err.Error(), "")
		}
		os.Exit(1)
	}
}
