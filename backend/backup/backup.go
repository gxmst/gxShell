package backup

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"time"
	"unicode/utf8"

	"gxShell/backend/types"

	"golang.org/x/crypto/pbkdf2"
)

const (
	Format        = "gxShell-backup-v1"
	KDFName       = "PBKDF2-HMAC-SHA256"
	KDFRounds     = 600000
	LegacyRounds  = 210000
	SaltBytes     = 16
	MaxFileBytes  = 50 * 1024 * 1024
	MaxPlainBytes = 30 * 1024 * 1024
)

type Payload struct {
	Format         string                  `json:"format"`
	CreatedAt      time.Time               `json:"createdAt"`
	IncludesSecret bool                    `json:"includesSecrets"`
	Profiles       []types.Profile         `json:"profiles"`
	Settings       types.AppSettings       `json:"settings"`
	Commands       []types.CommandTemplate `json:"commands"`
	KnownHosts     string                  `json:"knownHosts"`
	Workspaces     string                  `json:"workspaces"`
	AiAPIKey       string                  `json:"aiApiKey,omitempty"`
	PrivateKeys    map[string][]byte       `json:"privateKeys,omitempty"`
	NamedSecrets   map[string]string       `json:"namedSecrets,omitempty"`
	ExportWarnings []string                `json:"exportWarnings,omitempty"`
}

type Envelope struct {
	Format     string `json:"format"`
	KDF        string `json:"kdf"`
	Iterations int    `json:"iterations"`
	Salt       string `json:"salt"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

func ValidatePassphrase(passphrase string) error {
	if !utf8.ValidString(passphrase) || utf8.RuneCountInString(passphrase) < 8 {
		return errors.New("backup passphrase must contain at least 8 characters")
	}
	if len(passphrase) > 1024 {
		return errors.New("backup passphrase is too long")
	}
	return nil
}

func Encrypt(plain []byte, passphrase string) (Envelope, error) {
	if len(plain) > MaxPlainBytes {
		return Envelope{}, errors.New("backup content exceeds 30 MiB")
	}
	salt := make([]byte, SaltBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return Envelope{}, err
	}
	key := pbkdf2.Key([]byte(passphrase), salt, KDFRounds, 32, sha256.New)
	block, err := aes.NewCipher(key)
	if err != nil {
		return Envelope{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return Envelope{}, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return Envelope{}, err
	}
	ciphertext := gcm.Seal(nil, nonce, plain, []byte(Format))
	return Envelope{
		Format:     Format,
		KDF:        KDFName,
		Iterations: KDFRounds,
		Salt:       base64.RawStdEncoding.EncodeToString(salt),
		Nonce:      base64.RawStdEncoding.EncodeToString(nonce),
		Ciphertext: base64.RawStdEncoding.EncodeToString(ciphertext),
	}, nil
}

func Decrypt(envelope Envelope, passphrase string) ([]byte, error) {
	// Keep legacy exports readable when the write cost increases. A bounded
	// allowlist also rejects hostile iteration counts before doing any KDF work.
	supportedRounds := envelope.Iterations == KDFRounds || envelope.Iterations == LegacyRounds
	if envelope.Format != Format || envelope.KDF != KDFName || !supportedRounds {
		return nil, errors.New("unsupported backup encryption")
	}
	salt, err := base64.RawStdEncoding.DecodeString(envelope.Salt)
	if err != nil || len(salt) != SaltBytes {
		return nil, errors.New("invalid backup salt")
	}
	nonce, err := base64.RawStdEncoding.DecodeString(envelope.Nonce)
	if err != nil || len(nonce) != 12 {
		return nil, errors.New("invalid backup nonce")
	}
	if len(envelope.Ciphertext) > base64.RawStdEncoding.EncodedLen(MaxPlainBytes+16) {
		return nil, errors.New("backup content exceeds 30 MiB")
	}
	ciphertext, err := base64.RawStdEncoding.DecodeString(envelope.Ciphertext)
	if err != nil || len(ciphertext) < 16 {
		return nil, errors.New("invalid backup ciphertext")
	}
	key := pbkdf2.Key([]byte(passphrase), salt, envelope.Iterations, 32, sha256.New)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, []byte(Format))
	if err != nil {
		return nil, errors.New("backup passphrase is incorrect or file is corrupt")
	}
	return plain, nil
}
