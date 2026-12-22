package main

import (
	"os"
	"path/filepath"

	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

func (d *daemon) handleTunnelStart(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil || s.tunnels == nil {
		d.send(Outgoing{
			Type:    "tunnel_err",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Message: "Port forwarding is only available on active SSH sessions",
		})
		return
	}
	if msg.Tunnel == nil {
		d.send(Outgoing{
			Type:    "tunnel_err",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Message: "missing tunnel specification",
		})
		return
	}
	spec := *msg.Tunnel
	go func() {
		if _, err := s.tunnels.Start(spec); err != nil {
			d.send(Outgoing{
				Type:    "tunnel_err",
				ID:      msg.ID,
				ReqID:   msg.ReqID,
				Message: err.Error(),
			})
			return
		}
		d.send(Outgoing{
			Type:    "tunnel_list",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Tunnels: s.tunnels.List(),
		})
	}()
}

// handleTunnelStop runs off the daemon stdin command loop so closing a remote
// (-R) SSH listener (which awaits a cancel-tcpip-forward reply) never stalls
// terminal I/O or other sessions.
func (d *daemon) handleTunnelStop(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil || s.tunnels == nil {
		d.send(Outgoing{
			Type:    "tunnel_list",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Tunnels: []sshclient.TunnelStatus{},
		})
		return
	}
	go func() {
		s.tunnels.Stop(msg.TunnelID)
		d.send(Outgoing{
			Type:    "tunnel_list",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Tunnels: s.tunnels.List(),
		})
	}()
}

func (d *daemon) handleTunnelList(msg Incoming) {
	s := d.get(msg.ID)
	var list []sshclient.TunnelStatus
	if s != nil && s.tunnels != nil {
		list = s.tunnels.List()
	} else {
		list = []sshclient.TunnelStatus{}
	}
	d.send(Outgoing{
		Type:    "tunnel_list",
		ID:      msg.ID,
		ReqID:   msg.ReqID,
		Tunnels: list,
	})
}

func resolveKnownHostsPath(raw string) string {
	if raw != "" {
		return raw
	}
	if h := os.Getenv("HOME"); h != "" {
		return filepath.Join(h, ".ssh", "known_hosts")
	}
	return ""
}

func (d *daemon) handleKnownHostsList(msg Incoming) {
	khPath := resolveKnownHostsPath(msg.KnownHostsPath)
	entries, err := sshclient.ListKnownHosts(khPath)
	if err != nil {
		d.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: err.Error()})
		return
	}
	if entries == nil {
		entries = []sshclient.KnownHostEntry{}
	}
	d.send(Outgoing{
		Type:       "known_hosts_data",
		ID:         msg.ID,
		ReqID:      msg.ReqID,
		KnownHosts: entries,
	})
}

func (d *daemon) handleKnownHostsRemove(msg Incoming) {
	khPath := resolveKnownHostsPath(msg.KnownHostsPath)
	if err := sshclient.RemoveKnownHost(khPath, msg.Line, msg.Host, msg.Marker, msg.TrustFingerprint); err != nil {
		d.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: err.Error()})
		return
	}
	entries, err := sshclient.ListKnownHosts(khPath)
	if err != nil {
		d.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: err.Error()})
		return
	}
	if entries == nil {
		entries = []sshclient.KnownHostEntry{}
	}
	d.send(Outgoing{
		Type:       "known_hosts_data",
		ID:         msg.ID,
		ReqID:      msg.ReqID,
		KnownHosts: entries,
	})
}
