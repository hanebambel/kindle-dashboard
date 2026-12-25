# Kindle Dashboard Client (kindled)

A single static Go binary for jailbroken Kindle Paperwhite 1/2. Polls the
backend for the dashboard PNG, displays it with `eips`, and forwards touch
events to `POST /tap/<name>`.

## Install on the Kindle

1. Jailbreak your Kindle (https://kindlemodding.org/jailbreaking/).
2. Install KUAL (https://www.mobileread.com/forums/showthread.php?t=203326).
3. Download [kindledashboard-kindle.zip](https://github.com/hanebambel/kindle-dashboard/releases/latest/download/kindledashboard-kindle.zip)
   and unpack it. It contains the script `setup.sh` and the folder `kindledashboard`.
4. If a dashboard already runs on the Kindle, stop it (hold a finger on the screen for five seconds). Connect the Kindle by USB.
5. On macOS or Linux, open a terminal in the unpacked folder and run:

   ```
   sh setup.sh
   ```

   The first time it asks for everything, later it shows a menu:

   ```
   Kindle: /Volumes/Kindle

     1) ioBroker     http://192.168.1.10:8080
     2) Dashboard    morning
     3) Device name  kitchen
     4) Program      up to date
     s) Save and quit
     q) Quit without saving
   ```

   It searches your network for the adapter on port 8080. If the adapter uses another port or is in another network, type the
   address. The search and the list of dashboards need an adapter newer than 0.2.0; with an older one, type address and name.
   The script changes only the settings shown here. All others in `kindledashboard.conf` stay as they are.
6. Eject the Kindle. Open KUAL → "Kindle Dashboard" → "Start dashboard".

To update the program, repeat steps 3 to 5 and choose 4 in the menu.

### Install by hand

For Windows, or to change the settings the script does not show. Instead of step 5:

1. Copy the folder `kindledashboard` into `extensions` on the Kindle drive. Do not replace `extensions` itself.
2. Put `kindledashboard.conf` at the top level of the Kindle drive, not into a folder. The adapter's editor offers the
   finished file under **Set up a Kindle**. Or copy `config.example.conf` from the ZIP there under that name and edit it:

   | Setting | Meaning |
   |---|---|
   | `server_url` | address of the adapter, `http://<IP of ioBroker>:<port>`, without a slash at the end |
   | `dashboard` | name of the dashboard |
   | `device_id` | any name, different on each Kindle (it remembers which tile is enlarged) |
   | `poll_interval` | seconds between two refreshes |
   | `light_level` | optional, 1-24, default 10: brightness that a long press switches on |
   | `keep_awake` | optional, default 1: see "Power" below |

To update, copy the folder again. The configuration stays, because it is not in that folder.

## Stopping the dashboard from the Kindle

Hold a finger anywhere on the screen for about five seconds and lift it:
`kindled` clears the screen, prints "Dashboard stopped" and exits. The Kindle
then repaints its own screen at the next touch or key press. Start the
dashboard again from KUAL.

This is the way out when the dashboard covers something you need: it redraws
every minute and after every tap, also over the lock screen, the Kindle's
menus and the USB screen. Stop it before you connect the Kindle to a computer.

## Power

Left alone, a Kindle starts its screen saver after ten minutes without a touch
and suspends about a minute later. Suspended, it runs nothing: the dashboard
stands still on its last image until someone wakes the Kindle.

So `kindled` keeps the Kindle awake while it runs
(`lipc-set-prop com.lab126.powerd preventScreenSaver 1`) and hands that back
when it stops. An awake Kindle empties its battery much faster than a sleeping
one: keep it on a charger. `keep_awake=0` in the config leaves the Kindle's
sleep as it is.

An awake Kindle also redraws its status bar (clock, Wi-Fi, battery) over the
dashboard whenever one of them changes. On firmware before 5.6.5 (a Paperwhite 1,
for one) `kindled` asks the bar to hide while it runs and to show again when it
stops. On later firmware that request is not reliable, so it is not made; there
the bar still shows through until the next refresh. If `kindled` is killed, the bar stays hidden until the Kindle
is restarted.

The log tells what happened: `keep awake: preventScreenSaver=1` and
`firmware "Kindle 5.6.1.1 (...)": status bar hidden=true` at the start,
and `no poll for 4m46s: the Kindle was asleep or the process was stopped` when
the dashboard stood still for a while.

## Touches

While it runs, `kindled` takes the touchscreen for itself (`EVIOCGRAB`), so a
touch on the dashboard does not also open a book on the Kindle's home screen
underneath. The Kindle gets its touches back when `kindled` stops or dies. If
the grab fails, the log says so and touches reach both.

## Front light

Hold a finger anywhere on the screen for about a second and lift it: the front
light switches on (to `light_level`) or off. This happens on the Kindle alone,
without the server. A short tap still goes to the server and zooms the widget.

`kindled` sets the same value as the Kindle's own brightness slider
(`lipc-set-prop com.lab126.powerd flIntensity`), so the two stay in step.

If it does not work, the log tells where: every touch is logged as
`touch held N ms` (a long press needs 700 ms, stopping 4 s), each switch as
`long press: light on=true|false`, and a line starting with `light:` means the
Kindle refused the command.

## Taps nobody made

A Kindle left alone can report a short touch in the moment the screen is
redrawn, which would zoom a widget by itself. A tap that ends during a redraw
or within 1.5 s after it is therefore ignored and logged as
`tap ignored: the screen was redrawing`; tap again. Long presses always count.
Each touch line carries the distance to the last redraw
(`touch held 57 ms, 240 ms after draw`).

## Logs

When started from KUAL, logs are written to
`/mnt/us/extensions/kindledashboard/kindledashboard.log`, which is visible
over USB in `extensions/kindledashboard/kindledashboard.log`.

If you run `kindled` manually without the launcher, the binary default remains
`/tmp/kindledashboard.log`.

The launcher now also appends its own startup diagnostics there, so a missing
or crashing binary should still leave a log entry.

## Auto-start on boot

Drop an upstart job at `/etc/init/kindled.conf` on the Kindle (requires
root via SSH or a hotfix):

```
start on started lab126_gui
stop on stopping lab126_gui
respawn
exec /mnt/us/extensions/kindledashboard/bin/start.sh
```

## Build it yourself

Only needed to change the client; releases contain the finished program.

```bash
make build
```

By default this uses `GOTOOLCHAIN=go1.19.13` to produce a binary that stays
compatible with older Kindle kernels. Go 1.20+ switched the Linux runtime to
`epoll_pwait`, which crashes on PW1/PW2 with `runtime: netpoll failed`.

Produces `build/kindled` — a statically-linked ARMv7 binary suitable for PW1/PW2.

`make package` also puts it with `setup.sh` and the KUAL files into `build/kindledashboard-kindle.zip`, the file of the releases.

If you want to override the toolchain explicitly:

```bash
GOTOOLCHAIN=go1.19.13 make build
```

## What it does NOT do (v1)

- No tap visual feedback (the new image arriving is the feedback).
- No multi-touch or swipes. A long press switches the front light, a very long one stops the dashboard.
- Does not stop the native Kindle framework — status bar / notifications
  remain visible. (See `docs/superpowers/specs/2026-05-20-kindle-client-touch-design.md`.)
- No screen-rotation handling. Portrait orientation assumed.

## Troubleshooting

- **KUAL only shows `kindled started (pid ...)`:** that message is from the
  launcher script. The dashboard should replace it on the next successful
  render. If the message stays on screen, the client likely failed to fetch or
  draw the dashboard; inspect
  `extensions/kindledashboard/kindledashboard.log` after reconnecting over USB.
- **No log file appears at all:** the Kindle is probably still using an older
  `bin/start.sh`, or the extension files were copied to a different folder than
  `extensions/kindledashboard/`. Re-copy `kual_extension/bin/start.sh` and
  `build/kindled`, then start it again.
- **`nohup: not found` in the log:** some Kindle shells do not ship `nohup`.
  Use the current `kual_extension/bin/start.sh`; it starts `kindled` in the
  background without that dependency.
- **`runtime: netpoll failed` with `epollwait ... failed with 38`:** the
  binary was built with too new a Go toolchain for the Kindle kernel. Rebuild
  with `make build` from this repo, which pins `GOTOOLCHAIN=go1.19.13`, then
  copy the new `build/kindled` to `extensions/kindledashboard/bin/kindled`.
- **Black screen on start:** check
  `extensions/kindledashboard/kindledashboard.log` if started via KUAL, or
  `/tmp/kindledashboard.log` if you launched the binary manually. Common
  causes: bad `server_url`, no Wi-Fi, server unreachable.
- **Touch does nothing:** confirm `cat /proc/bus/input/devices | grep -i name`
  shows your touchscreen. If the name doesn't match `cyttsp`, `synaptics`,
  or `_mt`, edit `internal/kindled/touch.go` `FindTouchscreen` matchers
  and rebuild.
- **Ghosting:** `kindled` calls `eips -f` (full refresh) every cycle, so
  this should not occur. If it does, ensure `eips` is `/usr/sbin/eips`.

## Layout

```
kindle_client/
├── go.mod
├── Makefile
├── README.md
├── config.example.conf
├── setup.sh
├── cmd/kindled/main.go
├── internal/kindled/
│   ├── config.go
│   ├── client.go
│   ├── display.go
│   └── touch.go
└── kual_extension/
    ├── config.xml
    ├── menu.json
    └── bin/{start,stop}.sh
```
