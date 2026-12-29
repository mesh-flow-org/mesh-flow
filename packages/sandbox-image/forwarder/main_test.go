package main

import (
	"bytes"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// asForwarder is set in the environment of a test's own binary that should run as the forwarder.
const asForwarder = "MESH_FLOW_FORWARDER_TEST_MAIN"

// startTimeout is how long the forwarder may take to listen once started.
const startTimeout = 5 * time.Second

func TestMain(m *testing.M) {
	if os.Getenv(asForwarder) == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

// freeAddress is a loopback address nothing listens on, for the forwarder to listen on.
func freeAddress(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	return address
}

// startForwarder runs the forwarder from address to socket, with its output on a pipe that is
// closed at once, as a detached `runsc exec` leaves it once runsc is done.
func startForwarder(t *testing.T, address, socket string) {
	t.Helper()
	command := exec.Command(os.Args[0], address, socket)
	command.Env = append(os.Environ(), asForwarder+"=1")
	output, err := command.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = command.Process.Kill()
		_ = command.Wait()
	})
	_ = output.Close()
	if code := wait(address, startTimeout.String()); code != exitListening {
		t.Fatalf("the forwarder doesn't listen on %s", address)
	}
}

func TestForwardsAfterADialFailure(t *testing.T) {
	// Arrange
	address := freeAddress(t)
	socket := filepath.Join(t.TempDir(), "proxy.sock")
	startForwarder(t, address, socket)
	// Nothing listens on the socket yet, so this connection fails, and the forwarder logs it.
	failed, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.ReadAll(failed)
	_ = failed.Close()
	upstream, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = upstream.Close() })
	go func() {
		connection, err := upstream.Accept()
		if err != nil {
			return
		}
		defer connection.Close()
		_, _ = io.Copy(connection, connection)
	}()

	// Act
	connection, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatalf("the forwarder stopped after the failed connection: %v", err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	_, _ = connection.Write([]byte("ping"))
	closeWrite(connection)
	echoed, _ := io.ReadAll(connection)

	// Assert
	if !bytes.Equal(echoed, []byte("ping")) {
		t.Fatalf("forwarded %q, not %q", echoed, "ping")
	}
}
