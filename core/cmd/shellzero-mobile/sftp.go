package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

const (
	maxSFTPListEntries   = 4000
	maxSFTPListPayload   = maxFrameBytes - 128*1024
	maxSFTPSymlinkStats  = 64
	defaultPreviewBytes  = 128 * 1024
	maxPreviewBytes      = 256 * 1024
	sftpTransferBufBytes = 32 * 1024
	sftpProgressInterval = 120 * time.Millisecond
)

type SFTPEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	Size      int64  `json:"size"`
	IsDir     bool   `json:"is_dir"`
	IsSymlink bool   `json:"is_symlink"`
	Mode      string `json:"mode"`
	ModTime   int64  `json:"mod_time"`
}

// getSFTP lazily initializes the SFTP subsystem WITHOUT holding sftpMu across
// network I/O and using lock-free s.ctx.Err() to avoid racing with session close.
func (s *mobileSession) getSFTP() (*sftp.Client, error) {
	if s.sshClient == nil {
		return nil, errors.New("SFTP is only available on active SSH sessions")
	}
	if s.ctx.Err() != nil {
		return nil, errors.New("session closed")
	}
	s.sftpMu.Lock()
	if s.sftpClient != nil {
		sc := s.sftpClient
		s.sftpMu.Unlock()
		return sc, nil
	}
	s.sftpMu.Unlock()

	sc, err := s.sshClient.OpenSFTP()
	if err != nil {
		return nil, err
	}

	s.sftpMu.Lock()
	if s.ctx.Err() != nil {
		s.sftpMu.Unlock()
		_ = sc.Close()
		return nil, errors.New("session closed")
	}
	if s.sftpClient != nil {
		existing := s.sftpClient
		s.sftpMu.Unlock()
		_ = sc.Close()
		return existing, nil
	}
	s.sftpClient = sc
	s.sftpMu.Unlock()
	return sc, nil
}

func (s *mobileSession) dropSFTP(sc *sftp.Client) {
	s.sftpMu.Lock()
	if s.sftpClient == sc && sc != nil {
		s.sftpClient = nil
		s.sftpMu.Unlock()
		_ = sc.Close()
		return
	}
	s.sftpMu.Unlock()
}

func shouldResetSFTP(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, sftp.ErrSSHFxConnectionLost) || errors.Is(err, sftp.ErrSSHFxNoConnection) {
		return true
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "connection lost") || strings.Contains(low, "closed")
}

func (d *daemon) registerSFTPCancel(reqID string, parent context.Context) (context.Context, func()) {
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithCancel(parent)
	if reqID == "" {
		return ctx, cancel
	}
	d.mu.Lock()
	if prev, ok := d.sftpCancels[reqID]; ok && prev != nil {
		prev()
	}
	d.sftpCancels[reqID] = cancel
	d.mu.Unlock()
	return ctx, func() {
		cancel()
		d.mu.Lock()
		delete(d.sftpCancels, reqID)
		d.mu.Unlock()
	}
}

func (d *daemon) cancelSFTP(reqID string) {
	if reqID == "" {
		return
	}
	d.mu.Lock()
	cancel := d.sftpCancels[reqID]
	delete(d.sftpCancels, reqID)
	d.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (d *daemon) emitSFTPErr(sessionID, reqID, msg string) {
	d.send(Outgoing{
		Type:    "sftp_err",
		ID:      sessionID,
		ReqID:   reqID,
		Message: msg,
	})
}

// validateLocalStagePath enforces that local staging files reside STRICTLY inside
// <TMPDIR>/sftp_stage (never creating arbitrary directories before validation,
// never following symlinks for parent or target leaf).
func validateLocalStagePath(raw string, mustExistRegular bool) (string, error) {
	p := strings.TrimSpace(raw)
	if p == "" || !filepath.IsAbs(p) {
		return "", errors.New("local staging path must be absolute")
	}
	clean := filepath.Clean(p)
	base := filepath.Base(clean)
	if base == "" || base == "." || base == ".." || base == string(filepath.Separator) || strings.ContainsRune(base, filepath.Separator) {
		return "", errors.New("invalid local staging filename")
	}
	parent := filepath.Dir(clean)

	roots := []string{}
	if td := os.Getenv("TMPDIR"); td != "" {
		roots = append(roots, filepath.Join(filepath.Clean(td), "sftp_stage"))
	}
	roots = append(roots, filepath.Join(filepath.Clean(os.TempDir()), "sftp_stage"))

	var matchedRoot string
	for _, root := range roots {
		cleanRoot := filepath.Clean(root)
		// Check lexical containment BEFORE creating anything on disk!
		if parent == cleanRoot {
			matchedRoot = cleanRoot
			break
		}
		if resRoot, err := filepath.EvalSymlinks(cleanRoot); err == nil && parent == resRoot {
			matchedRoot = resRoot
			break
		}
	}
	if matchedRoot == "" {
		return "", errors.New("local staging path must reside inside sftp_stage directory")
	}
	if err := os.MkdirAll(matchedRoot, 0o700); err != nil {
		return "", fmt.Errorf("create staging dir: %w", err)
	}
	resolvedRoot, err := filepath.EvalSymlinks(matchedRoot)
	if err != nil {
		return "", fmt.Errorf("resolve staging dir: %w", err)
	}
	finalPath := filepath.Join(resolvedRoot, base)
	fi, lerr := os.Lstat(finalPath)
	if lerr == nil {
		if fi.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("refusing symlink in local staging directory")
		}
		if mustExistRegular && !fi.Mode().IsRegular() {
			return "", errors.New("staged upload path must be a regular file")
		}
	} else if mustExistRegular {
		return "", fmt.Errorf("staged upload file not found: %w", lerr)
	}
	return finalPath, nil
}

