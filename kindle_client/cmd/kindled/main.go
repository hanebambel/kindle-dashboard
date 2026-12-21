package main

import (
	"flag"
	"log"
	"os"
	"os/signal"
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

	// Touches are sorted where they are read, not in the main loop: that one
	// can sit in a server call for up to 30 s, and the way out must not wait.
	taps := make(chan kindled.Tap, 8)
	touches := make(chan kindled.Tap)
	go func() {
		for tap := range touches {
			// Every touch is logged with its hold time: it tells a press that
			// was not seen from one that was too short.
			log.Printf("touch at %d,%d held %d ms", tap.X, tap.Y, tap.Held.Milliseconds())
			switch {
			case tap.Quit():
				log.Printf("held to quit: stopping")
				disp.Close("Dashboard stopped. Start it again from KUAL.")
				os.Exit(0)
			case tap.Long():
				// Handled on the Kindle alone: no server, no redraw.
				if on, err := light.Toggle(); err != nil {
					log.Printf("light: %v", err)
				} else {
					log.Printf("long press: light on=%v", on)
				}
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

	tick := time.NewTicker(time.Duration(cfg.PollInterval) * time.Second)
	defer tick.Stop()
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGTERM, syscall.SIGINT)

	for {
		select {
		case <-sigs:
			log.Printf("shutdown")
			return
		case <-tick.C:
			png, err := client.FetchDashboard()
			if err != nil {
				log.Printf("fetch: %v", err)
				continue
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
