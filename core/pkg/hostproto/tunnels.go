package hostproto

import (
	"encoding/json"

	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

func (r *Router) handleTunnelStart(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil || s.tunnels == nil {
		r.send(Outgoing{
			Type:    "tunnel_err",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Message: "Port forwarding is only available on active SSH sessions",
		})
		return
	}
	if msg.Tunnel == nil {
		r.send(Outgoing{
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
			r.send(Outgoing{
				Type:    "tunnel_err",
				ID:      msg.ID,
				ReqID:   msg.ReqID,
				Message: err.Error(),
			})
			return
		}
		r.send(Outgoing{
			Type:    "tunnel_list_ok",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Tunnels: s.tunnels.List(),
		})
	}()
}

// handleTunnelStop runs off the command loop so stopping a remote (-R) listener
// never blocks terminal input or other sessions while awaiting cancel-tcpip-forward.
func (r *Router) handleTunnelStop(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil || s.tunnels == nil {
		r.send(Outgoing{
			Type:    "tunnel_list_ok",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Tunnels: []sshclient.TunnelStatus{},
		})
		return
	}
	go func() {
		s.tunnels.Stop(msg.TunnelID)
		r.send(Outgoing{
			Type:    "tunnel_list_ok",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Tunnels: s.tunnels.List(),
		})
	}()
}

func (r *Router) handleTunnelList(msg Incoming) {
	s := r.getSession(msg.ID)
	list := []sshclient.TunnelStatus{}
	if s != nil && s.tunnels != nil {
		list = s.tunnels.List()
	}
	r.send(Outgoing{
		Type:    "tunnel_list_ok",
		ID:      msg.ID,
		ReqID:   msg.ReqID,
		Tunnels: list,
	})
}

func (r *Router) sendBoundedKnownHosts(sessionID, reqID string, entries []sshclient.KnownHostEntry) {
	if entries == nil {
		entries = []sshclient.KnownHostEntry{}
	}
	truncated := false
	for {
		out := Outgoing{
			Type:       "known_hosts_data",
			ID:         sessionID,
			ReqID:      reqID,
			KnownHosts: entries,
			Truncated:  boolPtrIf(truncated),
		}
		if raw, err := json.Marshal(out); err == nil && len(raw) <= maxNativeSafeBytes {
			r.send(out)
			return
		}
		if len(entries) == 0 {
			r.send(Outgoing{Type: "known_hosts_data", ID: sessionID, ReqID: reqID, KnownHosts: []sshclient.KnownHostEntry{}})
			return
		}
		truncated = true
		entries = entries[:len(entries)/2]
	}
}

func (r *Router) handleKnownHostsList(msg Incoming) {
	entries, err := sshclient.ListKnownHosts(r.knownHostsPath())
	if err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: err.Error()})
		return
	}
	r.sendBoundedKnownHosts(msg.ID, msg.ReqID, entries)
}

func (r *Router) handleKnownHostsRemove(msg Incoming) {
	khPath := r.knownHostsPath()
	if err := sshclient.RemoveKnownHost(khPath, msg.Line, msg.Host, msg.Marker, msg.TrustFingerprint); err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: err.Error()})
		return
	}
	entries, err := sshclient.ListKnownHosts(khPath)
	if err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: err.Error()})
		return
	}
	r.sendBoundedKnownHosts(msg.ID, msg.ReqID, entries)
}

func (r *Router) handleSSHHostsReload(msg Incoming) {
	hosts := r.discoverOpenSSHHosts()
	truncated := false
	for {
		out := Outgoing{
			Type:      "ssh_hosts_data",
			ReqID:     msg.ReqID,
			SSHHosts:  hosts,
			Truncated: boolPtrIf(truncated),
		}
		if raw, err := json.Marshal(out); err == nil && len(raw) <= maxNativeSafeBytes {
			r.send(out)
			return
		}
		if len(hosts) == 0 {
			r.send(Outgoing{Type: "ssh_hosts_data", ReqID: msg.ReqID})
			return
		}
		truncated = true
		hosts = hosts[:len(hosts)/2]
	}
}
