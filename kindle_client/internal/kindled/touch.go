package kindled

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// EVIOCGRAB from linux/input.h: _IOW('E', 0x90, int).
const eviocgrab = 0x40044590

// Grab takes the touchscreen for this process alone. Without it every touch
// also reaches the Kindle's own screens under the dashboard, where it opens
// books and turns pages. The kernel drops the grab when f is closed or the
// process ends, however it ends.
func Grab(f *os.File) error {
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), eviocgrab, 1); errno != 0 {
		return fmt.Errorf("grab touchscreen: %w", errno)
	}
	return nil
}

const (
	evSyn = 0
	evKey = 1
	evAbs = 3

	synReport      = 0
	btnTouch       = 330
	absMtPositionX = 53
	absMtPositionY = 54
)

const (
	// A touch held at least this long is a long press, not a tap.
	longPress = 700 * time.Millisecond
	// Held this long it stops the dashboard: the way out when it covers the
	// Kindle's own screens. Documented as "about five seconds".
	quitPress = 4 * time.Second
)

// Tap is one finished touch: where the finger was, and for how long.
type Tap struct {
	X, Y int
	Held time.Duration
}

// Long reports whether the touch was a long press (which includes a Quit press).
func (t Tap) Long() bool { return t.Held >= longPress }

// Quit reports whether the touch was held long enough to stop the dashboard.
func (t Tap) Quit() bool { return t.Held >= quitPress }

// ReadTaps parses input_event structs from r (16 bytes each) and pushes a Tap
// onto out for each BTN_TOUCH release. Returns when r returns EOF/error.
func ReadTaps(r io.ReadCloser, out chan<- Tap) error {
	defer r.Close()
	br := bufio.NewReader(r)
	buf := make([]byte, 16)
	var x, y int
	// Kernel time of the first contact of the current touch, -1 between touches.
	// Not every driver sends BTN_TOUCH down, so a position counts as contact too.
	// ponytail: measured at release, so the light switches when the finger
	// lifts; switching while still holding needs a timer next to this reader.
	start := time.Duration(-1)
	// Set by a release until the sync that ends its frame: a position that
	// some drivers repeat after the release must not start the next touch.
	released := false
	for {
		if _, err := io.ReadFull(br, buf); err != nil {
			if err == io.EOF || err == io.ErrUnexpectedEOF {
				return io.EOF
			}
			return err
		}
		etype := binary.LittleEndian.Uint16(buf[8:10])
		code := binary.LittleEndian.Uint16(buf[10:12])
		value := int32(binary.LittleEndian.Uint32(buf[12:16]))
		// struct timeval on the Kindle's 32-bit ARM: seconds and microseconds, 4 bytes each.
		at := time.Duration(binary.LittleEndian.Uint32(buf[0:4]))*time.Second +
			time.Duration(binary.LittleEndian.Uint32(buf[4:8]))*time.Microsecond
		contact := false
		switch etype {
		case evAbs:
			switch code {
			case absMtPositionX:
				x, contact = int(value), true
			case absMtPositionY:
				y, contact = int(value), true
			}
		case evKey:
			if code == btnTouch && value == 0 {
				tap := Tap{X: x, Y: y}
				if start >= 0 {
					tap.Held = at - start
				}
				out <- tap
				start, released = -1, true
			} else if code == btnTouch {
				contact = true
			}
		case evSyn:
			if code == synReport {
				released = false
			}
		}
		if contact && start < 0 && !released {
			start = at
		}
	}
}

// FindTouchscreen scans /proc/bus/input/devices and returns /dev/input/eventN
// for the first device whose Name contains any of the substrings.
// Defaults to looking for "cyttsp", "synaptics", or "_mt".
func FindTouchscreen(matchers ...string) (string, error) {
	if len(matchers) == 0 {
		matchers = []string{"cyttsp", "synaptics", "_mt"}
	}
	body, err := os.ReadFile("/proc/bus/input/devices")
	if err != nil {
		return "", err
	}
	blocks := strings.Split(string(body), "\n\n")
	re := regexp.MustCompile(`event\d+`)
	for _, blk := range blocks {
		lower := strings.ToLower(blk)
		match := false
		for _, m := range matchers {
			if strings.Contains(lower, strings.ToLower(m)) {
				match = true
				break
			}
		}
		if !match {
			continue
		}
		if dev := re.FindString(blk); dev != "" {
			return "/dev/input/" + dev, nil
		}
	}
	return "", fmt.Errorf("no touchscreen found")
}
