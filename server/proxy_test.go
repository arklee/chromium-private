package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/caddyserver/caddy/v2"
)

func TestPublic(t *testing.T) {
	for _, addr := range []string{"0.0.0.0", "127.0.0.1", "::1", "::ffff:10.0.0.1", "100.100.100.200", "172.16.0.1", "192.168.1.1", "192.0.2.44", "169.254.169.254", "168.63.129.16", "fc00::1", "fe80::1", "2001:db8::1", "64:ff9b::7f00:1", "2002:7f00:1::", "224.1.2.3"} {
		if public(netip.MustParseAddr(addr)) {
			t.Fatal(addr)
		}
	}
	for _, addr := range []string{"1.1.1.1", "2606:4700:4700::1111"} {
		if !public(netip.MustParseAddr(addr)) {
			t.Fatal(addr)
		}
	}
	for _, addr := range []string{"127.0.0.1:443", "[::1]:443", "169.254.169.254:80", "8.8.8.8:22"} {
		if _, err := dialPublic(context.Background(), addr); err != denied {
			t.Fatalf("%s %v", addr, err)
		}
	}
}
func fixture(t *testing.T) (*Gateway, account) {
	t.Helper()
	dir := t.TempDir()
	a := account{Digest: digest("sample"), Limit: 1}
	if err := store(filepath.Join(dir, "test.json"), a); err != nil {
		t.Fatal(err)
	}
	return &Gateway{Accounts: dir, Stats: filepath.Join(t.TempDir(), "stats.json"), dial: dialPublic,
		state: &runtimeState{sessions: map[*session]bool{}, usage: map[string]usage{}}}, a
}
func TestAccount(t *testing.T) {
	g, a := fixture(t)
	ctx, s, release := g.acquire(t.Context(), "test", a)
	defer release()
	if _, _, another := g.acquire(t.Context(), "test", a); another != nil {
		t.Fatal("no limit")
	}
	s.up.Add(100)
	if err := manage([]string{g.Accounts, "disable", "test"}); err != nil {
		t.Fatal(err)
	}
	g.snapshot(false)
	if ctx.Err() == nil {
		t.Fatal("session survived revocation")
	}
	b, err := os.ReadFile(g.Stats)
	if err != nil {
		t.Fatal(err)
	}
	var u map[string]usage
	if json.Unmarshal(b, &u) != nil || u["test"].Upload != 100 {
		t.Fatal("usage")
	}
	a.Until = time.Now().Unix() - 1
	if a.matches("sample") {
		t.Fatal("expired")
	}
}
func TestDeny(t *testing.T) {
	g, _ := fixture(t)
	for _, tc := range []struct {
		tls      bool
		password string
		code     int
	}{{false, "sample", 403}, {true, "", 407}, {true, "wrong", 407}, {true, "sample", 403}} {
		r := httptest.NewRequest("CONNECT", "https://127.0.0.1:443", nil)
		r.Host = "127.0.0.1:443"
		if !tc.tls {
			r.TLS = nil
		}
		if tc.password != "" {
			r.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("test:"+tc.password)))
		}
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r, nil)
		if w.Code != tc.code {
			t.Fatal(w.Code)
		}
	}
}
func TestForwardHTTP(t *testing.T) {
	g, _ := fixture(t)
	dest := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Proxy-Authorization") != "" || r.Host != "origin.test" {
			t.Error("unexpected headers")
		}
		io.WriteString(w, "ok")
	}))
	defer dest.Close()
	g.dial = func(ctx context.Context, addr string) (net.Conn, error) {
		if addr != "origin.test:80" {
			return nil, denied
		}
		return net.Dial("tcp", dest.Listener.Addr().String())
	}
	r := httptest.NewRequest("GET", "http://origin.test/", nil)
	r.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("test:sample")))
	w := httptest.NewRecorder()
	g.forwardHTTP(w, r, &session{})
	if w.Code != 200 || w.Body.String() != "ok" {
		t.Fatalf("unexpected HTTP response %d", w.Code)
	}
}

// The private destination below exists only in the Go test binary.
type browserFixture struct {
	Gateway
	Origin string `json:"origin"`
}

func (browserFixture) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{ID: "http.handlers.loopback_fixture", New: func() caddy.Module { return new(browserFixture) }}
}
func (b *browserFixture) Provision(ctx caddy.Context) error {
	if err := b.Gateway.Provision(ctx); err != nil {
		return err
	}
	b.dial = func(ctx context.Context, dest string) (net.Conn, error) {
		if dest != "origin.test:443" {
			return nil, denied
		}
		return net.Dial("tcp", "127.0.0.1:"+b.Origin)
	}
	return nil
}
func TestBrowserFixture(t *testing.T) {
	dir := os.Getenv("TEST_PROXY_ROOT")
	if dir == "" {
		t.SkipNow()
	}
	caddy.RegisterModule(browserFixture{})
	config, err := os.ReadFile(filepath.Join(dir, "caddy.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err = caddy.Load(config, true); err != nil {
		t.Fatal(err)
	}
	fmt.Println("FIXTURE_READY")
	io.Copy(io.Discard, os.Stdin)
	caddy.Stop()
}
