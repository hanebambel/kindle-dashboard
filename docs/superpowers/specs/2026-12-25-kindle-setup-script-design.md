# Setup script for the Kindle

Size: a small change. Status: approved by the user on 2026-12-25.

## Why

Editing `kindledashboard.conf` by hand is fiddly. A menu on the computer should find ioBroker, offer the dashboards
and write the file.

## Goals

- Set up a new Kindle, or change the dashboard of an existing one, without opening a text file.
- Install or update the Kindle program in the same go.
- Never lose settings the menu does not show (`poll_interval`, `light_level`, `keep_awake`, comments).

**Not included:** jailbreak and KUAL, Windows (the download in the editor remains for that), settings over Wi-Fi,
the auto-start job.

## Approaches

Where it runs:

1. **On the computer, Kindle by USB (chosen by the user).** Real keyboard, can also copy the program. Needs the cable for each change.
2. On the Kindle over SSH. No cable, but SSH must be set up on the Kindle first.
3. As entries in KUAL. No computer, but not a CLI, and reloading the menu is untested.

What it is written in (our call):

1. **A shell script, `setup.sh`.** Uses only what macOS and Linux bring along (`sh`, `curl`). No Windows.
2. A Go program. Also runs on Windows, but needs one build per system, and macOS blocks unsigned downloads.
3. A Node.js script. Needs Node.js on the computer.

## Design

### Script

`kindle_client/setup.sh`, in the release ZIP next to the folder `kindledashboard`. Start: `sh setup.sh`. Texts in English,
like the editor and the KUAL menu; the guide in the editor explains it in German too.

```
Kindle:  /Volumes/Kindle

  1) ioBroker     http://192.168.1.10:8080
  2) Dashboard    morning
  3) Device name  kitchen
  4) Program      install / update
  s) Save and quit
  q) Quit without saving
```

- **Kindle:** looks for a drive with `extensions/` and `documents/` below `/Volumes`, `/media`, `/run/media`. None: says so and
  offers to look again or enter a path. Several: asks which.
- **First run** (no config yet): goes through 1 to 4 by itself, then shows the menu.
- **ioBroker:** asks all addresses of the computer's /24 networks on port 8080 at once (about two seconds). One hit: suggested.
  Several: a list. None: enter a host name or address, optionally with a port. The address is checked before it is accepted;
  an unreachable one is accepted only after a confirmation. For `.local` names the IP address is stored, because the Kindle
  cannot resolve them.
- **Dashboard:** a numbered list from the adapter. An adapter that is too old for the list: says to update it, and takes a typed name.
- **Device name:** default `kindle`; must differ between several Kindles.
- **Program:** copies the folder `kindledashboard` into `extensions/`, touching nothing else there. The log stays.
- **Saving:** replaces only the changed lines, writes a new file next to the old one and renames it. Then says to eject the
  Kindle and start the dashboard in KUAL.

### Adapter

`GET /dashboards`, open like `/dash`: plain text, first line `kindledashboard`, then one dashboard name per line. The first line is how
the search recognises the adapter; text spares the script a JSON parser. Names become visible in the LAN without a login;
the pictures already are.

### Tests

- `test/server.test.ts`: the new route, open, with and without dashboards.
- A shell test that runs the script against a folder as the Kindle and a local server: first run, changing only the dashboard keeps
  all other lines, unreachable server, old adapter. Runs in CI on Linux and locally on macOS.

### Documentation

README, `kindle_client/README.md` and the guide in the editor (both languages): the script first, the manual way for Windows after it.

## Left to the builder

Wording of the messages, structure of the script, names of helper functions. Checking the real Kindle over USB is up to the user.
