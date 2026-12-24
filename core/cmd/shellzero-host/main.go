// Command shellzero-host is ShellZero's lightweight open-source companion host
// (~4 MB single binary) bridging the browser extension (Chrome, Edge, Firefox)
// to real local PTYs and native SSH2 connections.
//
// Modes:
//   - Default (no flags): Browser Native Messaging stdio protocol (4-byte LE JSON).
//   - --ws 127.0.0.1:47321: Loopback-only WebSocket bridge protected by a random
//     bearer token (convenient for testing or running before manifest install).
package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"

	"github.com/gorilla/websocket"

	"github.com/keyrook/shellzero/core/pkg/hostproto"
)

func main() {
	wsAddr := flag.String("ws", "", "run loopback WebSocket bridge instead of Native Messaging (e.g. 127.0.0.1:47321)")
	wsToken := flag.String("token", "", "optional shared bearer token for --ws mode (random 32-byte hex if omitted)")
	showVersion := flag.Bool("version", false, "print shellzero-host version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("shellzero-host/%s\n", hostproto.HostVersion)
		return
	}

	if *wsAddr != "" {
		if err := runWebSocket(*wsAddr, *wsToken); err != nil {
			log.Fatalf("shellzero-host: %v", err)
		}
		return
	}

	if err := runNativeMessaging(); err != nil && !errors.Is(err, io.EOF) {
		log.Fatalf("shellzero-host: %v", err)
	}
}

func runNativeMessaging() error {
	router := hostproto.NewRouter(func(msg hostproto.Outgoing) error {
		return hostproto.WriteNativeMessage(os.Stdout, msg)
	})
	defer router.CloseAll()

	for {
		msg, err := hostproto.ReadNativeMessage(os.Stdin)
		if err != nil {
			return err
		}
		router.Handle(msg)
	}
}

func runWebSocket(addr, token string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("invalid --ws address %q: %w", addr, err)
	}
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return fmt.Errorf("refusing to bind --ws to non-loopback address %q", addr)
	}

	if token == "" {
		var rnd [32]byte
		if _, err := rand.Read(rnd[:]); err != nil {
			return err
		}
		token = hex.EncodeToString(rnd[:])
	}

	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			origin := r.Header.Get("Origin")
			if origin == "" {
				return true
			}
			return strings.HasPrefix(origin, "chrome-extension://") ||
				strings.HasPrefix(origin, "moz-extension://") ||
				strings.HasPrefix(origin, "extension://") ||
				strings.HasPrefix(origin, "http://127.0.0.1") ||
				strings.HasPrefix(origin, "http://localhost")
		},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		got := r.URL.Query().Get("token")
		if got == "" {
			if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
				got = strings.TrimPrefix(auth, "Bearer ")
			}
		}
		if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		conn.SetReadLimit(2 * 1024 * 1024)

		var writeMu sync.Mutex
		router := hostproto.NewRouter(func(msg hostproto.Outgoing) error {
			writeMu.Lock()
			defer writeMu.Unlock()
			return conn.WriteJSON(msg)
		})
		defer router.CloseAll()

		for {
			var msg hostproto.Incoming
			if err := conn.ReadJSON(&msg); err != nil {
				return
			}
			router.Handle(msg)
		}
	})

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "ShellZero Host WebSocket ready:\n  ws://%s/ws?token=%s\n", ln.Addr().String(), token)
	return http.Serve(ln, mux)
}
