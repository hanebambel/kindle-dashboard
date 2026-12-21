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

func TestStatusBarHidesOnlyOnFirmwareBefore565(t *testing.T) {
	for pretty, want := range map[string]bool{
		"Kindle 5.6.1.1 (2689890035)\n": true,
		"Kindle 5.3.9 (2001230046)":     true,
		"Kindle 5.6.5 (2700000000)":     false,
		"Kindle 5.12.2.2 (3600000000)":  false,
		"Kindle 5.16 (1)":               false,
		"":                              false, // unknown firmware: leave the Kindle alone
	} {
		if got := StatusBarHides(pretty); got != want {
			t.Errorf("%q: got %v", pretty, got)
		}
	}
}

func TestStatusBarAsksTheBarToHideOrShow(t *testing.T) {
	for show, call := range map[bool]string{false: "hideMe", true: "showMe"} {
		var got []string
		run := func(name string, args ...string) (string, error) {
			got = append([]string{name}, args...)
			return "", nil
		}
		if err := StatusBar(show, run); err != nil {
			t.Fatal(err)
		}
		want := `{"pillowId": "default_status_bar", "function": "nativeBridge.` + call + `();"}`
		if len(got) != 4 || got[0] != "/usr/bin/lipc-set-prop" || got[1] != "com.lab126.pillow" || got[2] != "interrogatePillow" || got[3] != want {
			t.Errorf("show=%v: %q", show, got)
		}
	}
	failing := func(string, ...string) (string, error) { return "no pillow", errors.New("exit status 1") }
	if err := StatusBar(false, failing); err == nil || !strings.Contains(err.Error(), "no pillow") {
		t.Errorf("got %v", err)
	}
}
