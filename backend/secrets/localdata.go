//go:build !windows

package secrets

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"sync"

	"github.com/zalando/go-keyring"
)

// LocalData protects recovery records independently of saved credentials.
// The zero value also works on headless systems without a credential manager.
type LocalData struct {
	mu   sync.Mutex
	ring credentialStore
	keys map[byte][]byte
}

func NewLocalData() LocalData { return LocalData{ring: nativeCredentials{}} }

const (
	recordHeader  = "gxShell-markdown-v1:"
	keyringRecord = 'K'
	fileRecord    = 'F'
)

func (d *LocalData) Protect(dir string, data []byte) ([]byte, error) {
	kind := byte(keyringRecord)
	key, err := d.key(dir, kind, true)
	if err != nil {
		kind = fileRecord
		key, err = d.key(dir, kind, true)
	}
	if err != nil {
		return nil, err
	}
	payload, err := encrypt(data, key)
	if err != nil {
		return nil, err
	}
	return append(append([]byte(recordHeader), kind), payload...), nil
}

func (d *LocalData) Unprotect(dir string, record []byte) ([]byte, error) {
	payload, ok := bytes.CutPrefix(record, []byte(recordHeader))
	if !ok {
		// Older records used private file permissions. Callers also check
		// the embedded identity before displaying any recovered text.
		return record, nil
	}
	if len(payload) == 0 || (payload[0] != keyringRecord && payload[0] != fileRecord) {
		return nil, errors.New("invalid Markdown record")
	}
	key, err := d.key(dir, payload[0], false)
	if err != nil {
		return nil, err
	}
	return decrypt(payload[1:], key)
}

// Record the chosen provider in each file so an unavailable keyring never
// causes an existing key to be replaced or an encrypted record to be lost.
func (d *LocalData) key(dir string, kind byte, create bool) ([]byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if key := d.keys[kind]; key != nil {
		return key, nil
	}
	var key []byte
	var err error
	if kind == keyringRecord {
		if d.ring == nil {
			return nil, errors.New("keyring unavailable")
		}
		id := fmt.Sprintf("markdown:%x", sha256.Sum256([]byte(dir)))
		value, readErr := d.ring.Get(id)
		if create && errors.Is(readErr, keyring.ErrNotFound) {
			key = make([]byte, 32)
			rand.Read(key)
			err = d.ring.Set(id, base64.StdEncoding.EncodeToString(key))
		} else if readErr != nil {
			return nil, readErr
		} else {
			key, err = base64.StdEncoding.DecodeString(value)
		}
	} else {
		key, err = localRecordKey(dir, create)
	}
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("invalid Markdown key")
	}
	if d.keys == nil {
		d.keys = make(map[byte][]byte)
	}
	d.keys[kind] = key
	return key, nil
}

func localRecordKey(dir string, create bool) ([]byte, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	const name = "markdown.key"
	info, err := root.Lstat(name)
	if create && os.IsNotExist(err) {
		key := make([]byte, 32)
		rand.Read(key)
		file, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return nil, err
		}
		_, err = file.Write(key)
		if err == nil {
			err = file.Sync()
		}
		if err = errors.Join(err, file.Close()); err != nil {
			_ = root.Remove(name)
			return nil, err
		}
		return key, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() != 32 || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("invalid Markdown key file or permissions")
	}
	return root.ReadFile(name)
}
