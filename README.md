# kindledashboard

An ioBroker adapter that turns an old Kindle Paperwhite into a wall dashboard.
You arrange widgets in an editor inside the ioBroker admin, and the Kindle fetches the
rendered grayscale picture over your LAN.

```
┌────────── ioBroker ──────────┐         ┌──── Kindle ────┐
│  kindledashboard (adapter)   │◀── PNG ─│  kindled (Go)  │
│  editor    /dash/<name>.png  │── tap ─▶│  KUAL launcher │
└──────────────────────────────┘         └────────────────┘
```

Widgets: clock, weather, daylight, calendar (iCloud), single ioBroker values, charts of logged
data points, heat pump, Grafana panels.

## Install

Needs Node.js 22.18 or newer, js-controller 7.0.7, admin 8.3.0, and on a Raspberry Pi a 64-bit system.
Check with `node -v`, `iobroker version`, `iobroker version admin` and `uname -m` (`aarch64`).

1. Open the [latest release](https://github.com/hanebambel/kindle-dashboard/releases/latest) and copy the install address from its text.
2. In the ioBroker admin open **Adapters**, switch on expert mode, press **Install from custom URL**
   (the GitHub icon), choose the tab **Custom**, paste the address and install.
3. Open the settings of the new instance. Choose the history instance (empty = the system's default history),
   and enter the Grafana token and the iCloud app-specific password if you use those widgets.
   Dashboards refer to them as `$grafana_token` and `$icloud_app_password`.

The address starts with `https://www.github.com/`. Keep the `www.`: ioBroker refuses release files on `github.com`
with "Invalid URL". If it does not work, there are two other ways:

- Download `iobroker.kindledashboard-<version>.tgz` from the release and choose it in the tab **From file** of the same dialog.
- Copy that file to the ioBroker host and run `iobroker url /path/to/iobroker.kindledashboard-<version>.tgz`,
  then `iobroker add kindledashboard`.

**Update:** the same steps with the address of the new release. Settings and dashboards stay. ioBroker does not report
new versions of this adapter; on GitHub, *Watch → Custom → Releases* does.

Tested on macOS (js-controller 8.0.2, history 5.5.0) and on a 64-bit Raspberry Pi (Node 22.22.2,
js-controller 7.2.5, admin 8.3.27).

## Set up a Kindle

Works with a Paperwhite 1 or 2. The button **Set up a Kindle** in the dashboard editor shows these steps too, with
the configuration file already filled in.

1. [Jailbreak](https://kindlemodding.org/jailbreaking/) the Kindle and install the launcher
   [KUAL](https://www.mobileread.com/forums/showthread.php?t=203326).
2. Download [kindledashboard-kindle.zip](https://github.com/hanebambel/kindle-dashboard/releases/latest/download/kindledashboard-kindle.zip)
   and unpack it. Connect the Kindle by USB and copy the folder `kindledashboard` into the folder `extensions` on the Kindle.
   Do not replace `extensions` itself, or other extensions are lost.
3. In the dashboard editor press **Set up a Kindle**, download `kindledashboard.conf` and put it at the top level of the Kindle
   drive. Check that `server_url` holds the IP address of the ioBroker machine.
4. Eject and unplug the Kindle, open KUAL, choose **Kindle Dashboard**, then **Start dashboard**.

Tap a tile to enlarge it and "back" to return. Hold for one second to switch the light, for five seconds to stop the
dashboard. Stop it before you connect the Kindle to a computer, and keep the Kindle on a charger: it does not sleep while
the dashboard runs.

All settings, auto-start and troubleshooting: [`kindle_client/README.md`](kindle_client/README.md).

## Building a dashboard

Open the tab **Kindle Dashboard** in the ioBroker admin:

1. Click **New** to create a dashboard.
2. Click a widget type under **Add widget**; it lands in the first free spot.
3. Drag and resize on the 12×16 grid (758×1024 px, the Kindle Paperwhite native size).
   With a tile focused, arrow keys move it and <kbd>Del</kbd> removes it.
4. Click a tile to edit its config in the side panel.

Under **Language on the Kindle** choose English or Deutsch for the texts the widgets
render (dates, weather, labels). Everything saves automatically. The canvas shows the real rendered PNG (the same
image the Kindle gets) behind the grid, and it refreshes after every change.

Dashboards are plain JSON files in `iobroker-data/kindledashboard.0/dashboards/`. Editing them by
hand is also fine. You can create several (`morning`, `evening`, `livingroom`, …), one per Kindle or more.

For the **grafana** widget, Grafana needs an image renderer: see [Grafana widget setup](#grafana-widget-setup).

## Choose measurements

Charts and heat pump tiles offer a list of all numbers the chosen history instance logs, by measurement name (the alias
if there is one), data point name and unit. "Other name…" takes any other name, such as an old measurement
no data point is logged under any more. A data point whose logging was just switched on appears within a minute.

## Access

`/dash`, `/tap` and `/health` are open, because the Kindle cannot log in. Editor and API
answer only through the admin, which lets administrators pass. If the admin has no login, so has the
editor. To use the editor directly at `http://<host>:<port>/editor`, set an editor password in the settings.

## Take over dashboards from the Python server

Install the adapter with port 8090, so it runs beside the old server. Then:

```
sudo cp /opt/kindledashboard/config/dashboards/*.json /opt/iobroker/iobroker-data/kindledashboard.0/dashboards/
sudo chown iobroker: /opt/iobroker/iobroker-data/kindledashboard.0/dashboards/*.json
```

No change is needed: `measurement` accepts a data point ID or the alias a data point is
logged under, and the heat pump's data points are now settings of its widgets, preset to
the names used so far. Compare `http://<host>:8090/dash/<name>.png` with the old picture.

To switch over: `sudo systemctl disable --now kindledashboard`, then set the adapter's port to 8080.
The Kindle needs no change. The way back is the reverse.

## Differences from the Python server

- `custom_font_url` in a theme is ignored; only the bundled fonts are used, which have no
  Chinese, Japanese or Korean characters.
- `POST /api/dashboards` takes JSON (`{"name": "kitchen"}`) instead of a form.

## Develop

```
npm run check             # types
npm test                  # unit tests, no network
npm run test:integration  # starts the built adapter under a real js-controller (downloads it)
```

`src/` holds the code, `assets/` templates, fonts and the editor, `admin/` the settings page.
A widget is one object in `src/widgets/`, registered in `src/widgets/index.ts`, with a template in `assets/templates/widgets/`.

## Release

1. Add an entry for the new version to `news` in `io-package.json` (English and German) and commit it.
2. `npm version 0.3.0` sets the version everywhere, commits and tags it. It stops if the news entry is missing.
3. `git push --follow-tags`

GitHub Actions ([`ci.yml`](.github/workflows/ci.yml)) then runs all tests and publishes the release with the adapter package, the
Kindle ZIP and the install address. Without a tag it only runs the tests and keeps both files as artifacts of the run.

## License

[MIT](LICENSE). The bundled fonts, icons and gridstack.js have
[their own licences](assets/static/THIRD-PARTY-LICENSES.txt).

# Python server

The predecessor of the adapter: the same dashboard as a FastAPI server without ioBroker's admin. It is no longer developed and
will be removed.

It renders HTML to PDF with [WeasyPrint](https://weasyprint.org/), rasterizes it with
[pypdfium2](https://github.com/pypdfium2-team/pypdfium2) and reduces it to the Kindle's 16 grey levels with Pillow.

## Built-in widgets

- **clock** — current time and date
- **weather** — current conditions + forecast via [Open-Meteo](https://open-meteo.com/) (no API key),
  plus today's sunrise, sunset and day length. A tile set up with a town name shows that name
  beside the temperature. One set up with latitude and longitude shows the name from its
  `place` field, if any; use that for a place the town search does not find. A long name in
  a tile narrower than the dashboard needs one more row. At full dashboard width the sun times
  sit beside the current conditions; in a narrower tile (at least 6 columns) they take a line of their own,
  so give it one more row.
- **daylight** — day length of today and the next six days as seven bars, via Open-Meteo, for a
  place set up like the weather tile's (town name or latitude/longitude). The bars are scaled to
  the week's range (at least 10 minutes) and do not start at zero; each carries its value.
  Under each day's label are its sunrise and sunset times. Reads best at half the dashboard width or more.
- **iobroker** — single state value via [simple-api](https://github.com/ioBroker/ioBroker.simple-api)
- **grafana** — panel image via Grafana's render API (needs a service-account token)
- **calendar** — upcoming events from an iCloud calendar via CalDAV
- **heatpump** — current heat-pump values (thermal/electrical power, COP, buffer, hot water,
  outside temperature) plus today's and yesterday's consumption and cost, from an InfluxDB 1.x
  that ioBroker logs to; no token needed. Consumption is the time integral of the electrical
  power (about 2 % above the pump's own energy counter in a three-week check); the price per kWh is the latest value of the `strompreis_wp` measurement.
  Measurement names are set in `MEASUREMENTS` in [`app/widgets/heatpump.py`](app/widgets/heatpump.py)
- **heatpump_week** — the heat pump's consumption per day as seven bars (six complete days and
  today so far, drawn as an outline), with the daily average and its cost; same data source and
  calculation as **heatpump**. Reads best at half the dashboard width or more.
- **graph** — line chart of one InfluxDB 1.x measurement over the last hours (default 24),
  with the current value; drawn as plain SVG, so it stays crisp in black/white mode

Adding a new widget is a few small files. See
[`.claude/skills/create-widget/SKILL.md`](.claude/skills/create-widget/SKILL.md)
— if you use Claude Code, just say "add a stocks widget" and the skill will
scaffold it.

## Server setup

### 1. System dependencies

WeasyPrint needs Pango. Install once per host:

- **Raspberry Pi OS / Debian / Ubuntu:**
  ```
  sudo apt install python3-venv libpango-1.0-0 libpangoft2-1.0-0
  ```
- **macOS:**
  ```
  brew install pango
  ```

Python 3.11 or newer is required.

### 2. Clone and install

```
git clone <this-repo> /opt/kindledashboard
cd /opt/kindledashboard
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
```

(Omit `[dev]` for a slimmer install without test deps.)

### 3. Configure secrets (optional)

Only needed for the Grafana and iCloud calendar widgets.

```
cp config/secrets.json.example config/secrets.json
$EDITOR config/secrets.json
```

Inside a widget config, reference a secret by name: `"token": "$grafana_token"`.

### 4. Run

```
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8080
```

Then open `http://<host>:8080/editor` to create dashboards.

Set `KD_EDITOR_PASSWORD` to protect `/editor` and `/api/*` with HTTP Basic auth
(any username). Without it the editor is open to everyone on your network and
a warning is logged at startup. The Kindle endpoints (`/dash`, `/tap`) stay open.

### 5. Deploy as a service (Raspberry Pi)

A systemd unit is provided in `deploy/kindledashboard.service`. It assumes
the repo lives at `/opt/kindledashboard` and a user named `pi`.

```
echo 'KD_EDITOR_PASSWORD=change-me' | sudo tee /opt/kindledashboard/.env
sudo cp deploy/kindledashboard.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kindledashboard
sudo journalctl -u kindledashboard -f
```

## Grafana widget setup

The grafana widget fetches a PNG from Grafana's `/render/d-solo/...` endpoint.
Grafana can't render images by itself. It needs the separate
**Grafana Image Renderer** service, which runs headless Chromium. Since Grafana 12
the renderer is no longer offered as a plugin, so run it as a Docker container
(images exist for amd64 and arm64; on a Pi this needs 64-bit OS, `uname -m` →
`aarch64`).

1. **Start the renderer.** It listens on 8081 inside the container; map it to any
   free host port (8083 here):
   ```
   curl -fsSL https://get.docker.com | sh      # if Docker isn't installed yet
   sudo docker run -d --name grafana-renderer --restart unless-stopped \
     -p 8083:8081 grafana/grafana-image-renderer:latest
   ```

2. **Point Grafana at it.** In `/etc/grafana/grafana.ini`:
   ```ini
   [rendering]
   server_url = http://localhost:8083/render
   callback_url = http://172.17.0.1:3000/
   ```
   `callback_url` is the address the renderer uses to open Grafana. From inside the
   container `localhost` is the container itself, so use the Docker bridge
   address `172.17.0.1` (or the host's LAN IP). Grafana must listen on that
   interface (leave `http_addr` empty). Then restart Grafana:
   `sudo systemctl restart grafana-server`.

3. **Create a token.** In Grafana go to *Administration → Service accounts*,
   create one with the *Viewer* role, add a token, and store it as
   `grafana_token` in `config/secrets.json`.

4. **Test it** on the Grafana host:
   ```
   curl -s -o /tmp/p.png -w '%{http_code} %{time_total}s\n' \
     -H "Authorization: Bearer <token>" \
     "http://localhost:3000/render/d-solo/<uid>/<slug>?panelId=<id>&width=500&height=300"
   ```
   `200` means it works. On a Pi 4 expect ~15s per render; the widget allows
   60s and caches the image for 2 min.

**Widget config.** Take `base_url`, `dashboard_uid` and `dashboard_slug` from
the dashboard URL, e.g.
`http://fuji:3000/d/80f95ab5-ae26-4e2d-afe4-934faaac4dde/heizung` →
`http://fuji:3000`, `80f95ab5-…`, `heizung`. Panel IDs start at 1. You can see
a panel's ID under *Share → Link → Rendered image* (`panelId=` in the URL), or
list all panels with:
```
curl -s -H "Authorization: Bearer <token>" http://<grafana>:3000/api/dashboards/uid/<uid> \
  | python3 -c "import json,sys; [print(p['id'], p['title']) for p in json.load(sys.stdin)['dashboard']['panels']]"
```
The panel renders with the dashboard's default time range.

**Troubleshooting** (`sudo docker logs grafana-renderer`):

| Symptom | Cause |
|---|---|
| "No image renderer available/installed" | `[rendering] server_url` not set, or Grafana not restarted |
| renderer log: `bind: address already in use` | the host port is taken, so pick another `-p <port>:8081` |
| renderer log: `net::ERR_CONNECTION_REFUSED` | `callback_url` points at `localhost`; use `172.17.0.1` |
| widget shows `ReadTimeout` | render took longer than 60s; check the Pi's load and RAM |
| image says "Panel not found" | wrong `panel_id` |

## Endpoints

| Method | Path                                          | Purpose                                 |
|--------|-----------------------------------------------|-----------------------------------------|
| GET    | `/health`                                     | liveness probe                          |
| GET    | `/dash/<name>.png?device=<id>`                | render PNG (per-device zoom state)      |
| POST   | `/tap/<name>` `{device,x,y}`                  | handle a touch, return the new PNG      |
| GET    | `/preview/<name>`                             | render dashboard as HTML                |
| GET    | `/editor`                                     | dashboard editor UI 🔒                  |
| POST   | `/api/dashboards` (form `name`)               | create empty dashboard (409 if exists) 🔒 |
| GET    | `/api/dashboards/<name>`                      | dashboard config as JSON 🔒             |
| DELETE | `/api/dashboards/<name>`                      | delete a dashboard 🔒                   |
| PUT    | `/api/dashboards/<name>/layout`               | replace the widget list 🔒              |
| GET    | `/api/dashboards/<name>/widgets/<id>/config-form` | widget settings form (HTML) 🔒      |
| PATCH  | `/api/dashboards/<name>/widgets/<id>`         | update one widget's config 🔒           |
| PATCH  | `/api/dashboards/<name>` `{dither, lang}`    | change shading mode / language 🔒       |
| PATCH  | `/api/dashboards/<name>/theme`                | merge theme overrides (`null` clears) 🔒 |

🔒 = requires `KD_EDITOR_PASSWORD` when set.

Widget data is cached per widget config for the widget's `cache_ttl` (clock 0s,
iobroker 30s, heatpump and heatpump_week 1 min, graph 1 min, grafana 2 min, calendar 5 min, weather 10 min, daylight 10 min), so the Kindle's
poll doesn't hit every upstream API each minute.

If a render fails, `/dash/<name>.png` still returns a valid PNG (200) showing
the error message and timestamp — the Kindle never sees a 500.

## Development

```
.venv/bin/pytest -v          # full suite
.venv/bin/uvicorn app.main:app --reload --port 8080
```

Tests mock all external HTTP via `respx` and freeze time with `freezegun` —
no real network calls.

### Secret check before each commit

A pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks) over the staged
changes and refuses the commit if it finds a secret. Enable it once per clone:

```
brew install gitleaks                 # or see the gitleaks README for other systems
git config core.hooksPath .githooks
```

Besides gitleaks' built-in rules (API tokens, private keys, random-looking strings),
[`.gitleaks.toml`](.gitleaks.toml) refuses `config/secrets.json` and every dashboard config
except `example.json` by name, because a password in them need not look like a secret.
Without gitleaks installed the hook refuses the commit instead of skipping the check.
For a false positive in a line of code, end that line with `# gitleaks:allow`. A file refused
by its name has no such switch; if it really must be committed, add an allowlist entry to its
rule in `.gitleaks.toml`. `git commit --no-verify` skips the hook altogether, so it is a guard
against accidents, not an enforcement.

## Layout

```
app/
├── main.py             FastAPI app + route registration
├── render.py           HTML → PDF → PNG → grayscale pipeline
├── error_image.py      fallback PNG for render failures
├── config_store.py     atomic JSON dashboard storage
├── secrets.py          $name resolution against secrets.json
├── deps.py             FastAPI dependencies
├── routes/
│   ├── editor.py       /editor + /api/dashboards/...
│   └── render.py       /dash/<name>.png + /preview/<name>
├── widgets/            one module per widget type
├── templates/          Jinja templates (dashboard, zoom, editor, widget partials;
│                       _widgets.css holds the widget styles shared by dashboard + zoom)
└── static/             gridstack.js + editor.js/.css + fonts + icons
config/
├── dashboards/         per-dashboard JSON
├── secrets.json        local-only, gitignored
└── secrets.json.example
deploy/
└── kindledashboard.service
docs/superpowers/
├── specs/              design spec
└── plans/              implementation plan
.claude/skills/
└── create-widget/      Claude skill for adding new widgets
```
