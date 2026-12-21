package kindled

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"strings"
	"sync"
)

type Display struct {
	PNGPath string
	// EipsRun is overridable for tests. Defaults to /usr/sbin/eips.
	EipsRun func(args ...string) (string, error)
	// Drawing happens from the poll loop and, for Close, from the touch reader.
	mu sync.Mutex
}

func (d *Display) eips() func(args ...string) (string, error) {
	if d.EipsRun != nil {
		return d.EipsRun
	}
	return func(args ...string) (string, error) {
		out, err := exec.Command("/usr/sbin/eips", args...).CombinedOutput()
		return strings.TrimSpace(string(out)), err
	}
}

// Close clears the screen, prints one line of text and keeps the display
// locked: a dashboard image that is on its way can no longer be drawn over it.
// For the moment before the process exits.
func (d *Display) Close(text string) {
	d.mu.Lock()
	d.eips()("-c")
	d.eips()("1", "2", text) // column, row, text: as the launcher scripts do
}

func (d *Display) Show(png []byte) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	compatiblePNG, err := to8BitGrayscalePNG(png)
	if err != nil {
		return err
	}
	if err := os.WriteFile(d.PNGPath, compatiblePNG, 0644); err != nil {
		return err
	}
	out, err := d.eips()("-f", "-g", d.PNGPath)
	if err != nil {
		if out != "" {
			return fmt.Errorf("%w: %s", err, out)
		}
		return err
	}
	return nil
}

func to8BitGrayscalePNG(src []byte) ([]byte, error) {
	img, err := png.Decode(bytes.NewReader(src))
	if err != nil {
		return nil, fmt.Errorf("decode png: %w", err)
	}
	// The server already sends 8-bit gray; only convert other inputs pixel by pixel.
	gray, ok := img.(*image.Gray)
	if !ok {
		bounds := img.Bounds()
		gray = image.NewGray(bounds)
		for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
			for x := bounds.Min.X; x < bounds.Max.X; x++ {
				gray.Set(x, y, color.GrayModel.Convert(img.At(x, y)))
			}
		}
	}
	buf := &bytes.Buffer{}
	if err := png.Encode(buf, gray); err != nil {
		return nil, fmt.Errorf("encode grayscale png: %w", err)
	}
	return buf.Bytes(), nil
}