// resolveRemotePath preserves exact filenames (including leading/trailing spaces!)
// and surfaces working-directory errors instead of silently falling back to "/".
func resolveRemotePath(sc *sftp.Client, raw string) (string, error) {
	if raw == "" || raw == "." || raw == "~" {
		wd, err := sc.Getwd()
		if err != nil || wd == "" {
			if raw == "" {
				return "/", nil
			}
			return "", fmt.Errorf("resolve remote working directory: %w", err)
		}
		return path.Clean(wd), nil
	}
	if strings.HasPrefix(raw, "~/") {
		wd, err := sc.Getwd()
		if err != nil || wd == "" {
			return "", fmt.Errorf("resolve remote home directory: %w", err)
		}
		return path.Clean(path.Join(wd, strings.TrimPrefix(raw, "~/"))), nil
	}
	if !strings.HasPrefix(raw, "/") {
		wd, err := sc.Getwd()
		if err != nil || wd == "" {
			return "", fmt.Errorf("resolve remote working directory: %w", err)
		}
		return path.Clean(path.Join(wd, raw)), nil
	}
	return path.Clean(raw), nil
}

func randomHexToken(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (d *daemon) handleSFTPList(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	ctx, done := d.registerSFTPCancel(msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		dir, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		infos, err := sc.ReadDir(dir)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if ctx.Err() != nil {
			return
		}

		entries := make([]SFTPEntry, 0, min(len(infos), maxSFTPListEntries))
		truncated := false
		symStats := 0
		for _, fi := range infos {
			if ctx.Err() != nil {
				return
			}
			if len(entries) >= maxSFTPListEntries {
				truncated = true
				break
			}
			name := fi.Name()
			if name == "." || name == ".." {
				continue
			}
			full := path.Join(dir, name)
			isSym := fi.Mode()&os.ModeSymlink != 0
			isDir := fi.IsDir()
			size := fi.Size()
			if isSym && symStats < maxSFTPSymlinkStats {
				symStats++
				if targetInfo, serr := sc.Stat(full); serr == nil {
					isDir = targetInfo.IsDir()
					if !isDir {
						size = targetInfo.Size()
					}
				}
			}
			entries = append(entries, SFTPEntry{
				Name:      name,
				Path:      full,
				Size:      size,
				IsDir:     isDir,
				IsSymlink: isSym,
				Mode:      fi.Mode().Perm().String(),
				ModTime:   fi.ModTime().Unix(),
			})
		}

		sort.Slice(entries, func(i, j int) bool {
			if entries[i].IsDir != entries[j].IsDir {
				return entries[i].IsDir
			}
			return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
		})

		// Guarantee encoded response always fits safely inside maxFrameBytes.
		for len(entries) > 0 {
			out := Outgoing{
				Type:      "sftp_list_ok",
				ID:        msg.ID,
				ReqID:     msg.ReqID,
				Path:      dir,
				Entries:   entries,
				Truncated: &truncated,
			}
			if raw, merr := json.Marshal(out); merr == nil && len(raw) <= maxSFTPListPayload {
				d.send(out)
				return
			}
			truncated = true
			entries = entries[:len(entries)/2]
		}
		d.send(Outgoing{
			Type:      "sftp_list_ok",
			ID:        msg.ID,
			ReqID:     msg.ReqID,
			Path:      dir,
			Entries:   []SFTPEntry{},
			Truncated: &truncated,
		})
	}()
}

func isLikelyBinary(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	if !utf8.Valid(sample) {
		trimmed := sample
		for k := 0; k < 3 && len(trimmed) > 0; k++ {
			trimmed = trimmed[:len(trimmed)-1]
			if utf8.Valid(trimmed) {
				sample = trimmed
				break
			}
		}
		if !utf8.Valid(sample) {
			return true
		}
	}
	ctrl := 0
	for _, b := range sample {
		if b < 0x20 && b != '\t' && b != '\n' && b != '\r' && b != '\f' {
			ctrl++
		}
	}
	return ctrl*10 > len(sample)
}

func (d *daemon) handleSFTPPreview(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	ctx, done := d.registerSFTPCancel(msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		remotePath, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		limit := msg.MaxBytes
		if limit <= 0 {
			limit = defaultPreviewBytes
		}
		if limit > maxPreviewBytes {
			limit = maxPreviewBytes
		}
		f, err := sc.Open(remotePath)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		stopCancel := context.AfterFunc(ctx, func() { _ = f.Close() })
		defer func() {
			stopCancel()
			_ = f.Close()
		}()

		var totalSize int64
		if st, serr := f.Stat(); serr == nil {
			totalSize = st.Size()
			if st.IsDir() {
				d.emitSFTPErr(msg.ID, msg.ReqID, "cannot preview a directory")
				return
			}
		}

		data, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if ctx.Err() != nil {
			return
		}
		truncated := len(data) > limit
		if truncated {
			data = data[:limit]
			for len(data) > 0 && !utf8.Valid(data) && len(data) > limit-4 {
				data = data[:len(data)-1]
			}
		}
		binaryFile := isLikelyBinary(data)
		text := ""
		if !binaryFile {
			text = string(data)
		}
		if totalSize == 0 {
			totalSize = int64(len(data))
		}
		d.send(Outgoing{
			Type:      "sftp_preview_ok",
			ID:        msg.ID,
			ReqID:     msg.ReqID,
			Path:      remotePath,
			Text:      text,
			Size:      totalSize,
			Truncated: &truncated,
			Binary:    &binaryFile,
		})
	}()
}

func (d *daemon) handleSFTPDownload(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	stagePath, err := validateLocalStagePath(msg.LocalPath, false)
	if err != nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
		return
	}
	ctx, done := d.registerSFTPCancel(msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		remotePath, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		rf, err := sc.Open(remotePath)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		stopCancel := context.AfterFunc(ctx, func() { _ = rf.Close() })
		defer func() {
			stopCancel()
			_ = rf.Close()
		}()

		var total int64
		if st, serr := rf.Stat(); serr == nil {
			if st.IsDir() {
				d.emitSFTPErr(msg.ID, msg.ReqID, "cannot download a directory directly")
				return
			}
			total = st.Size()
		}

		// Create exclusive temp file inside validated sftp_stage directory (O_CREATE|O_EXCL, 0600).
		lf, err := os.CreateTemp(filepath.Dir(stagePath), ".dl-*.part")
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("open local staging file: %v", err))
			return
		}
		partPath := lf.Name()
		_ = lf.Chmod(0o600)
		cleanupPart := true
		defer func() {
			if cleanupPart {
				_ = lf.Close()
				_ = os.Remove(partPath)
			}
		}()

		buf := make([]byte, sftpTransferBufBytes)
		var copied int64
		lastReport := time.Now()
		for {
			if ctx.Err() != nil {
				d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
				return
			}
			n, rerr := rf.Read(buf)
			if n > 0 {
				if _, werr := lf.Write(buf[:n]); werr != nil {
					d.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("write local file: %v", werr))
					return
				}
				copied += int64(n)
				if time.Since(lastReport) >= sftpProgressInterval {
					lastReport = time.Now()
					d.send(Outgoing{
						Type:       "sftp_progress",
						ID:         msg.ID,
						ReqID:      msg.ReqID,
						Op:         "download",
						Path:       remotePath,
						BytesDone:  copied,
						BytesTotal: total,
					})
				}
			}
			if rerr != nil {
				if errors.Is(rerr, io.EOF) {
					break
				}
				if ctx.Err() != nil {
					d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
					return
				}
				if shouldResetSFTP(rerr) {
					s.dropSFTP(sc)
				}
				d.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
				return
			}
		}
		if ctx.Err() != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
			return
		}
		if err := lf.Sync(); err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if err := lf.Close(); err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if ctx.Err() != nil {
			_ = os.Remove(partPath)
			d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
			return
		}
		if err := os.Rename(partPath, stagePath); err != nil {
			_ = os.Remove(partPath)
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		cleanupPart = false

		d.send(Outgoing{
			Type:       "sftp_transfer_ok",
			ID:         msg.ID,
			ReqID:      msg.ReqID,
			Op:         "download",
			Path:       remotePath,
			LocalPath:  stagePath,
			BytesDone:  copied,
			BytesTotal: copied,
		})
	}()
}

