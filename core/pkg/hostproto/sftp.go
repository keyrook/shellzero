package hostproto

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

const (
	maxSFTPListEntries      = 2500
	maxSFTPListPayload      = maxNativeMsgBytes - 128*1024
	maxSFTPSymlinkStats     = 64
	defaultSFTPPreviewBytes = 64 * 1024
	maxSFTPPreviewBytes     = 128 * 1024
	sftpDownloadChunkBytes  = 256 * 1024 // ~342 KiB base64 JSON — safely under Chrome's 1 MiB Native Messaging cap
	maxSFTPTransferBytes    = 128 * 1024 * 1024
	maxConcurrentUploads    = 8
)

func compositeReqKey(sessionID, reqID string) string {
	return sessionID + "\x00" + reqID
}

type sftpUploadState struct {
	mu          sync.Mutex
	reqID       string
	sessionID   string
	session     *hostSession
	ctx         context.Context
	cancel      context.CancelFunc
	aborted     atomic.Bool
	ready       bool
	inFlight    bool
	sc          *sftp.Client
	remoteFinal string
	remoteTmp   string
	file        *sftp.File
	nextSeq     int
	written     int64
	declared    int64
	closed      bool
}

// abort never blocks on in-flight network writes or remote Remove calls.
// When removeRemote is true and the session is still alive, temp cleanup runs
// asynchronously in a goroutine.
func (u *sftpUploadState) abort(removeRemote bool) {
	if !u.aborted.CompareAndSwap(false, true) {
		return
	}
	if u.cancel != nil {
		u.cancel()
	}
	go func() {
		u.mu.Lock()
		u.closed = true
		f := u.file
		u.file = nil
		sc := u.sc
		tmp := u.remoteTmp
		u.remoteTmp = ""
		u.mu.Unlock()

		if f != nil {
			_ = f.Close()
		}
		if removeRemote && sc != nil && tmp != "" && (u.session == nil || u.session.ctx.Err() == nil) {
			_ = sc.Remove(tmp)
		}
	}()
}

