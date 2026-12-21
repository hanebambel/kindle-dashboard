package kindled

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

const (
	lipcGet   = "/usr/bin/lipc-get-prop"
	lipcSet   = "/usr/bin/lipc-set-prop"
	lightProp = "flIntensity" // 0-24, the value behind the Kindle's own brightness slider
)

// Driver files of the front light. The framework's level 0 leaves the LEDs
// glowing faintly on some models; writing 0 here turns them off for real.
var lightSysfs = []string{
	"/sys/class/backlight/max77696-bl/brightness",               // Paperwhite 2 and later
	"/sys/devices/system/fl_tps6116x/fl_tps6116x0/fl_intensity", // Paperwhite 1
}

// Light switches the Kindle's front light through the framework's power daemon.
type Light struct {
	Level int // brightness for "on", 1-24
	// Run and SysfsPaths are overridable for tests.
	Run        func(name string, args ...string) (string, error)
	SysfsPaths []string
}

func (l *Light) run(name string, args ...string) (string, error) {
	if l.Run != nil {
		return l.Run(name, args...)
	}
	out, err := exec.Command(name, args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// Toggle switches the light off if it is on, and on to Level otherwise. The
// current state is read from the Kindle each time, so a change made in the
// Kindle's own menu is taken into account. Reports whether the light is now on.
func (l *Light) Toggle() (bool, error) {
	out, err := l.run(lipcGet, "com.lab126.powerd", lightProp)
	if err != nil {
		return false, fmt.Errorf("read light level: %v: %s", err, out)
	}
	current, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil {
		return false, fmt.Errorf("read light level: unexpected answer %q", out)
	}
	on := current == 0
	level := 0
	if on {
		level = l.Level
	}
	if out, err := l.run(lipcSet, "com.lab126.powerd", lightProp, strconv.Itoa(level)); err != nil {
		return false, fmt.Errorf("set light level %d: %v: %s", level, err, out)
	}
	if !on {
		paths := l.SysfsPaths
		if paths == nil {
			paths = lightSysfs
		}
		for _, path := range paths {
			// Best effort: only the file of this model exists. No O_CREATE.
			if f, err := os.OpenFile(path, os.O_WRONLY|os.O_TRUNC, 0); err == nil {
				f.WriteString("0")
				f.Close()
			}
		}
	}
	return on, nil
}
