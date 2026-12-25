# Kindle setup script: implementation plan

> **For agentic workers:** use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `sh setup.sh` finds the Kindle and ioBroker, offers the dashboards and writes `kindledashboard.conf`.

**Architecture:** One POSIX shell script in the Kindle ZIP. It reads the dashboard names from a new open text route of the adapter,
which is also how the network search recognises the adapter. Tested end to end from Node against the real server.

**Tech stack:** `sh`, `curl` (7.66 or newer, for `-Z`), `awk`; TypeScript and `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-25-kindle-setup-script-design.md`

## Global constraints

- Must run in dash (Linux) and bash 3.2 as `sh` (macOS). No new dependencies.
- Script texts in English. The guide in the editor: English and German.
- Settings the menu does not show, and comments, survive saving.

## Review focus

- Config edited on Windows (CRLF, spaces around `=`, no newline at the end): read correctly, no duplicate keys after saving.
- The address of the ioBroker admin pasted instead of the adapter's: recognised as "something else answers there".
- Input ends or Ctrl-C in the middle: the old config is untouched.
- Drive or folder names with spaces.
- Dashboard names with umlauts.

## Task 1: Route `GET /dashboards`

**Files:** `src/server.ts` (next to `/health`), `test/server.test.ts`, `README.md` (endpoint table, "Access")

**Produces:** `text/plain; charset=utf-8`, body `kindledashboard\n` followed by `<name>\n` for each of `store.list()`. Open to the network.

- [x] Test: without dashboards the body is `kindledashboard\n`; with `d` and `küche` it is `kindledashboard\nd\nküche\n`; status 200 without headers
- [x] See it fail with 404, implement, see it pass

## Task 2: `kindle_client/setup.sh`

**Files:** `kindle_client/setup.sh`, `test/setup.test.ts`

**Interface:** `sh setup.sh [folder of the Kindle]`. The program is the folder `kindledashboard` next to the script.
Only for tests: `KD_ROOT` (put before `/Volumes`, `/media` and so on), `KD_SUBNETS` (such as `127.0.0`), `KD_PORT` (default 8080).

Each test runs the script with typed lines on stdin against a temporary folder and the real server on 127.0.0.1:

- [x] First run: drive found by itself (name with a space), adapter found, dashboard `küche` picked by number, default device name, program
      copied; the config holds the four settings and the program files equal the source
- [x] Existing CRLF config with comment, `light_level`, spaces around `=`: changing only the dashboard keeps every other line, one `dashboard=`
- [x] `q`, and input that ends early: config unchanged
- [x] Unreachable address: refused with `n`, taken with `y`; another web server is named as such; an old adapter (only `/health`) asks for a typed name
- [x] Copying leaves other extensions and the log alone
- [x] Run under `dash` and under macOS `sh`, and once with `ulimit -Sn 256`, the default of the macOS terminal

## Task 3: Package and guides

**Files:** `kindle_client/Makefile` (`package`), `README.md`, `kindle_client/README.md`, `assets/templates/_kindle_setup.html`

- [x] ZIP holds `setup.sh` next to `kindledashboard/`; check with `unzip -l`, and run the unpacked script once
- [x] Guides: script first, the manual way (Windows) after it; German and English
- [x] `npm run check`, `npm test`, `make test`