// getSFTP lazily opens the SFTP subsystem WITHOUT holding sftpMu across network I/O.
func (s *hostSession) getSFTP() (*sftp.Client, error) {
	if s.sshClient == nil {
		return nil, errors.New("SFTP is only available on active SSH sessions")
	}
	if s.ctx.Err() != nil {
		return nil, errors.New("session closed")
	}
	s.sftpMu.Lock()
	if s.sftpCli != nil {
		sc := s.sftpCli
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
	if s.sftpCli != nil {
		existing := s.sftpCli
		s.sftpMu.Unlock()
		_ = sc.Close()
		return existing, nil
	}
	s.sftpCli = sc
	s.sftpMu.Unlock()
	return sc, nil
}

func (s *hostSession) dropSFTP(sc *sftp.Client) {
	s.sftpMu.Lock()
	if s.sftpCli == sc && sc != nil {
		s.sftpCli = nil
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

func (r *Router) registerSFTPCancel(sessionID, reqID string, parent context.Context) (context.Context, func()) {
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithCancel(parent)
	if reqID == "" {
		return ctx, cancel
	}
	key := compositeReqKey(sessionID, reqID)
	r.mu.Lock()
	if prev, ok := r.sftpCancels[key]; ok && prev != nil {
		prev()
	}
	r.sftpCancels[key] = cancel
	r.mu.Unlock()
	return ctx, func() {
		cancel()
		r.mu.Lock()
		delete(r.sftpCancels, key)
		r.mu.Unlock()
	}
}

func (r *Router) cancelSFTP(sessionID, reqID string) {
	if reqID == "" {
		return
	}
	var cancels []context.CancelFunc
	var ups []*sftpUploadState

	r.mu.Lock()
	if sessionID != "" {
		key := compositeReqKey(sessionID, reqID)
		if fn, ok := r.sftpCancels[key]; ok {
			cancels = append(cancels, fn)
			delete(r.sftpCancels, key)
		}
		if u, ok := r.uploads[key]; ok {
			ups = append(ups, u)
			delete(r.uploads, key)
		}
	} else {
		suffix := "\x00" + reqID
		for k, fn := range r.sftpCancels {
			if strings.HasSuffix(k, suffix) {
				cancels = append(cancels, fn)
				delete(r.sftpCancels, k)
			}
		}
		for k, u := range r.uploads {
			if strings.HasSuffix(k, suffix) {
				ups = append(ups, u)
				delete(r.uploads, k)
			}
		}
	}
	r.mu.Unlock()

	for _, fn := range cancels {
		if fn != nil {
			fn()
		}
	}
	for _, u := range ups {
		u.abort(true)
	}
}

func (r *Router) abortSessionUploads(sessionID string) {
	if sessionID == "" {
		return
	}
	r.mu.Lock()
	var victims []*sftpUploadState
	for k, u := range r.uploads {
		if u.sessionID == sessionID {
			victims = append(victims, u)
			delete(r.uploads, k)
		}
	}
	r.mu.Unlock()
	for _, u := range victims {
		u.abort(false)
	}
}

func (r *Router) emitSFTPErr(sessionID, reqID, msg string) {
	r.send(Outgoing{
		Type:    "sftp_err",
		ID:      sessionID,
		ReqID:   reqID,
		Message: msg,
	})
}

// resolveRemotePath preserves exact filenames (including leading/trailing spaces)
// and surfaces Getwd errors instead of silently substituting "/".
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

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func isLikelyBinary(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	if bytes.IndexByte(data, 0) >= 0 {
		return true
	}
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	ctrl := 0
	for _, b := range sample {
		if b < 0x20 && b != '\n' && b != '\r' && b != '\t' && b != '\f' {
			ctrl++
		}
	}
	return ctrl*100/len(sample) > 15
}

func trimValidUTF8Prefix(b []byte) []byte {
	for len(b) > 0 && !utf8.Valid(b) {
		b = b[:len(b)-1]
	}
	return b
}

func (r *Router) handleSFTPList(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	ctx, done := r.registerSFTPCancel(msg.ID, msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		dir, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		infos, err := sc.ReadDir(dir)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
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

		// Guarantee encoded response always fits safely inside Chrome's 1 MiB Native Messaging cap.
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
				r.send(out)
				return
			}
			truncated = true
			entries = entries[:len(entries)/2]
		}
		r.send(Outgoing{
			Type:      "sftp_list_ok",
			ID:        msg.ID,
			ReqID:     msg.ReqID,
			Path:      dir,
			Entries:   []SFTPEntry{},
			Truncated: &truncated,
		})
	}()
}

func (r *Router) handleSFTPPreview(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	if msg.Path == "" {
		r.emitSFTPErr(msg.ID, msg.ReqID, "missing remote file path")
		return
	}
	maxBytes := msg.MaxBytes
	if maxBytes <= 0 {
		maxBytes = defaultSFTPPreviewBytes
	}
	if maxBytes > maxSFTPPreviewBytes {
		maxBytes = maxSFTPPreviewBytes
	}

	ctx, done := r.registerSFTPCancel(msg.ID, msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		fi, err := sc.Stat(target)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if fi.IsDir() {
			r.emitSFTPErr(msg.ID, msg.ReqID, "cannot preview a directory")
			return
		}
		f, err := sc.Open(target)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		stopClose := context.AfterFunc(ctx, func() { _ = f.Close() })
		defer func() {
			stopClose()
			_ = f.Close()
		}()

		raw, err := io.ReadAll(io.LimitReader(f, int64(maxBytes)+1))
		if err != nil && !errors.Is(err, io.EOF) {
			if ctx.Err() != nil {
				return
			}
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if ctx.Err() != nil {
			return
		}

		truncated := len(raw) > maxBytes
		if truncated {
			raw = raw[:maxBytes]
		}
		binaryFile := isLikelyBinary(raw)
		content := ""
		if !binaryFile {
			if truncated {
				raw = trimValidUTF8Prefix(raw)
			}
			content = strings.ToValidUTF8(string(raw), "\uFFFD")
		}
		r.send(Outgoing{
			Type:      "sftp_preview_ok",
			ID:        msg.ID,
			ReqID:     msg.ReqID,
			Path:      target,
			Content:   content,
			Truncated: &truncated,
			Binary:    &binaryFile,
			Size:      fi.Size(),
		})
	}()
}

func (r *Router) handleSFTPDownload(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	if msg.Path == "" {
		r.emitSFTPErr(msg.ID, msg.ReqID, "missing remote file path")
		return
	}
	ctx, done := r.registerSFTPCancel(msg.ID, msg.ReqID, s.ctx)
	go func() {
		defer done()
		sc, err := s.getSFTP()
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		fi, err := sc.Stat(target)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if fi.IsDir() {
			r.emitSFTPErr(msg.ID, msg.ReqID, "cannot download a directory")
			return
		}
		if fi.Size() > maxSFTPTransferBytes {
			r.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("file exceeds %d MiB transfer cap", maxSFTPTransferBytes/(1024*1024)))
			return
		}

		f, err := sc.Open(target)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		stopClose := context.AfterFunc(ctx, func() { _ = f.Close() })
		defer func() {
			stopClose()
			_ = f.Close()
		}()

		buf := make([]byte, sftpDownloadChunkBytes)
		var offset int64
		seq := 0
		name := path.Base(target)
		total := fi.Size()

		for {
			if ctx.Err() != nil {
				r.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
				return
			}
			n, rerr := f.Read(buf)
			if n > 0 {
				offset += int64(n)
				if offset > maxSFTPTransferBytes {
					r.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("file exceeds %d MiB transfer cap", maxSFTPTransferBytes/(1024*1024)))
					return
				}
				eof := errors.Is(rerr, io.EOF)
				r.send(Outgoing{
					Type:   "sftp_download_chunk",
					ID:     msg.ID,
					ReqID:  msg.ReqID,
					Path:   target,
					Name:   name,
					Seq:    seq,
					Offset: offset,
					Total:  total,
					Data:   base64.StdEncoding.EncodeToString(buf[:n]),
					EOF:    eof,
				})
				seq++
				if eof {
					return
				}
			}
			if rerr != nil {
				if errors.Is(rerr, io.EOF) {
					r.send(Outgoing{
						Type:   "sftp_download_chunk",
						ID:     msg.ID,
						ReqID:  msg.ReqID,
						Path:   target,
						Name:   name,
						Seq:    seq,
						Offset: offset,
						Total:  total,
						Data:   "",
						EOF:    true,
					})
					return
				}
				if ctx.Err() != nil {
					r.emitSFTPErr(msg.ID, msg.ReqID, "transfer cancelled")
					return
				}
				if shouldResetSFTP(rerr) {
					s.dropSFTP(sc)
				}
				r.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
				return
			}
		}
	}()
}

