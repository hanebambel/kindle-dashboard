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

[Widgets](#widgets): clock, weather, daylight, calendar (iCloud), single ioBroker values, charts of logged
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

Works with a Paperwhite 1 or 2. The button **Set up a Kindle** in the dashboard editor shows these steps too.

1. [Jailbreak](https://kindlemodding.org/jailbreaking/) the Kindle and install the launcher
   [KUAL](https://www.mobileread.com/forums/showthread.php?t=203326).
2. Download [kindledashboard-kindle.zip](https://github.com/hanebambel/kindle-dashboard/releases/latest/download/kindledashboard-kindle.zip)
   and unpack it. If a dashboard already runs on the Kindle, stop it. Connect the Kindle by USB.
3. On macOS or Linux, open a terminal in the unpacked folder and run `sh setup.sh`. It finds ioBroker in your network, offers
   your dashboards and copies the program. Run it again whenever you want to change something.
   On Windows, or without the script, [copy the files by hand](kindle_client/README.md#install-by-hand).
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

## Widgets

- **clock**: current time and date
- **weather**: current conditions and forecast from [Open-Meteo](https://open-meteo.com/) (no API key), plus today's
  sunrise, sunset and day length. Set it up with a town name, or with latitude and longitude and, if you like, a name in
  `place`; use that for a place the town search does not find. In a tile narrower than the dashboard (at least
  6 columns) the sun times take a line of their own, so give it one more row, and another one for a long place name.
- **daylight**: day length of today and the next six days as bars, with sunrise and sunset, for a place set up like the
  weather tile's. The bars are scaled to the week's range (at least 10 minutes) and do not start at zero; each carries
  its value. Reads best at half the dashboard width or more.
- **iobroker**: the value of one data point
- **graph**: line chart of one logged data point over the last hours (default 24), with the current value
- **calendar**: upcoming events from an iCloud calendar; needs an app-specific password in the instance settings
- **grafana**: a Grafana panel as a picture, see [Grafana widget setup](#grafana-widget-setup)
- **heatpump**: current values of a heat pump (heat output, power, COP, buffer, hot water, outside temperature) plus
  today's and yesterday's consumption and cost. Consumption is the time integral of the electrical power. Every data
  point is a setting of the widget and must be logged.
- **heatpump_week**: the heat pump's consumption per day as seven bars (six complete days and today so far, drawn as an
  outline), with the daily average and its cost. Reads best at half the dashboard width or more.

Fetched data is reused for a while, so a refresh of the Kindle does not ask every service again: iobroker 30 s, graph and
heat pump 1 min, grafana 2 min, calendar 5 min, weather and daylight 10 min.

## Choose measurements

Charts and heat pump tiles offer a list of all numbers the chosen history instance logs, by measurement name (the alias
if there is one), data point name and unit. "Other name…" takes any other name, such as an old measurement
no data point is logged under any more. A data point whose logging was just switched on appears within a minute.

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
   create one with the *Viewer* role, add a token, and enter it as
   **Grafana token** in the settings of the adapter instance. Widgets refer to it as `$grafana_token`.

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
`http://raspberry:3000/d/80f95ab5-ae26-4e2d-afe4-934faaac4dde/heizung` →
`http://raspberry:3000`, `80f95ab5-…`, `heizung`. Panel IDs start at 1. You can see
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
| widget shows `grafana: no answer` | render took longer than 60s; check the Pi's load and RAM |
| image says "Panel not found" | wrong `panel_id` |

## Access

`/dash`, `/tap`, `/dashboards` and `/health` are open, because the Kindle and its setup script cannot log in: anyone in
your network can see the pictures and the names of the dashboards. Editor and API
answer only through the admin, which lets administrators pass. If the admin has no login, so has the
editor. To use the editor directly at `http://<host>:<port>/editor`, set an editor password in the settings.

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET    | `/health` | liveness probe |
| GET    | `/dashboards` | names of the dashboards as text, one per line after the line `kindledashboard` |
| GET    | `/dash/<name>.png?device=<id>` | the picture (each device has its own enlarged tile) |
| POST   | `/tap/<name>` `{device, x, y}` | handle a touch, return the new picture |
| GET    | `/preview/<name>` | dashboard as HTML 🔒 |
| GET    | `/editor` | dashboard editor 🔒 |
| GET    | `/api/datapoints?q=<search>&logged=1` | search data points 🔒 |
| POST   | `/api/dashboards` `{name}` | create an empty dashboard (409 if it exists) 🔒 |
| GET    | `/api/dashboards/<name>` | dashboard as JSON 🔒 |
| PATCH  | `/api/dashboards/<name>` `{dither, lang}` | change shading and language 🔒 |
| DELETE | `/api/dashboards/<name>` | delete a dashboard 🔒 |
| GET    | `/api/dashboards/<name>/kindle.conf` | configuration file for the Kindle 🔒 |
| PUT    | `/api/dashboards/<name>/layout` `{widgets}` | replace the widget list 🔒 |
| PATCH  | `/api/dashboards/<name>/theme` | change theme settings (`null` removes one) 🔒 |
| GET    | `/api/dashboards/<name>/widgets/<id>/config-form` | settings form of a widget (HTML) 🔒 |
| PATCH  | `/api/dashboards/<name>/widgets/<id>` `{config}` | change the settings of a widget 🔒 |

🔒 = only through the admin or with the editor password, see [Access](#access).

If rendering fails, `/dash/<name>.png` still returns a picture, with the error message in it.

## Develop

```
npm run check             # types
npm test                  # unit tests, no network
npm run test:integration  # starts the built adapter under a real js-controller (downloads it)
```

`src/` holds the code, `assets/` templates, fonts and the editor, `admin/` the settings page.
A widget is one object in `src/widgets/`, registered in `src/widgets/index.ts`, with a template in `assets/templates/widgets/`.
If you use Claude Code, say "add a stocks widget" and the skill
[`create-widget`](.claude/skills/create-widget/SKILL.md) does it.

### Secret check before each commit

A pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks) over the staged
changes and refuses the commit if it finds a secret. Enable it once per clone:

```
brew install gitleaks                 # or see the gitleaks README for other systems
git config core.hooksPath .githooks
```

Besides gitleaks' built-in rules (API tokens, private keys, random-looking strings),
[`.gitleaks.toml`](.gitleaks.toml) refuses `config/secrets.json` and `config/dashboards/*.json` by name. The former
Python server kept its passwords there, and old clones may still have these files.
Without gitleaks installed the hook refuses the commit instead of skipping the check.
For a false positive in a line of code, end that line with `# gitleaks:allow`. A file refused
by its name has no such switch; if it really must be committed, add an allowlist entry to its
rule in `.gitleaks.toml`. `git commit --no-verify` skips the hook altogether, so it is a guard
against accidents, not an enforcement.

## Release

1. Add an entry for the new version to `news` in `io-package.json` (English and German) and commit it.
2. `npm version 0.3.0` sets the version everywhere, commits and tags it. It stops if the news entry is missing.
3. `git push --follow-tags`

GitHub Actions ([`ci.yml`](.github/workflows/ci.yml)) then runs all tests and publishes the release with the adapter package, the
Kindle ZIP and the install address. Without a tag it only runs the tests and keeps both files as artifacts of the run.

## Former Python server

Up to [v0.2.0](https://github.com/hanebambel/kindle-dashboard/tree/v0.2.0) this repository also held the predecessor of the
adapter, a Python server. Its dashboards work unchanged: copy `config/dashboards/*.json` to
`/opt/iobroker/iobroker-data/kindledashboard.0/dashboards/` and give them to the user `iobroker`. Passwords go into the instance
settings; only `$grafana_token` and `$icloud_app_password` are known.

## License

[MIT](LICENSE). The bundled fonts, icons and gridstack.js have
[their own licences](assets/static/THIRD-PARTY-LICENSES.txt).
