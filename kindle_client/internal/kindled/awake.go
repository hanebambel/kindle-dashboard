package kindled

import (
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// runCommand gives up after ten seconds: the way out of the dashboard runs
// these commands, and it holds the touchscreen until it is through.
func runCommand(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

const awakeProp = "preventScreenSaver" // 1: the Kindle stays in its active state

// KeepAwake tells the Kindle's power daemon to stay awake (on) or to sleep as
// usual again. Left alone, a Kindle starts its screen saver after ten minutes
// without a touch and suspends a minute later; suspended, it runs nothing, so
// the dashboard stands still. Returns the value the daemon reports afterwards.
// run is overridable for tests; nil runs the Kindle's own commands.
func KeepAwake(on bool, run func(name string, args ...string) (string, error)) (string, error) {
	if run == nil {
		run = runCommand
	}
	value := "0"
	if on {
		value = "1"
	}
	if out, err := run(lipcSet, "com.lab126.powerd", awakeProp, value); err != nil {
		return "", fmt.Errorf("set %s %s: %v: %s", awakeProp, value, err, out)
	}
	out, err := run(lipcGet, "com.lab126.powerd", awakeProp)
	if err != nil {
		return "", fmt.Errorf("read %s: %v: %s", awakeProp, err, out)
	}
	return out, nil
}

// Stalled reports how long the poll loop stood still if two polls are further
// apart on the wall clock than two intervals, else 0. The Kindle was asleep
// then, or the process was stopped.
func Stalled(prev, now time.Time, interval time.Duration) time.Duration {
	// Round(0) drops the monotonic reading: that clock stops while the Kindle
	// is suspended and would always show one interval.
	if gap := now.Round(0).Sub(prev.Round(0)); !prev.IsZero() && gap > 2*interval {
		return gap
	}
	return 0
}

var firmwareRe = regexp.MustCompile(`Kindle (\d+)\.(\d+)(?:\.(\d+))?`)

// StatusBarHides reports whether the Kindle's status bar can be hidden by
// asking it to: so on firmware before 5.6.5, named as in /etc/prettyversion.txt
// ("Kindle 5.6.1.1 (2689890035)"). Later firmware needs rougher means (KOReader
// switches the whole bar-and-dialog layer off and halts the window manager);
// those are not done here.
func StatusBarHides(prettyVersion string) bool {
	m := firmwareRe.FindStringSubmatch(prettyVersion)
	if m == nil {
		return false
	}
	major, _ := strconv.Atoi(m[1])
	minor, _ := strconv.Atoi(m[2])
	patch, _ := strconv.Atoi(m[3]) // "" gives 0
	return major*1_000_000+minor*1_000+patch < 5_006_005
}

// StatusBar hides or shows the Kindle's own status bar (clock, Wi-Fi, battery).
// An awake Kindle redraws it whenever one of them changes, over the dashboard.
// Only for firmware where StatusBarHides.
func StatusBar(show bool, run func(name string, args ...string) (string, error)) error {
	if run == nil {
		run = runCommand
	}
	call := "nativeBridge.hideMe();"
	if show {
		call = "nativeBridge.showMe();"
	}
	request := `{"pillowId": "default_status_bar", "function": "` + call + `"}`
	if out, err := run(lipcSet, "com.lab126.pillow", "interrogatePillow", request); err != nil {
		return fmt.Errorf("status bar %s %v: %s", call, err, out)
	}
	return nil
}
