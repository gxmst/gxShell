package termio

import (
	"bytes"
	"io"

	"gxShell/backend/types"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
)

func charset(value string) encoding.Encoding {
	switch types.NormalizeTerminalEncoding(value) {
	case "gbk":
		return simplifiedchinese.GBK
	case "gb18030":
		return simplifiedchinese.GB18030
	case "big5":
		return traditionalchinese.Big5
	case "windows-1252":
		return charmap.Windows1252
	default:
		return nil
	}
}

// DecoderReader converts a legacy server stream to UTF-8 for xterm and logs.
func DecoderReader(reader io.Reader, value string) io.Reader {
	if codec := charset(value); codec != nil {
		return transform.NewReader(reader, codec.NewDecoder())
	}
	return reader
}

type outputBatch struct {
	bytes.Buffer
	encoding string
	decoder  *transform.Writer
}

// A decoder keeps incomplete characters across reads. Finish the old decoder
// at a charset boundary so its partial bytes cannot consume the next stream.
func (b *outputBatch) append(data []byte, name string) {
	if b.encoding != name {
		b.finishDecoding()
		codec := charset(name)
		if codec == nil {
			codec = unicode.UTF8
		}
		b.decoder = transform.NewWriter(&b.Buffer, codec.NewDecoder())
		b.encoding = name
	}
	if b.decoder == nil { // Local PTY bytes use the original pass-through path.
		b.Write(data)
		return
	}
	// All supported decoders replace malformed input and bytes.Buffer never fails.
	_, _ = b.decoder.Write(data)
}

func (b *outputBatch) finishDecoding() {
	if b.decoder != nil {
		_ = b.decoder.Close()
	}
}

// DecodeBytes converts a complete remote-command output stream into UTF-8.
// Unlike the interactive terminal, command output has a natural end boundary,
// so legacy multibyte encodings can be decoded safely after all bytes arrive.
func DecodeBytes(data []byte, value string) (string, error) {
	decoded, err := io.ReadAll(DecoderReader(bytes.NewReader(data), value))
	if err != nil {
		return "", err
	}
	return string(decoded), nil
}

// EncodeInput converts Unicode input from the renderer to the server charset.
func EncodeInput(value string, encodingName string) ([]byte, error) {
	if codec := charset(encodingName); codec != nil {
		return codec.NewEncoder().Bytes([]byte(value))
	}
	return []byte(value), nil
}
