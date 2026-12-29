// mesh-flow-forwarder runs inside a build sandbox that has no network. It listens on a loopback
// TCP address, which HTTP_PROXY and HTTPS_PROXY point at, and forwards each connection to a Unix
// socket of the engine's build proxy, mounted into the sandbox. It has no logic of its own: what
// a build may reach is the proxy's to decide.
//
//	mesh-flow-forwarder <listen address> <socket>
//	mesh-flow-forwarder -wait <address> <timeout>
//
// With -wait it exits 0 once something listens on the address, or 1 when the timeout (a Go
// duration, such as 10s) passes first.
package main

import (
	"fmt"
	"io"
	"net"
	"os"
	"time"
)

// How long apart -wait tries to connect.
const waitInterval = 50 * time.Millisecond

func main() {
	if len(os.Args) == 4 && os.Args[1] == "-wait" {
		os.Exit(wait(os.Args[2], os.Args[3]))
	}
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: mesh-flow-forwarder <listen address> <socket> | -wait <address> <timeout>")
		os.Exit(2)
	}
	listener, err := net.Listen("tcp", os.Args[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for {
		connection, err := listener.Accept()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		go forward(connection, os.Args[2])
	}
}

// forward copies both ways between a connection and a new one to the socket, until either ends.
func forward(connection net.Conn, socket string) {
	defer connection.Close()
	upstream, err := net.Dial("unix", socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return
	}
	defer upstream.Close()
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(upstream, connection)
		closeWrite(upstream)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(connection, upstream)
		closeWrite(connection)
		done <- struct{}{}
	}()
	<-done
	<-done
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
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	deadline := time.Now().Add(limit)
	for time.Now().Before(deadline) {
		connection, err := net.DialTimeout("tcp", address, waitInterval)
		if err == nil {
			_ = connection.Close()
			return 0
		}
		time.Sleep(waitInterval)
	}
	fmt.Fprintf(os.Stderr, "nothing listens on %s after %s\n", address, timeout)
	return 1
}
