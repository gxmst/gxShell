package core

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"sync"
)

const (
	vaultFileName = "secrets.enc"
	vaultKeyFile  = "vault.key"
	vaultAAD      = "gxshell-mobile-vault-v1"
)

// SecretVault stores SSH passwords and private-key passphrases encrypted with
// AES-256-GCM at <dataDir>/secrets.enc. On Android the 32-byte master key is
// provided from Android Keystore in memory; in dev mode a 0600 key file is used.
type SecretVault struct {
	mu      sync.RWMutex
	path    string
	gcm     cipher.AEAD
	entries map[string]string
}

func NewSecretVault(dataDir, masterKeyHex string) (*SecretVault, error) {
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}
	var key []byte
	if masterKeyHex != "" {
		decoded, err := hex.DecodeString(masterKeyHex)
		if err != nil || len(decoded) != 32 {
			return nil, errors.New("masterKeyHex must be 64 hex characters (32 bytes)")
		}
		key = decoded
	} else {
		var err error
		key, err = loadOrCreateKeyFile(filepath.Join(dataDir, vaultKeyFile))
		if err != nil {
			return nil, err
		}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	v := &SecretVault{
		path:    filepath.Join(dataDir, vaultFileName),
		gcm:     gcm,
		entries: make(map[string]string),
	}
	if err := v.load(); err != nil {
		return nil, err
	}
	return v, nil
}

func loadOrCreateKeyFile(path string) ([]byte, error) {
	raw, err := os.ReadFile(path)
	if err == nil {
		decoded, decErr := hex.DecodeString(string(trimBytes(raw)))
		if decErr == nil && len(decoded) == 32 {
			return decoded, nil
		}
		return nil, fmt.Errorf("invalid vault key file %s", path)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	key := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, err
	}
	if err := writeFileAtomic(path, []byte(hex.EncodeToString(key)), 0600); err != nil {
		return nil, err
	}
	return key, nil
}

func trimBytes(b []byte) []byte {
	start, end := 0, len(b)
	for start < end && (b[start] == ' ' || b[start] == '\n' || b[start] == '\r' || b[start] == '\t') {
		start++
	}
	for end > start && (b[end-1] == ' ' || b[end-1] == '\n' || b[end-1] == '\r' || b[end-1] == '\t') {
		end--
	}
	return b[start:end]
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".gxshell-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	modeErr := tmp.Chmod(perm)
	_, writeErr := tmp.Write(data)
	syncErr := tmp.Sync()
	closeErr := tmp.Close()
	if err := errors.Join(modeErr, writeErr, syncErr, closeErr); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

func (v *SecretVault) load() error {
	data, err := os.ReadFile(v.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	nonceSize := v.gcm.NonceSize()
	if len(data) < nonceSize+v.gcm.Overhead() {
		return errors.New("encrypted vault file is truncated")
	}
	plain, err := v.gcm.Open(nil, data[:nonceSize], data[nonceSize:], []byte(vaultAAD))
	if err != nil {
		return errors.New("failed to decrypt secret vault")
	}
	if len(plain) == 0 {
		return nil
	}
	var entries map[string]string
	if err := json.Unmarshal(plain, &entries); err != nil {
		return errors.New("corrupt secret vault content")
	}
	if entries != nil {
		v.entries = entries
	}
	return nil
}

// commit stages a sealed copy alongside config files. Readers see the new
// entries only after all replacements have succeeded.
func (v *SecretVault) commit(updates map[string]string, write func([]byte) error) error {
	if len(updates) == 0 {
		return write(nil)
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	entries := maps.Clone(v.entries)
	for key, value := range updates {
		if value == "" {
			delete(entries, key)
		} else {
			entries[key] = value
		}
	}
	if maps.Equal(entries, v.entries) {
		return write(nil)
	}
	plain, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	nonce := make([]byte, v.gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return err
	}
	sealed := v.gcm.Seal(nonce, nonce, plain, []byte(vaultAAD))
	if err := write(sealed); err != nil {
		return err
	}
	v.entries = entries
	return nil
}

func (v *SecretVault) GetPassword(profileID string) string {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.entries["pw:"+profileID]
}

func (v *SecretVault) HasPassword(profileID string) bool {
	return v.GetPassword(profileID) != ""
}

func (v *SecretVault) SetPassword(profileID, password string) error {
	return v.ApplyBatch(map[string]string{"pw:" + profileID: password})
}

func (v *SecretVault) GetPassphrase(profileID string) string {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.entries["pp:"+profileID]
}

func (v *SecretVault) HasPassphrase(profileID string) bool {
	return v.GetPassphrase(profileID) != ""
}

func (v *SecretVault) SetPassphrase(profileID, passphrase string) error {
	return v.ApplyBatch(map[string]string{"pp:" + profileID: passphrase})
}

func (v *SecretVault) DeleteProfile(profileID string) error {
	return v.ApplyBatch(map[string]string{"pw:" + profileID: "", "pp:" + profileID: ""})
}

// ApplyBatch updates multiple password/passphrase entries atomically with a
// single disk persist. Empty values delete the corresponding entry.
func (v *SecretVault) ApplyBatch(updates map[string]string) error {
	return v.commit(updates, func(sealed []byte) error {
		if sealed == nil {
			return nil
		}
		return writeFileAtomic(v.path, sealed, 0600)
	})
}
