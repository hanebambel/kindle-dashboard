package kindled

import (
	"bytes"
	"encoding/binary"
	"io"
	"testing"
	"time"
)

func packEvent(t uint16, c uint16, v int32) []byte {
	buf := make([]byte, 16)
	// sec, usec, type, code, value (little-endian on ARM)
	binary.LittleEndian.PutUint32(buf[0:4], 0)
	binary.LittleEndian.PutUint32(buf[4:8], 0)
	binary.LittleEndian.PutUint16(buf[8:10], t)
	binary.LittleEndian.PutUint16(buf[10:12], c)
	binary.LittleEndian.PutUint32(buf[12:16], uint32(v))
	return buf
}

func TestReadTapsEmitsOnButtonRelease(t *testing.T) {
	var buf bytes.Buffer
	buf.Write(packEvent(3, 53, 432))  // EV_ABS ABS_MT_POSITION_X=432
	buf.Write(packEvent(3, 54, 600))  // EV_ABS ABS_MT_POSITION_Y=600
	buf.Write(packEvent(1, 330, 1))   // EV_KEY BTN_TOUCH down
	buf.Write(packEvent(0, 0, 0))     // EV_SYN
	buf.Write(packEvent(1, 330, 0))   // EV_KEY BTN_TOUCH up   <-- emit here

	taps := make(chan Tap, 4)
	err := ReadTaps(io.NopCloser(&buf), taps)
	if err != nil && err != io.EOF {
		t.Fatalf("ReadTaps: %v", err)
	}
	close(taps)

	var got []Tap
	for tap := range taps {
		got = append(got, tap)
	}
	if len(got) != 1 || got[0].X != 432 || got[0].Y != 600 {
		t.Errorf("taps=%+v", got)
	}
}

func TestReadTapsIgnoresMoveWithoutRelease(t *testing.T) {
	// Move/sync events without a BTN_TOUCH release should not emit.
	var buf bytes.Buffer
	buf.Write(packEvent(3, 53, 100))
	buf.Write(packEvent(3, 54, 200))
	buf.Write(packEvent(0, 0, 0))

	taps := make(chan Tap, 4)
	err := ReadTaps(io.NopCloser(&buf), taps)
	if err != nil && err != io.EOF {
		t.Fatalf("ReadTaps: %v", err)
	}
	close(taps)
	if got := len(taps); got != 0 {
		t.Errorf("expected 0 taps, got %d", got)
	}
}

// packEventAt is packEvent with a kernel timestamp in milliseconds.
func packEventAt(ms uint32, t uint16, c uint16, v int32) []byte {
	buf := packEvent(t, c, v)
	binary.LittleEndian.PutUint32(buf[0:4], ms/1000)
	binary.LittleEndian.PutUint32(buf[4:8], ms%1000*1000)
	return buf
}

func TestReadTapsMeasuresHowLongATouchWasHeld(t *testing.T) {
	var buf bytes.Buffer
	// A short tap: 150 ms between first contact and release.
	buf.Write(packEventAt(5000, 3, 53, 100))
	buf.Write(packEventAt(5000, 3, 54, 200))
	buf.Write(packEventAt(5000, 1, 330, 1))
	buf.Write(packEventAt(5150, 1, 330, 0))
	buf.Write(packEventAt(5150, 0, 0, 0))
	// A long press: held for 900 ms. The driver sends no BTN_TOUCH down here,
	// so the first position after the last release has to count as the start.
	buf.Write(packEventAt(9000, 3, 53, 300))
	buf.Write(packEventAt(9000, 3, 54, 400))
	buf.Write(packEventAt(9400, 0, 0, 0))
	buf.Write(packEventAt(9900, 1, 330, 0))
	// What a driver may send after the release in the same frame (tracking id
	// -1, the position once more) is not a new contact ...
	buf.Write(packEventAt(9900, 3, 57, -1))
	buf.Write(packEventAt(9900, 3, 53, 300))
	buf.Write(packEventAt(9900, 0, 0, 0))
	// ... or the next tap, ten seconds later, would count as held all that time.
	buf.Write(packEventAt(20000, 3, 53, 10))
	buf.Write(packEventAt(20100, 1, 330, 0))

	taps := make(chan Tap, 4)
	if err := ReadTaps(io.NopCloser(&buf), taps); err != nil && err != io.EOF {
		t.Fatalf("ReadTaps: %v", err)
	}
	close(taps)
	var got []Tap
	for tap := range taps {
		got = append(got, tap)
	}
	want := []Tap{
		{X: 100, Y: 200, Held: 150 * time.Millisecond},
		{X: 300, Y: 400, Held: 900 * time.Millisecond},
		{X: 10, Y: 400, Held: 100 * time.Millisecond},
	}
	if len(got) != len(want) {
		t.Fatalf("taps=%+v", got)
	}
	for i, long := range []bool{false, true, false} {
		if got[i] != want[i] || got[i].Long() != long {
			t.Errorf("tap %d = %+v (long=%v), want %+v (long=%v)", i, got[i], got[i].Long(), want[i], long)
		}
	}
}

func TestTapRangesAreTapLightAndQuit(t *testing.T) {
	for _, c := range []struct {
		held       time.Duration
		long, quit bool
	}{
		{0, false, false},
		{699 * time.Millisecond, false, false},
		{700 * time.Millisecond, true, false},
		{3900 * time.Millisecond, true, false},
		{4 * time.Second, true, true},
		{30 * time.Second, true, true},
	} {
		tap := Tap{Held: c.held}
		if tap.Long() != c.long || tap.Quit() != c.quit {
			t.Errorf("held %v: long=%v quit=%v, want long=%v quit=%v", c.held, tap.Long(), tap.Quit(), c.long, c.quit)
		}
	}
}
