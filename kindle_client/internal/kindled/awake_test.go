package kindled

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestKeepAwakeSetsThePropertyAndReadsItBack(t *testing.T) {
	for _, tc := range []struct {
		on   bool
		want string
	}{{true, "1"}, {false, "0"}} {
		var calls []string
		run := func(name string, args ...string) (string, error) {
			calls = append(calls, name+" "+strings.Join(args, " "))
			return tc.want, nil
		}
		got, err := KeepAwake(tc.on, run)
		if err != nil || got != tc.want {
			t.Fatalf("on=%v: got %q, %v", tc.on, got, err)
		}
		want := []string{
			"/usr/bin/lipc-set-prop com.lab126.powerd preventScreenSaver " + tc.want,
			"/usr/bin/lipc-get-prop com.lab126.powerd preventScreenSaver",
		}
		if strings.Join(calls, "|") != strings.Join(want, "|") {
			t.Fatalf("on=%v: calls %v", tc.on, calls)
		}
	}
}

func TestKeepAwakeReportsAFailedCommand(t *testing.T) {
	run := func(string, ...string) (string, error) { return "no such property", errors.New("exit status 1") }
	if _, err := KeepAwake(true, run); err == nil || !strings.Contains(err.Error(), "no such property") {
		t.Fatalf("got %v", err)
	}
}

func TestStalled(t *testing.T) {
	start := time.Now() // carries a monotonic reading, as in the poll loop
	minute := time.Minute
	if got := Stalled(time.Time{}, start, minute); got != 0 {
		t.Fatalf("first poll: %v", got)
	}
	if got := Stalled(start, start.Add(90*time.Second), minute); got != 0 {
		t.Fatalf("a slow poll is no stall: %v", got)
	}
	// A suspended Kindle: the wall clock moved on, the monotonic clock did not.
	woke := start.Add(time.Minute).Round(0).Add(4 * time.Minute)
	if got := Stalled(start, woke, minute); got != 5*time.Minute {
		t.Fatalf("after sleep: %v", got)
	}
}
