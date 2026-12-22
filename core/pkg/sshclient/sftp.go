package sshclient

import (
	"errors"
	"fmt"

	"github.com/pkg/sftp"
)

// OpenSFTP opens a new SFTP subsystem channel multiplexed over the active SSH2
// connection (including through any configured ProxyJump bastion).
func (c *Client) OpenSFTP() (*sftp.Client, error) {
	conn := c.SSHClient()
	if conn == nil {
		return nil, errors.New("sshclient: session closed")
	}
	sc, err := sftp.NewClient(conn)
	if err != nil {
		return nil, fmt.Errorf("sshclient: open sftp subsystem: %w", err)
	}
	return sc, nil
}
