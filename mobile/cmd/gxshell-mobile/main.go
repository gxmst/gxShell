package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"gxShell/mobile/core"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:18920", "TCP address to listen on (use 0.0.0.0:18920 to preview from MuMu Emulator)")
	dataDir := flag.String("data-dir", "", "Directory for mobile profiles, known_hosts and encrypted vault")
	flag.Parse()

	dir := *dataDir
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			log.Fatalf("resolve user config dir: %v", err)
		}
		dir = filepath.Join(base, "gxShell-mobile")
	}

	srv, err := core.NewServer(core.Config{
		DataDir:    dir,
		ListenAddr: *listen,
	})
	if err != nil {
		log.Fatalf("init server: %v", err)
	}
	info, err := srv.Start()
	if err != nil {
		log.Fatalf("start server: %v", err)
	}

	fmt.Println("gxShell Mobile core is running")
	fmt.Printf("  Data dir : %s\n", dir)
	fmt.Printf("  Local URL: %s\n", info.URL)
	if host, _, err := net.SplitHostPort(*listen); err == nil && (host == "0.0.0.0" || host == "::" || host == "") {
		fmt.Printf("  MuMu URL : http://10.0.2.2:%d/?token=%s\n", info.Port, info.Token)
	}
	fmt.Println("Press Ctrl+C to stop.")

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh

	fmt.Println("\nShutting down...")
	if err := srv.Close(); err != nil {
		log.Printf("shutdown error: %v", err)
	}
}