func (r *Router) handleSFTPUploadStart(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	if msg.ReqID == "" || msg.Path == "" {
		r.emitSFTPErr(msg.ID, msg.ReqID, "sftp_upload_start requires req_id and path")
		return
	}
	if msg.Total < 0 || msg.Total > maxSFTPTransferBytes {
		r.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("upload exceeds %d MiB cap", maxSFTPTransferBytes/(1024*1024)))
		return
	}

	key := compositeReqKey(msg.ID, msg.ReqID)
	upCtx, upCancel := context.WithCancel(s.ctx)
	st := &sftpUploadState{
		reqID:     msg.ReqID,
		sessionID: msg.ID,
		session:   s,
		ctx:       upCtx,
		cancel:    upCancel,
		declared:  msg.Total,
	}

	// Reserve upload slot synchronously BEFORE launching async OpenFile so a cancel
	// arriving prior to sftp_upload_ready always finds and aborts this reservation.
	r.mu.Lock()
	if len(r.uploads) >= maxConcurrentUploads {
		r.mu.Unlock()
		upCancel()
		r.emitSFTPErr(msg.ID, msg.ReqID, "too many concurrent uploads")
		return
	}
	if _, dup := r.uploads[key]; dup {
		r.mu.Unlock()
		upCancel()
		r.emitSFTPErr(msg.ID, msg.ReqID, "duplicate upload req_id")
		return
	}
	r.uploads[key] = st
	r.mu.Unlock()

	releaseOnFail := func(errMsg string) {
		r.mu.Lock()
		if cur, ok := r.uploads[key]; ok && cur == st {
			delete(r.uploads, key)
		}
		r.mu.Unlock()
		st.abort(true)
		if errMsg != "" {
			r.emitSFTPErr(msg.ID, msg.ReqID, errMsg)
		}
	}

	go func() {
		if st.aborted.Load() || upCtx.Err() != nil {
			releaseOnFail("")
			return
		}
		sc, err := s.getSFTP()
		if err != nil {
			releaseOnFail(err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			releaseOnFail(err.Error())
			return
		}
		if target == "/" {
			releaseOnFail("invalid remote upload target")
			return
		}
		if fi, serr := sc.Stat(target); serr == nil && fi.IsDir() {
			releaseOnFail("cannot overwrite a directory with a file")
			return
		}
		if st.aborted.Load() || upCtx.Err() != nil {
			releaseOnFail("")
			return
		}

		dir := path.Dir(target)
		tmpRemote := path.Join(dir, ".shellzero-up-"+randomHex(8)+".tmp")
		f, err := sc.OpenFile(tmpRemote, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
		if err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			releaseOnFail(err.Error())
			return
		}

		st.mu.Lock()
		if st.aborted.Load() || st.closed || upCtx.Err() != nil {
			st.mu.Unlock()
			_ = f.Close()
			_ = sc.Remove(tmpRemote)
			releaseOnFail("")
			return
		}
		st.sc = sc
		st.remoteFinal = target
		st.remoteTmp = tmpRemote
		st.file = f
		st.ready = true
		st.mu.Unlock()

		// Ensure cancel closes file handle even if a chunk write is blocked.
		context.AfterFunc(upCtx, func() { _ = f.Close() })

		r.send(Outgoing{
			Type:  "sftp_upload_ready",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Path:  target,
		})
	}()
}

