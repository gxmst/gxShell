package sshmanager

import (
	"fmt"
	"io"
	"sync"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

const agentForwardChannelType = "auth-agent@openssh.com"

// setupAgentForwarding installs an auth-agent channel handler on client (once
// per client) and requests agent forwarding on shell. Failures never abort the
// SSH session — callers receive a warning string suitable for UI notification.
func setupAgentForwarding(client *ssh.Client, shell *ssh.Session, done <-chan struct{}) (string, error) {
	if client == nil || shell == nil {
		return "", nil
	}
	probe, err := dialAgent()
	if err != nil {
		return fmt.Sprintf("SSH Agent forwarding unavailable: %v", err), nil
	}
	_ = probe.Close()

	channels := client.HandleChannelOpen(agentForwardChannelType)
	if channels != nil {
		go serveAgentChannels(channels, done)
	}
	if err := agent.RequestAgentForwarding(shell); err != nil {
		return fmt.Sprintf("SSH Agent forwarding was rejected by server: %v", err), nil
	}
	return "", nil
}

func serveAgentChannels(channels <-chan ssh.NewChannel, done <-chan struct{}) {
	for {
		select {
		case <-done:
			return
		case newChan, ok := <-channels:
			if !ok {
				return
			}
			go handleForwardedAgentChannel(newChan, done)
		}
	}
}

func handleForwardedAgentChannel(newChan ssh.NewChannel, done <-chan struct{}) {
	agentConn, err := dialAgent()
	if err != nil {
		_ = newChan.Reject(ssh.ConnectionFailed, "local ssh-agent unavailable")
		return
	}
	channel, reqs, err := newChan.Accept()
	if err != nil {
		_ = agentConn.Close()
		return
	}
	go ssh.DiscardRequests(reqs)

	var once sync.Once
	closeBoth := func() {
		once.Do(func() {
			_ = channel.Close()
			_ = agentConn.Close()
		})
	}
	defer closeBoth()

	stopWatch := make(chan struct{})
	defer close(stopWatch)
	go func() {
		select {
		case <-done:
			closeBoth()
		case <-stopWatch:
		}
	}()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(channel, agentConn)
		closeBoth()
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(agentConn, channel)
		closeBoth()
	}()
	wg.Wait()
}
