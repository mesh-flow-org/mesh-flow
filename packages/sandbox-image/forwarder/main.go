// Command mesh-flow-forwarder runs inside a build sandbox that has no network. It listens on a
// loopback TCP address, which HTTP_PROXY and HTTPS_PROXY point at, and forwards each connection
// to a Unix socket of the engine's build proxy, mounted into the sandbox. It has no logic of its
// own: what a build may reach is the proxy's to decide.
//
//	mesh-flow-forwarder <listen address> <socket>
//	mesh-flow-forwarder -wait <address> <timeout>
//
// With -wait it exits once something listens on the address, or with exitTimedOut when the
// timeout (a Go duration, such as 10s) passes first.
package main

import (
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"sync"
	"time"
)

// waitInterval is how long apart -wait tries to connect.
const waitInterval = 50 * time.Millisecond

// The exit codes: something listens, the wait timed out, or the call isn't one the forwarder takes.
const (
	exitListening = 0
	exitTimedOut  = 1
	exitUsage     = 2
)

func main() {
	log.SetFlags(0)
	arguments := os.Args[1:]
	switch {
	case len(arguments) == 3 && arguments[0] == "-wait":
		os.Exit(wait(arguments[1], arguments[2]))
	case len(arguments) == 2:
		serve(arguments[0], arguments[1])
	default:
		fmt.Fprintln(os.Stderr, "usage: mesh-flow-forwarder <listen address> <socket> | -wait <address> <timeout>")
		os.Exit(exitUsage)
	}
}

// serve listens on address and forwards every connection to the socket, until it can't accept.
func serve(address string, socket string) {
	listener, err := net.Listen("tcp", address)
	if err != nil {
		log.Fatal(err)
	}
	for {
		connection, err := listener.Accept()
		if err != nil {
			log.Fatal(err)
		}
		go forward(connection, socket)
	}
}

// forward copies both ways between a connection and a new one to the socket, until both ends are done.
func forward(connection net.Conn, socket string) {
	defer connection.Close()
	upstream, err := net.Dial("unix", socket)
	if err != nil {
		log.Print(err)
		return
	}
	defer upstream.Close()
	var copying sync.WaitGroup
	copying.Add(2)
	go func() {
		defer copying.Done()
		_, _ = io.Copy(upstream, connection)
		closeWrite(upstream)
	}()
	go func() {
		defer copying.Done()
		_, _ = io.Copy(connection, upstream)
		closeWrite(connection)
	}()
	copying.Wait()
}

// closeWrite tells the other end that nothing more comes, where the connection can say so.
func closeWrite(connection net.Conn) {
	if halfCloser, ok := connection.(interface{ CloseWrite() error }); ok {
		_ = halfCloser.CloseWrite()
	}
}

// wait tries to connect to address until it can, or until timeout has passed.
func wait(address string, timeout string) int {
	limit, err := time.ParseDuration(timeout)
	if err != nil {
		log.Print(err)
		return exitUsage
	}
	deadline := time.Now().Add(limit)
	for time.Now().Before(deadline) {
		connection, err := net.DialTimeout("tcp", address, waitInterval)
		if err == nil {
			_ = connection.Close()
			return exitListening
		}
		time.Sleep(waitInterval)
	}
	log.Printf("nothing listens on %s after %s", address, timeout)
	return exitTimedOut
}