func (r *Router) handleSFTPUploadChunk(msg Incoming) {
	key := compositeReqKey(msg.ID, msg.ReqID)
	r.mu.Lock()
	st := r.uploads[key]
	r.mu.Unlock()
	if st == nil || st.sessionID != msg.ID {
		r.emitSFTPErr(msg.ID, msg.ReqID, "no active upload for req_id")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(msg.Data)
	if err != nil {
		r.cancelSFTP(msg.ID, msg.ReqID)
		r.emitSFTPErr(msg.ID, msg.ReqID, "invalid base64 upload chunk")
		return
	}

	go func() {
		st.mu.Lock()
		if st.aborted.Load() || st.closed || !st.ready || st.file == nil {
			st.mu.Unlock()
			return
		}
		if st.inFlight {
			st.mu.Unlock()
			r.cancelSFTP(msg.ID, msg.ReqID)
			r.emitSFTPErr(msg.ID, msg.ReqID, "concurrent upload chunks without waiting for ack")
			return
		}
		if msg.Seq != st.nextSeq {
			st.mu.Unlock()
			r.cancelSFTP(msg.ID, msg.ReqID)
			r.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("out-of-order upload chunk (got %d, want %d)", msg.Seq, st.nextSeq))
			return
		}
		if st.written+int64(len(raw)) > maxSFTPTransferBytes {
			st.mu.Unlock()
			r.cancelSFTP(msg.ID, msg.ReqID)
			r.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("upload exceeds %d MiB cap", maxSFTPTransferBytes/(1024*1024)))
			return
		}
		st.inFlight = true
		f := st.file
		sc := st.sc
		st.mu.Unlock()

		// Perform network I/O WITHOUT holding st.mu so cancel/close never deadlock!
		var werr error
		if len(raw) > 0 {
			_, werr = f.Write(raw)
		}

		st.mu.Lock()
		st.inFlight = false
		if werr != nil {
			st.mu.Unlock()
			if st.aborted.Load() || st.ctx.Err() != nil {
				return
			}
			if shouldResetSFTP(werr) {
				st.session.dropSFTP(sc)
			}
			r.cancelSFTP(msg.ID, msg.ReqID)
			r.emitSFTPErr(msg.ID, msg.ReqID, werr.Error())
			return
		}
		if st.aborted.Load() || st.closed {
			st.mu.Unlock()
			return
		}
		st.written += int64(len(raw))
		st.nextSeq++
		off := st.written
		tot := st.declared
		st.mu.Unlock()

		r.send(Outgoing{
			Type:   "sftp_upload_ack",
			ID:     msg.ID,
			ReqID:  msg.ReqID,
			Seq:    msg.Seq,
			Offset: off,
			Total:  tot,
		})
	}()
}

