package secrets

import (
	"bytes"
	"testing"
)

func TestLocalDataReadsEarlierRecordsAndAuthenticatesNewOnes(t *testing.T) {
	dir := t.TempDir()
	var writer, reader LocalData
	plain := []byte("draft text for a previous version")
	legacy, err := protect(plain)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := reader.Unprotect(dir, legacy); err != nil || !bytes.Equal(got, plain) {
		t.Fatal("could not read an earlier record", err)
	}
	record, err := writer.Protect(dir, plain)
	if err != nil || bytes.Contains(record, plain) {
		t.Fatal("could not protect record", err)
	}
	if got, err := reader.Unprotect(dir, record); err != nil || !bytes.Equal(got, plain) {
		t.Fatal("could not reopen record", err)
	}
	if keyWrapped() {
		if _, err := unprotect(record[len(recordHeader):]); err == nil {
			t.Fatal("DPAPI accepted a Markdown record without its purpose")
		}
	}
	record[len(record)-1] ^= 1
	if _, err := reader.Unprotect(dir, record); err == nil {
		t.Fatal("damaged record was accepted")
	}
}
