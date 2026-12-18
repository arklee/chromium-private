package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
)

func init() { caddy.RegisterModule(Gateway{}) }

type usage struct {
	Active   int    `json:"active"`
	Upload   uint64 `json:"upload_bytes"`
	Download uint64 `json:"download_bytes"`
}
type session struct {
	name, hash string
	cancel     context.CancelFunc
	up, down   atomic.Uint64
}
type runtimeState struct {
	sync.Mutex
	sessions map[*session]bool
	usage    map[string]usage
}
type Gateway struct {
	Accounts string `json:"accounts"`
	Stats    string `json:"stats,omitempty"`
	state    *runtimeState
	dial     func(context.Context, string) (net.Conn, error)
}

func (Gateway) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{ID: "http.handlers.desktop_proxy", New: func() caddy.Module { return new(Gateway) }}
}
func (g *Gateway) Provision(ctx caddy.Context) error {
	if _, err := os.ReadDir(g.Accounts); err != nil {
		return err
	}
	g.state = &runtimeState{sessions: make(map[*session]bool), usage: make(map[string]usage)}
	if g.Stats != "" {
		b, err := os.ReadFile(g.Stats)
		if err == nil {
			if err = json.Unmarshal(b, &g.state.usage); err != nil {
				return err
			}
			if g.state.usage == nil {
				return errors.New("invalid usage file")
			}
			for name, v := range g.state.usage {
				v.Active = 0
				g.state.usage[name] = v
			}
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	g.dial = dialPublic
	go func() {
		tick := time.NewTicker(5 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				g.snapshot(true)
				return
			case <-tick.C:
				g.snapshot(false)
			}
		}
	}()
	return nil
}
func (g *Gateway) snapshot(stop bool) {
	st := g.state
	st.Lock()
	totals := make(map[string]usage, len(st.usage))
	for name, v := range st.usage {
		totals[name] = v
	}
	for s := range st.sessions {
		a, e := load(g.Accounts, s.name)
		if stop || e != nil || !a.valid() || s.hash != a.Digest {
			s.cancel()
		}
		v := totals[s.name]
		v.Active++
		v.Upload += s.up.Load()
		v.Download += s.down.Load()
		totals[s.name] = v
	}
	st.Unlock()
	if g.Stats != "" {
		if err := store(g.Stats, totals); err != nil {
			caddy.Log().Error("Cannot write proxy usage file")
		}
	}
}
func (g *Gateway) acquire(parent context.Context, name string, a account) (context.Context, *session, func()) {
	st := g.state
	st.Lock()
	defer st.Unlock()
	count := 0
	for s := range st.sessions {
		if s.name == name {
			count++
		}
	}
	if count >= a.Limit {
		return nil, nil, nil
	}
	ctx, cancel := context.WithCancel(parent)
	s := &session{name: name, hash: a.Digest, cancel: cancel}
	st.sessions[s] = true
	return ctx, s, func() {
		cancel()
		st.Lock()
		defer st.Unlock()
		delete(st.sessions, s)
		v := st.usage[name]
		v.Upload += s.up.Load()
		v.Download += s.down.Load()
		st.usage[name] = v
	}
}

// Count payload only; no URLs, destination names or credentials are retained.
type meter struct {
	io.Writer
	n     *atomic.Uint64
	flush func() error
}

func (m meter) Write(p []byte) (int, error) {
	n, err := m.Writer.Write(p)
	m.n.Add(uint64(n))
	if err == nil && m.flush != nil {
		err = m.flush()
	}
	return n, err
}
func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request, _ caddyhttp.Handler) error {
	if r.TLS == nil {
		w.WriteHeader(403)
		return nil
	}
	proxyAuth := r.Header.Get("Proxy-Authorization")
	r.Header.Del("Proxy-Authorization")
	auth := http.Request{Header: http.Header{"Authorization": []string{proxyAuth}}}
	name, password, ok := auth.BasicAuth()
	a, err := load(g.Accounts, name)
	if !ok || err != nil || !a.matches(password) {
		w.Header().Set("Proxy-Authenticate", `Basic realm="Desktop HTTPS proxy"`)
		w.WriteHeader(407)
		return nil
	}
	ctx, s, release := g.acquire(r.Context(), name, a)
	if release == nil {
		w.WriteHeader(429)
		return nil
	}
	defer release()
	if r.Method != http.MethodConnect {
		g.forwardHTTP(w, r.WithContext(ctx), s)
		return nil
	}
	if _, port, e := net.SplitHostPort(r.Host); e != nil || port != "443" {
		w.WriteHeader(403)
		return nil
	}
	remote, err := g.dial(ctx, r.Host)
	if err != nil {
		fail(w, err)
		return nil
	}
	defer remote.Close()
	stop := context.AfterFunc(ctx, func() { remote.Close() })
	defer stop()
	remote.SetDeadline(time.Now().Add(12 * time.Hour))
	var reader io.Reader = r.Body
	out := meter{Writer: w, n: &s.down}
	rc := http.NewResponseController(w)
	if r.ProtoMajor == 1 {
		client, buf, e := rc.Hijack()
		if e != nil {
			w.WriteHeader(500)
			return nil
		}
		defer client.Close()
		if _, e = buf.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n"); e != nil || buf.Flush() != nil {
			return nil
		}
		reader = buf.Reader
		out.Writer = client
		client.SetDeadline(time.Now().Add(12 * time.Hour))
		cancel := context.AfterFunc(ctx, func() { client.Close() })
		defer cancel()
	} else {
		w.WriteHeader(200)
		if rc.Flush() != nil {
			return nil
		}
		out.flush = rc.Flush
	}
	go func() {
		_, e := io.Copy(meter{Writer: remote, n: &s.up}, reader)
		if tcp, ok := remote.(*net.TCPConn); ok && e == nil {
			tcp.CloseWrite()
		} else {
			remote.Close()
		}
	}()
	io.Copy(out, remote)
	return nil
}
func fail(w http.ResponseWriter, err error) {
	if errors.Is(err, denied) {
		w.WriteHeader(403)
	} else {
		w.WriteHeader(502)
	}
}
func (g *Gateway) forwardHTTP(w http.ResponseWriter, r *http.Request, s *session) {
	// HTTP/2 supplies :authority rather than an absolute request URI.
	if (r.ProtoMajor == 1 && r.URL.Scheme != "http") || r.Host == "" || r.URL.User != nil ||
		strings.ContainsAny(r.Host, "/@% ") || r.Method == "TRACE" || r.Header.Get("Upgrade") != "" {
		w.WriteHeader(403)
		return
	}
	t := &http.Transport{DisableKeepAlives: true, DisableCompression: true, ResponseHeaderTimeout: 30 * time.Second,
		DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
			if _, port, e := net.SplitHostPort(addr); e != nil || port != "80" {
				return nil, denied
			}
			c, err := g.dial(ctx, addr)
			if err == nil {
				c.SetDeadline(time.Now().Add(10 * time.Minute))
			}
			return c, err
		}}
	if r.Body != nil {
		r.Body = struct {
			io.Reader
			io.Closer
		}{io.TeeReader(r.Body, meter{Writer: io.Discard, n: &s.up}), r.Body}
	}
	p := httputil.ReverseProxy{Transport: t, Rewrite: func(pr *httputil.ProxyRequest) {
		pr.Out.URL.Scheme = "http"
		pr.Out.URL.Host = r.Host
		pr.Out.Host = r.Host
		pr.Out.Header.Del("Proxy-Authorization")
	}, ModifyResponse: func(res *http.Response) error {
		res.Body = struct {
			io.Reader
			io.Closer
		}{io.TeeReader(res.Body, meter{Writer: io.Discard, n: &s.down}), res.Body}
		return nil
	}, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) { fail(w, err) }}
	p.ServeHTTP(w, r)
}
