package main

import (
	"flag"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/hanebambel/kindle-dashboard/kindle_client/internal/kindled"
)

func main() {
	cfgPath := flag.String("config", "/mnt/us/kindledashboard.conf", "config file")
	logPath := flag.String("log", "/tmp/kindledashboard.log", "log file (- for stderr)")
	flag.Parse()

	if *logPath != "-" {
		f, err := os.OpenFile(*logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
		if err == nil {
			log.SetOutput(f)
			defer f.Close()
		}
	}

	cfg, err := kindled.LoadConfig(*cfgPath)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	client := &kindled.Client{
		ServerURL: cfg.ServerURL,
		Dashboard: cfg.Dashboard,
		DeviceID:  cfg.DeviceID,
	}
	disp := &kindled.Display{PNGPath: "/tmp/kindled-dash.png"}
	light := &kindled.Light{Level: cfg.LightLevel}

	// While the dashboard runs, the Kindle stays awake and keeps its status bar
	// off the screen. handBack undoes both: on every way out, or the Kindle
	// would never sleep again and stay without its bar.
	handBack := func() {}
	if cfg.KeepAwake {
		// The answers are logged: they show what this Kindle knows.
		if got, err := kindled.KeepAwake(true, nil); err != nil {
			log.Printf("keep awake: %v", err)
		} else {
			log.Printf("keep awake: preventScreenSaver=%s", got)
		}
		firmware, _ := os.ReadFile("/etc/prettyversion.txt")
		hideBar := kindled.StatusBarHides(string(firmware))
		log.Printf("firmware %q: status bar hidden=%v", strings.TrimSpace(string(firmware)), hideBar)
		if hideBar {
			if err := kindled.StatusBar(false, nil); err != nil {
				log.Printf("%v", err)
			}
		}
		handBack = func() {
			if hideBar {
				if err := kindled.StatusBar(true, nil); err != nil {
					log.Printf("%v", err)
				}
			}
			if _, err := kindled.KeepAwake(false, nil); err != nil {
				log.Printf("keep awake off: %v", err)
			}
		}
	}

	// Touches are sorted where they are read, not in the main loop: that one
	// can sit in a server call for up to 30 s, and the way out must not wait.
	taps := make(chan kindled.Tap, 8)
	touches := make(chan kindled.Tap)
	go func() {
		for tap := range touches {
			// Every touch is logged with its hold time: it tells a press that
			// was not seen from one that was too short. Not where it was: the
			// touches include the Kindle's unlock code.
			sinceDraw := disp.SinceDraw()
			if sinceDraw != kindled.NeverDrawn {
				log.Printf("touch held %d ms, %d ms after draw", tap.Held.Milliseconds(), sinceDraw.Milliseconds())
			} else {
				log.Printf("touch held %d ms", tap.Held.Milliseconds())
			}
			switch {
			case tap.Quit():
				log.Printf("held to quit: stopping")
				handBack()
				disp.Close("Dashboard stopped. Start it again from KUAL.")
				os.Exit(0)
			case tap.Long():
				// Handled on the Kindle alone: no server, no redraw.
				if on, err := light.Toggle(); err != nil {
					log.Printf("light: %v", err)
				} else {
					log.Printf("long press: light on=%v", on)
				}
			case sinceDraw < kindled.DrawQuiet:
				// Long presses above stay: the way out must always work, and
				// the false contacts are short.
				log.Printf("tap ignored: the screen was redrawing")
			default:
				select {
				case taps <- tap:
				default:
					log.Printf("busy: tap dropped")
				}
			}
		}
	}()
	go func() {
		for {
			path, err := kindled.FindTouchscreen()
			if err != nil {
				log.Printf("find touchscreen: %v", err)
				time.Sleep(10 * time.Second)
				continue
			}
			f, err := os.Open(path)
			if err != nil {
				log.Printf("open %s: %v", path, err)
				time.Sleep(5 * time.Second)
				continue
			}
			if err := kindled.Grab(f); err != nil {
				log.Printf("%v: touches also reach the Kindle's own screens", err)
			}
			if err := kindled.ReadTaps(f, touches); err != nil {
				log.Printf("read taps: %v", err)
			}
			time.Sleep(time.Second)
		}
	}()

	// Initial draw. The touch readers above already run, so the way out works
	// even while this first fetch waits for the server.
	if png, err := client.FetchDashboard(); err == nil {
		if err := disp.Show(png); err != nil {
			log.Printf("initial display: %v", err)
		}
	} else {
		log.Printf("initial fetch failed: %v", err)
	}

	interval := time.Duration(cfg.PollInterval) * time.Second
	tick := time.NewTicker(interval)
	var lastPoll time.Time
	failed := 0
	defer tick.Stop()
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGTERM, syscall.SIGINT)

	for {
		select {
		case <-sigs:
			log.Printf("shutdown")
			handBack()
			return
		case now := <-tick.C:
			if gap := kindled.Stalled(lastPoll, now, interval); gap > 0 {
				log.Printf("no poll for %s: the Kindle was asleep or the process was stopped", gap.Round(time.Second))
			}
			lastPoll = now
			png, err := client.FetchDashboard()
			if err != nil {
				failed++
				log.Printf("fetch: %v", err)
				continue
			}
			if failed > 0 {
				log.Printf("fetch works again after %d failed", failed)
				failed = 0
			}
			if err := disp.Show(png); err != nil {
				log.Printf("display: %v", err)
			}
		case tap := <-taps:
			png, err := client.PostTap(tap.X, tap.Y)
			if err != nil {
				log.Printf("tap post: %v", err)
				continue
			}
			if err := disp.Show(png); err != nil {
				log.Printf("display: %v", err)
			}
		}
	}
}
