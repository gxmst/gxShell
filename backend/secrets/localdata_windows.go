package secrets

import "bytes"

// LocalData gives document records a separate DPAPI purpose from secrets.key.
type LocalData struct{}

func NewLocalData() LocalData { return LocalData{} }

const recordHeader = "gxShell-markdown-v1:D"

func (LocalData) Protect(_ string, data []byte) ([]byte, error) {
	payload, err := protectWithEntropy(data, []byte(recordHeader))
	if err != nil {
		return nil, err
	}
	return append([]byte(recordHeader), payload...), nil
}

func (LocalData) Unprotect(_ string, record []byte) ([]byte, error) {
	payload, ok := bytes.CutPrefix(record, []byte(recordHeader))
	if !ok {
		return unprotect(record) // Older records used DPAPI without entropy.
	}
	return unprotectWithEntropy(payload, []byte(recordHeader))
}