func (d *daemon) handleSFTPUpload(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	stagePath, err := validateLocalStagePath(msg.LocalPath, true)
	if err != nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
		return
	}
	ctx, done := d.registerSFTPCancel(msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		remotePath, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		lf, err := os.Open(stagePath)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("open staged upload: %v", err))
			return
		}
		defer lf.Close()
		var total int64
		if st, serr := lf.Stat(); serr == nil {
			total = st.Size()
		}

		// Upload atomically to an exclusive temporary file in the destination directory
		// so a cancel or network drop NEVER truncates or corrupts an existing remote file.
		tmpRemote := path.Join(path.Dir(remotePath), ".shellzero-up-"+randomHexToken(8)+".tmp")
		rf, err := sc.OpenFile(tmpRemote, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		stopCancel := context.AfterFunc(ctx, func() { _ = rf.Close() })
		cleanupTmp := true
		defer func() {
			stopCancel()
			if cleanupTmp {
				_ = rf.Close()
				_ = sc.Remove(tmpRemote)
			}
		}()

		buf := make([]byte, sftpTransferBufBytes)
		var copied int64
		lastReport := time.Now()
		for {
			if ctx.Err() != nil {
				d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
				return
			}
			n, rerr := lf.Read(buf)
			if n > 0 {
				if _, werr := rf.Write(buf[:n]); werr != nil {
					if ctx.Err() != nil {
						d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
						return
					}
					if shouldResetSFTP(werr) {
						s.dropSFTP(sc)
					}
					d.emitSFTPErr(msg.ID, msg.ReqID, werr.Error())
					return
				}
				copied += int64(n)
				if time.Since(lastReport) >= sftpProgressInterval {
					lastReport = time.Now()
					d.send(Outgoing{
						Type:       "sftp_progress",
						ID:         msg.ID,
						ReqID:      msg.ReqID,
						Op:         "upload",
						Path:       remotePath,
						BytesDone:  copied,
						BytesTotal: total,
					})
				}
			}
			if rerr != nil {
				if errors.Is(rerr, io.EOF) {
					break
				}
				d.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
				return
			}
		}
		if ctx.Err() != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
			return
		}
		if err := rf.Close(); err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		// Atomic POSIX rename replaces destination cleanly; fall back to standard Rename for SFTP servers without posix-rename@openssh.com.
		if err := sc.PosixRename(tmpRemote, remotePath); err != nil {
			if rerr := sc.Rename(tmpRemote, remotePath); rerr != nil {
				// Some SFTP v3 servers reject Rename when target already exists; replace only now that upload is 100% complete.
				if _, statErr := sc.Stat(remotePath); statErr == nil {
					_ = sc.Remove(remotePath)
					rerr = sc.Rename(tmpRemote, remotePath)
				}
				if rerr != nil {
					if shouldResetSFTP(rerr) {
						s.dropSFTP(sc)
					}
					d.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
					return
				}
			}
		}
		cleanupTmp = false
		d.send(Outgoing{
			Type:       "sftp_transfer_ok",
			ID:         msg.ID,
			ReqID:      msg.ReqID,
			Op:         "upload",
			Path:       remotePath,
			LocalPath:  stagePath,
			BytesDone:  copied,
			BytesTotal: copied,
		})
	}()
}

func (d *daemon) handleSFTPMkdir(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	go func() {
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if err := sc.Mkdir(target); err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		d.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Op:    "mkdir",
			Path:  target,
		})
	}()
}

func (d *daemon) handleSFTPRename(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	go func() {
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		oldPath, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		newPath, err := resolveRemotePath(sc, msg.NewPath)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if oldPath == "/" || newPath == "/" || oldPath == newPath {
			d.emitSFTPErr(msg.ID, msg.ReqID, "invalid rename target")
			return
		}
		if err := sc.Rename(oldPath, newPath); err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		d.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Op:    "rename",
			Path:  newPath,
		})
	}()
}

func (d *daemon) handleSFTPDelete(msg Incoming) {
	s := d.get(msg.ID)
	if s == nil {
		d.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	go func() {
		sc, err := s.getSFTP()
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if target == "/" {
			d.emitSFTPErr(msg.ID, msg.ReqID, "refusing to delete root directory")
			return
		}
		if msg.IsDir {
			err = sc.RemoveDirectory(target)
		} else {
			err = sc.Remove(target)
		}
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			d.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		d.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Op:    "delete",
			Path:  target,
		})
	}()
}
