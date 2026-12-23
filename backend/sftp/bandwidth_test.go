package sftpmanager

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
)

func TestTransferBandwidthValidationAndSharedState(t *testing.T) {
	m := &Manager{}
	if err := m.SetTransferSpeedLimit(1024); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []int64{-1, 1<<30 + 1} {
		if err := m.SetTransferSpeedLimit(invalid); err == nil {
			t.Fatalf("accepted limit %d", invalid)
		}
	}
	snapshot := m.TransferSnapshot()
	if snapshot.SpeedLimit != 1024 || snapshot.SpeedLimitRevision != 1 {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	if err := m.SetTransferSpeedLimit(1024); err != nil {
		t.Fatal(err)
	}
	if m.TransferSnapshot().SpeedLimitRevision != 1 {
		t.Fatal("unchanged limit advanced revision")
	}
}

func TestTransferBandwidthCancellationAndLiveLimitChange(t *testing.T) {
	var bandwidth transferBandwidth
	if err := bandwidth.set(1); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	waiting := make(chan error, 1)
	go func() { waiting <- bandwidth.wait(ctx, transferRateChunk) }()
	cancel()
	select {
	case err := <-waiting:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancel = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("cancel did not interrupt limiter")
	}
	go func() { waiting <- bandwidth.wait(context.Background(), transferRateChunk) }()
	if err := bandwidth.set(0); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-waiting:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("unlimited did not wake a rate wait")
	}
}

func TestAggregateLimitCoversConcurrentUploadsAndDownloads(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	data := bytes.Repeat([]byte("中文🙂"), 16384)
	putTransferTestFile(t, client, "/download.bin", data)
	dir := t.TempDir()
	source := filepath.Join(dir, "upload.bin")
	if err := os.WriteFile(source, data, 0600); err != nil {
		t.Fatal(err)
	}
	const limit = 2 * 1024 * 1024
	if err := m.SetTransferSpeedLimit(limit); err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	errors := make(chan error, 3)
	var workers sync.WaitGroup
	workers.Go(func() { errors <- m.UploadFile("test", source, "/upload-one.bin") })
	workers.Go(func() { errors <- m.UploadFile("test", source, "/upload-two.bin") })
	workers.Go(func() { errors <- m.DownloadFile("test", "/download.bin", filepath.Join(dir, "download.bin")) })
	workers.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			t.Fatal(err)
		}
	}
	minimum := time.Duration(float64(3*len(data)) / limit * float64(time.Second))
	if time.Since(started) < minimum-15*time.Millisecond {
		t.Fatalf("parallel jobs bypassed aggregate limit: %s, need %s", time.Since(started), minimum)
	}
	for _, remote := range []string{"/upload-one.bin", "/upload-two.bin"} {
		if got := readTransferTestFile(t, client, remote); !bytes.Equal(got, data) {
			t.Fatalf("corrupt upload %s", remote)
		}
	}
	got, err := os.ReadFile(filepath.Join(dir, "download.bin"))
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("corrupt download: %v", err)
	}
}
