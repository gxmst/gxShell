package backup

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"testing"

	"golang.org/x/crypto/pbkdf2"
)

func TestEncryptDecryptRoundTrip(t *testing.T) {
	plain := []byte(`{"format":"gxShell-backup-v1","profiles":[{"id":"p1"}]}`)
	pass := "correct horse battery staple"

	env, err := Encrypt(plain, pass)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}
	if env.Format != Format || env.KDF != KDFName || env.Iterations != KDFRounds {
		t.Fatalf("unexpected envelope header: %+v", env)
	}

	got, err := Decrypt(env, pass)
	if err != nil {
		t.Fatalf("Decrypt failed: %v", err)
	}
	if !bytes.Equal(got, plain) {
		t.Fatalf("Decrypt mismatch: got %q, want %q", got, plain)
	}
}

func TestDecryptWrongPassphraseAndTamper(t *testing.T) {
	plain := []byte(`{"hello":"world"}`)
	env, err := Encrypt(plain, "strong passphrase")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decrypt(env, "wrong passphrase"); err == nil {
		t.Fatal("expected error for wrong passphrase")
	}

	ct, err := base64.RawStdEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		t.Fatal(err)
	}
	ct[0] ^= 0xff
	tampered := env
	tampered.Ciphertext = base64.RawStdEncoding.EncodeToString(ct)
	if _, err := Decrypt(tampered, "strong passphrase"); err == nil {
		t.Fatal("expected error for tampered ciphertext")
	}

	badIter := env
	badIter.Iterations = 1000
	if _, err := Decrypt(badIter, "strong passphrase"); err == nil {
		t.Fatal("expected error for unsupported iteration count")
	}
}

func TestDecryptLegacyRounds(t *testing.T) {
	plain := []byte(`{"legacy":true}`)
	pass := "legacy passphrase"
	salt := make([]byte, SaltBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		t.Fatal(err)
	}
	key := pbkdf2.Key([]byte(pass), salt, LegacyRounds, 32, sha256.New)
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		t.Fatal(err)
	}
	ct := gcm.Seal(nil, nonce, plain, []byte(Format))
	env := Envelope{
		Format:     Format,
		KDF:        KDFName,
		Iterations: LegacyRounds,
		Salt:       base64.RawStdEncoding.EncodeToString(salt),
		Nonce:      base64.RawStdEncoding.EncodeToString(nonce),
		Ciphertext: base64.RawStdEncoding.EncodeToString(ct),
	}
	got, err := Decrypt(env, pass)
	if err != nil {
		t.Fatalf("legacy decrypt failed: %v", err)
	}
	if !bytes.Equal(got, plain) {
		t.Fatalf("legacy decrypt mismatch: %q", got)
	}
}
