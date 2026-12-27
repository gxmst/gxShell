package core

import (
	"errors"
	"sort"
	"sync"
	"time"

	"gxShell/backend/types"
)

const defaultPromptTimeout = 90 * time.Second

// PendingPrompt represents an interactive SSH security or authentication prompt
// awaiting an explicit user decision in the mobile UI.
type PendingPrompt struct {
	ID             string    `json:"id"`
	Kind           string    `json:"kind"` // "hostkey" | "hostkey_changed" | "keyboard_interactive"
	SessionID      string    `json:"sessionId,omitempty"`
	Host           string    `json:"host,omitempty"`
	Fingerprint    string    `json:"fingerprint,omitempty"`
	OldFingerprint string    `json:"oldFingerprint,omitempty"`
	Name           string    `json:"name,omitempty"`
	Instruction    string    `json:"instruction,omitempty"`
	Questions      []string  `json:"questions,omitempty"`
	Echos          []bool    `json:"echos,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
}

type promptReply struct {
	approved bool
	answers  []string
	canceled bool
}

type promptEntry struct {
	prompt PendingPrompt
	ch     chan promptReply
}

// PromptBroker bridges blocking SSH handshake callbacks to async mobile UI prompts.
type PromptBroker struct {
	mu      sync.Mutex
	pending map[string]*promptEntry
	emit    func(event string, data any)
	timeout time.Duration
}

func NewPromptBroker(emit func(event string, data any)) *PromptBroker {
	if emit == nil {
		emit = func(string, any) {}
	}
	return &PromptBroker{
		pending: make(map[string]*promptEntry),
		emit:    emit,
		timeout: defaultPromptTimeout,
	}
}

func (b *PromptBroker) enqueue(prompt PendingPrompt) (promptReply, bool) {
	if prompt.ID == "" {
		prompt.ID = types.NewID("prompt")
	}
	if prompt.CreatedAt.IsZero() {
		prompt.CreatedAt = time.Now().UTC()
	}
	entry := &promptEntry{
		prompt: prompt,
		ch:     make(chan promptReply, 1),
	}
	b.mu.Lock()
	b.pending[prompt.ID] = entry
	b.mu.Unlock()

	b.emit("mobile:prompt", prompt)

	// Approval, timeout and shutdown compete for the same pending entry.
	// Publish the close after the prompt even if a reply arrived immediately.
	timer := time.AfterFunc(b.timeout, func() {
		_ = b.resolve(prompt.ID, promptReply{canceled: true})
	})
	defer timer.Stop()
	reply := <-entry.ch
	b.emit("mobile:prompt-closed", map[string]string{"id": prompt.ID})
	return reply, !reply.canceled
}

func (b *PromptBroker) ConfirmHostKey(host, fingerprint string) bool {
	reply, ok := b.enqueue(PendingPrompt{
		Kind:        "hostkey",
		Host:        host,
		Fingerprint: fingerprint,
	})
	return ok && reply.approved
}

func (b *PromptBroker) ConfirmHostKeyChange(host, oldFingerprint, newFingerprint string) bool {
	reply, ok := b.enqueue(PendingPrompt{
		Kind:           "hostkey_changed",
		Host:           host,
		OldFingerprint: oldFingerprint,
		Fingerprint:    newFingerprint,
	})
	return ok && reply.approved
}

func (b *PromptBroker) KeyboardInteractive(sessionID, name, instruction string, questions []string, echos []bool) ([]string, error) {
	reply, ok := b.enqueue(PendingPrompt{
		Kind:        "keyboard_interactive",
		SessionID:   sessionID,
		Name:        name,
		Instruction: instruction,
		Questions:   append([]string(nil), questions...),
		Echos:       append([]bool(nil), echos...),
	})
	if !ok {
		return nil, errors.New("authentication prompt timed out or canceled")
	}
	if !reply.approved {
		return nil, errors.New("authentication prompt declined")
	}
	answers := make([]string, len(questions))
	for i := range questions {
		if i < len(reply.answers) {
			answers[i] = reply.answers[i]
		}
	}
	return answers, nil
}

func (b *PromptBroker) Resolve(id string, approved bool, answers []string) error {
	return b.resolve(id, promptReply{approved: approved, answers: answers})
}

func (b *PromptBroker) resolve(id string, reply promptReply) error {
	b.mu.Lock()
	entry, ok := b.pending[id]
	if ok {
		delete(b.pending, id)
	}
	b.mu.Unlock()
	if !ok {
		return errors.New("prompt not found or already expired")
	}
	entry.ch <- reply
	return nil
}

func (b *PromptBroker) List() []PendingPrompt {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]PendingPrompt, 0, len(b.pending))
	for _, entry := range b.pending {
		out = append(out, entry.prompt)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out
}

func (b *PromptBroker) CancelAll() {
	b.mu.Lock()
	entries := make([]*promptEntry, 0, len(b.pending))
	for id, entry := range b.pending {
		entries = append(entries, entry)
		delete(b.pending, id)
	}
	b.mu.Unlock()
	for _, entry := range entries {
		select {
		case entry.ch <- promptReply{canceled: true}:
		default:
		}
	}
}
