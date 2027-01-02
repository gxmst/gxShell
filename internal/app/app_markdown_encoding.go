package app

import (
	"encoding/binary"
	"fmt"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"gxShell/backend/types"
)

// Only signed UTF-16 is recognized, and only for local Markdown. Unsigned
// files and all other document types keep the existing UTF-8 validation.
func markdownEncoding(data []byte) string {
	if len(data) >= 2 {
		switch string(data[:2]) {
		case "\xff\xfe":
			return "UTF-16LE"
		case "\xfe\xff":
			return "UTF-16BE"
		}
	}
	return ""
}

func markdownByteOrder(encoding string) interface {
	binary.ByteOrder
	binary.AppendByteOrder
} {
	if encoding == "UTF-16BE" {
		return binary.BigEndian
	}
	return binary.LittleEndian
}

// Preserve the BOM in the bridge payload just as with UTF-8. Reject malformed
// surrogate pairs instead of quietly introducing replacement characters.
func decodeMarkdown(data []byte) ([]byte, error) {
	encoding := markdownEncoding(data)
	if encoding == "" {
		return data, validateTextDocument(data)
	}
	order := markdownByteOrder(encoding)
	invalid := fmt.Errorf("%s: invalid %s", documentNotText, encoding)
	if len(data)%2 != 0 {
		return nil, invalid
	}
	out := make([]byte, 0, len(data))
	for i := 0; i < len(data); i += 2 {
		code := rune(order.Uint16(data[i:]))
		if utf16.IsSurrogate(code) {
			i += 2
			if i >= len(data) {
				return nil, invalid
			}
			code = utf16.DecodeRune(code, rune(order.Uint16(data[i:])))
			if code == utf8.RuneError {
				return nil, invalid
			}
		}
		out = utf8.AppendRune(out, code)
		if len(out) > maxTextFileSize {
			return nil, fmt.Errorf("decoded Markdown exceeds %d MiB", maxTextFileSize/(1024*1024))
		}
	}
	return out, validateTextDocument(out)
}

// When the path is new or missing there is no disk header to consult.
// A UTF-8 BOM travels in the content, just as it does for ordinary saves.
func newMarkdownBytes(content, encoding string) ([]byte, error) {
	if len(content) > maxTextFileSize {
		return nil, fmt.Errorf("content too large (max %d MiB)", maxTextFileSize/(1024*1024))
	}
	if err := validateTextDocument([]byte(content)); err != nil {
		return nil, err
	}
	switch encoding {
	case "", "UTF-8", "UTF-8 BOM":
		return []byte(content), nil
	case "UTF-16LE", "UTF-16BE":
		return encodeMarkdown(content, encoding)
	default:
		return nil, fmt.Errorf("unsupported Markdown encoding")
	}
}

func encodeMarkdown(content, encoding string) ([]byte, error) {
	if encoding == "" {
		return []byte(content), nil
	}
	order := markdownByteOrder(encoding)
	out := order.AppendUint16(nil, 0xfeff)
	for _, char := range strings.TrimPrefix(content, "\ufeff") {
		if char > 0xffff {
			high, low := utf16.EncodeRune(char)
			out = order.AppendUint16(out, uint16(high))
			out = order.AppendUint16(out, uint16(low))
		} else {
			out = order.AppendUint16(out, uint16(char))
		}
		if len(out) > maxTextFileSize {
			return nil, fmt.Errorf("encoded Markdown exceeds %d MiB", maxTextFileSize/(1024*1024))
		}
	}
	return out, nil
}

func localDocumentContent(path string, data []byte) (types.DocumentContent, error) {
	var encoding string
	text := data
	var err error
	if isMarkdownPath(path) {
		encoding = markdownEncoding(data)
		text, err = decodeMarkdown(data)
	} else {
		err = validateTextDocument(data)
	}
	if err != nil {
		return types.DocumentContent{}, err
	}
	return types.DocumentContent{Content: string(text), Version: documentVersion(data), Encoding: encoding}, nil
}
