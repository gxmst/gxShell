// Package document shares the text editing rules across desktop and mobile.
package document

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"unicode/utf8"
)

const NotText = "GX_DOCUMENT_NOT_TEXT"

// Validate rejects bytes that would be altered by a JSON round trip.
func Validate(data []byte) error {
	if !utf8.Valid(data) {
		return fmt.Errorf("%s: only UTF-8 text can be edited", NotText)
	}
	for _, b := range data {
		if b < 0x20 && b != '\t' && b != '\n' && b != '\r' && b != '\f' && b != '\b' && b != 0x1b {
			return fmt.Errorf("%s: binary content cannot be edited", NotText)
		}
	}
	return nil
}

// Version also detects edits that preserve the size and modification time.
func Version(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
