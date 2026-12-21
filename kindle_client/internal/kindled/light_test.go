package kindled

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// fakeLipc answers lipc-get-prop with `level` and records every call.
func fakeLipc(level string, calls *[]string) func(name string, args ...string) (string, error) {
	return func(name string, args ...string) (string, error) {
		*calls = append(*calls, filepath.Base(name)+" "+strings.Join(args, " "))
		if strings.HasSuffix(name, "lipc-get-prop") {
			return level, nil
		}
		return "", nil
	}
}

func TestLightToggleSwitchesOnToTheConfiguredLevel(t *testing.T) {
	var calls []string
	l := &Light{Level: 12, Run: fakeLipc("0\n", &calls)}
	if on, err := l.Toggle(); err != nil || !on {
		t.Fatalf("Toggle: on=%v err=%v", on, err)
	}
	want := []string{
		"lipc-get-prop com.lab126.powerd flIntensity",
		"lipc-set-prop com.lab126.powerd flIntensity 12",
	}
	if !reflect.DeepEqual(calls, want) {
		t.Errorf("calls=%q", calls)
	}
}

func TestLightToggleSwitchesOffAndZeroesTheDriverFile(t *testing.T) {
	// The framework's level 0 still glows on some models; the driver file is
	// what really turns the LEDs off.
	sysfs := filepath.Join(t.TempDir(), "brightness")
	if err := os.WriteFile(sysfs, []byte("512"), 0644); err != nil {
		t.Fatal(err)
	}
	var calls []string
	l := &Light{Level: 12, Run: fakeLipc("7", &calls), SysfsPaths: []string{"/nonexistent/fl", sysfs}}
	if on, err := l.Toggle(); err != nil || on {
		t.Fatalf("Toggle: on=%v err=%v", on, err)
	}
	if calls[len(calls)-1] != "lipc-set-prop com.lab126.powerd flIntensity 0" {
		t.Errorf("calls=%q", calls)
	}
	if got, _ := os.ReadFile(sysfs); string(got) != "0" {
		t.Errorf("driver file = %q, want 0", got)
	}
}

func TestLightToggleReportsAnUnreadableLevel(t *testing.T) {
	for _, run := range []func(string, ...string) (string, error){
		func(string, ...string) (string, error) { return "", errors.New("exit status 1") },
		func(string, ...string) (string, error) { return "no such property", nil },
	} {
		if _, err := (&Light{Level: 10, Run: run}).Toggle(); err == nil {
			t.Error("expected an error")
		}
	}
}
