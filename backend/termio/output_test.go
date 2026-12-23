package termio

import (
	"sync"
	"testing"
	"time"
)

func TestOutputFlowWaitsForParsedBytes(t *testing.T) {
	stop := make(chan struct{})
	defer close(stop)
	flow := NewOutputFlow(stop, 4)
	var first uint64
	flow.Deliver("中文", func(offset uint64) { first = offset })
	if first != 6 {
		t.Fatalf("UTF-8 offset = %d, want 6", first)
	}
	done := make(chan uint64, 1)
	go flow.Deliver("x", func(offset uint64) { done <- offset })
	for _, invalid := range []uint64{0, 7, 100} {
		flow.Acknowledge(invalid)
	}
	select {
	case offset := <-done:
		t.Fatalf("invalid acknowledgement released offset %d", offset)
	case <-time.After(20 * time.Millisecond):
	}
	flow.Acknowledge(first)
	select {
	case offset := <-done:
		if offset != 7 {
			t.Fatalf("offset = %d", offset)
		}
	case <-time.After(time.Second):
		t.Fatal("parsed-byte acknowledgement did not release output")
	}
}

func TestOutputFlowStopsWithoutRendererReply(t *testing.T) {
	stop := make(chan struct{})
	flow := NewOutputFlow(stop, 1)
	flow.Deliver("a", func(uint64) {})
	done := make(chan bool, 1)
	go func() { done <- flow.Deliver("b", func(uint64) { t.Error("output emitted after stop") }) }()
	close(stop)
	select {
	case ok := <-done:
		if ok {
			t.Fatal("stopped output reported success")
		}
	case <-time.After(time.Second):
		t.Fatal("closing a stalled session did not release output")
	}
}

func TestOutputFlowReplayRecoversAFullWindow(t *testing.T) {
	stop := make(chan struct{})
	defer close(stop)
	flow := NewOutputFlow(stop, 6)
	flow.Deliver("中文", func(uint64) {})
	done := make(chan bool, 1)
	go func() { done <- flow.Deliver("!", func(uint64) {}) }()
	replayed := make(chan string, 1)
	go func() {
		for _, chunk := range flow.Pending() {
			replayed <- chunk.Data
			flow.Acknowledge(chunk.OutputOffset)
		}
	}()
	select {
	case text := <-replayed:
		if text != "中文" {
			t.Fatalf("replayed %q", text)
		}
	case <-time.After(time.Second):
		t.Fatal("a full window prevented replay")
	}
	select {
	case ok := <-done:
		if !ok {
			t.Fatal("recovered stream stopped")
		}
	case <-time.After(time.Second):
		t.Fatal("replay acknowledgement did not unblock the producer")
	}
}

func TestOutputFlowWaitsForEveryWindowAndReleasesClosedConsumers(t *testing.T) {
	stop := make(chan struct{})
	defer close(stop)
	flow := NewOutputFlow(stop, 6)
	flow.SetConsumer("terminal-child", true)
	flow.Deliver("中文", func(uint64) {})
	flow.Acknowledge(6)
	flow.AcknowledgeConsumer("unknown-window", 6)
	done := make(chan uint64, 1)
	go flow.Deliver("!", func(offset uint64) { done <- offset })
	select {
	case <-done:
		t.Fatal("workbench released the child parser's credit")
	case <-time.After(20 * time.Millisecond):
	}
	var tail string
	for _, chunk := range flow.Pending() {
		tail += chunk.Data
	}
	if tail != "中文" {
		t.Fatalf("child's unparsed output lost: %q", tail)
	}
	flow.SetConsumer("terminal-child", false)
	select {
	case offset := <-done:
		if offset != 7 {
			t.Fatalf("offset = %d", offset)
		}
	case <-time.After(time.Second):
		t.Fatal("closed child kept the producer blocked")
	}
	flow.Acknowledge(7)
	if len(flow.Pending()) != 0 {
		t.Error("fully parsed output was replayed")
	}
}

func TestOutputFlowReplayRetainsOnlyUnparsedUTF8Suffix(t *testing.T) {
	stop := make(chan struct{})
	defer close(stop)
	flow := NewOutputFlow(stop, 64)
	flow.Deliver("中", func(uint64) {})
	flow.Deliver("文🙂", func(uint64) {})
	flow.Acknowledge(3)
	var text string
	var position uint64
	for _, chunk := range flow.Pending() {
		text += chunk.Data
		position = chunk.OutputOffset
	}
	if text != "文🙂" || position != 10 {
		t.Fatalf("replay = %q at %d", text, position)
	}
	flow.Acknowledge(10)
	flow.mu.Lock()
	defer flow.mu.Unlock()
	if flow.chunks != nil {
		t.Fatal("parsed replay chunks remained allocated")
	}
}

func TestOutputFlowSustainedConcurrentStreamsStayOrderedAndBounded(t *testing.T) {
	stop := make(chan struct{})
	defer close(stop)
	flow := NewOutputFlow(stop, 64)
	events := make(chan uint64)
	var producers sync.WaitGroup
	for range 20 {
		producers.Go(func() {
			for range 100 {
				if !flow.Deliver("中文🙂", func(offset uint64) { events <- offset }) {
					return
				}
			}
		})
	}
	go func() { producers.Wait(); close(events) }()
	var previous uint64
	for offset := range events {
		if offset != previous+10 {
			t.Fatalf("out of order offset %d after %d", offset, previous)
		}
		flow.mu.Lock()
		pending := flow.sent - flow.acked
		flow.mu.Unlock()
		if pending > 64 {
			t.Fatalf("unparsed window grew to %d", pending)
		}
		flow.Acknowledge(offset)
		flow.Acknowledge(previous)
		previous = offset
	}
	if previous != 20000 {
		t.Fatalf("bytes lost: %d of 20000", previous)
	}
}
