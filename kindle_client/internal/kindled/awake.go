package kindled

import (
	"fmt"
	"os/exec"
	"strings"
	"time"
)

const awakeProp = "preventScreenSaver" // 1: the Kindle stays in its active state

// KeepAwake tells the Kindle's power daemon to stay awake (on) or to sleep as
// usual again. Left alone, a Kindle starts its screen saver after ten minutes
// without a touch and suspends a minute later; suspended, it runs nothing, so
// the dashboard stands still. Returns the value the daemon reports afterwards.
// run is overridable for tests; nil runs the Kindle's own commands.
func KeepAwake(on bool, run func(name string, args ...string) (string, error)) (string, error) {
	if run == nil {
		run = func(name string, args ...string) (string, error) {
			out, err := exec.Command(name, args...).CombinedOutput()
			return strings.TrimSpace(string(out)), err
		}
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