func (r *Router) handleSFTPUploadFinish(msg Incoming) {
	key := compositeReqKey(msg.ID, msg.ReqID)
	r.mu.Lock()
	st := r.uploads[key]
	if st != nil && st.sessionID == msg.ID {
		delete(r.uploads, key)
	} else {
		st = nil
	}
	r.mu.Unlock()

	if st == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "no active upload for req_id")
		return
	}

	go func() {
		st.mu.Lock()
		if st.aborted.Load() || st.closed || !st.ready || st.file == nil || st.inFlight {
			st.mu.Unlock()
			st.abort(true)
			r.emitSFTPErr(msg.ID, msg.ReqID, "upload is not ready to finalize")
			return
		}
		st.closed = true
		f := st.file
		st.file = nil
		sc := st.sc
		tmp := st.remoteTmp
		st.remoteTmp = ""
		dst := st.remoteFinal
		written := st.written
		declared := st.declared
		st.mu.Unlock()

		if err := f.Close(); err != nil {
			_ = sc.Remove(tmp)
			if shouldResetSFTP(err) {
				st.session.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}

		// Verify exact declared byte count before replacing destination.
		if declared > 0 && written != declared {
			_ = sc.Remove(tmp)
			r.emitSFTPErr(msg.ID, msg.ReqID, fmt.Sprintf("incomplete upload (%d/%d bytes)", written, declared))
			return
		}

		// Protect existing directories from ever being removed or overwritten.
		dstExistsRegular := false
		if fi, serr := sc.Stat(dst); serr == nil {
			if fi.IsDir() {
				_ = sc.Remove(tmp)
				r.emitSFTPErr(msg.ID, msg.ReqID, "cannot overwrite a directory with a file")
				return
			}
			dstExistsRegular = true
		}

		// 1. Atomic POSIX rename when server supports posix-rename@openssh.com.
		if err := sc.PosixRename(tmp, dst); err != nil {
			// 2. Standard SFTP rename (works when dst does not exist).
			if rerr := sc.Rename(tmp, dst); rerr != nil {
				// 3. Safe backup-and-swap ONLY when dst is a known existing regular file
				//    and server lacks posix-rename; restores original on failure (zero data loss).
				if !dstExistsRegular {
					_ = sc.Remove(tmp)
					if shouldResetSFTP(rerr) {
						st.session.dropSFTP(sc)
					}
					r.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
					return
				}
				bak := path.Join(path.Dir(dst), ".shellzero-bak-"+randomHex(8)+".tmp")
				if berr := sc.Rename(dst, bak); berr != nil {
					_ = sc.Remove(tmp)
					r.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
					return
				}
				if rerr2 := sc.Rename(tmp, dst); rerr2 != nil {
					_ = sc.Rename(bak, dst)
					_ = sc.Remove(tmp)
					if shouldResetSFTP(rerr2) {
						st.session.dropSFTP(sc)
					}
					r.emitSFTPErr(msg.ID, msg.ReqID, rerr2.Error())
					return
				}
				_ = sc.Remove(bak)
			}
		}

		if st.cancel != nil {
			st.cancel()
		}
		r.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Path:  dst,
			Op:    "upload",
			Size:  written,
		})
	}()
}

func (r *Router) handleSFTPMkdir(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	if msg.Path == "" {
		r.emitSFTPErr(msg.ID, msg.ReqID, "missing directory path")
		return
	}
	go func() {
		sc, err := s.getSFTP()
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if err := sc.Mkdir(target); err != nil {
			if shouldResetSFTP(err) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		r.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Path:  target,
			Op:    "mkdir",
		})
	}()
}

func (r *Router) handleSFTPRename(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	if msg.Path == "" || msg.NewPath == "" {
		r.emitSFTPErr(msg.ID, msg.ReqID, "sftp_rename requires path and new_path")
		return
	}
	go func() {
		sc, err := s.getSFTP()
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		src, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		dst, err := resolveRemotePath(sc, msg.NewPath)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if err := sc.PosixRename(src, dst); err != nil {
			if rerr := sc.Rename(src, dst); rerr != nil {
				if shouldResetSFTP(rerr) {
					s.dropSFTP(sc)
				}
				r.emitSFTPErr(msg.ID, msg.ReqID, rerr.Error())
				return
			}
		}
		r.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Path:  dst,
			Op:    "rename",
		})
	}()
}

func (r *Router) handleSFTPDelete(msg Incoming) {
	s := r.getSession(msg.ID)
	if s == nil {
		r.emitSFTPErr(msg.ID, msg.ReqID, "SSH session is not connected")
		return
	}
	if msg.Path == "" {
		r.emitSFTPErr(msg.ID, msg.ReqID, "missing remote path")
		return
	}
	go func() {
		sc, err := s.getSFTP()
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		target, err := resolveRemotePath(sc, msg.Path)
		if err != nil {
			r.emitSFTPErr(msg.ID, msg.ReqID, err.Error())
			return
		}
		if target == "/" {
			r.emitSFTPErr(msg.ID, msg.ReqID, "refusing to delete root directory")
			return
		}
		var derr error
		if msg.IsDir {
			derr = sc.RemoveDirectory(target)
		} else {
			derr = sc.Remove(target)
		}
		if derr != nil {
			if shouldResetSFTP(derr) {
				s.dropSFTP(sc)
			}
			r.emitSFTPErr(msg.ID, msg.ReqID, derr.Error())
			return
		}
		r.send(Outgoing{
			Type:  "sftp_op_ok",
			ID:    msg.ID,
			ReqID: msg.ReqID,
			Path:  target,
			Op:    "delete",
		})
	}()
}
