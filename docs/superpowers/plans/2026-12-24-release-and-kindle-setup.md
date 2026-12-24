# Releases on GitHub and Kindle setup guide

**Goal:** Install the adapter from a GitHub release, and set up a Kindle without a Go toolchain, guided by the module itself.

Approved by the user on 2026-12-24, including the MIT licence. Design and plan in one document.

## Decisions

- **Install route:** the release carries `iobroker.kindledashboard-X.Y.Z.tgz`, the unchanged output of `npm pack`.
  ioBroker refuses release links on `github.com` ("Invalid URL", js-controller 7.2.5 and 8.0.2) but passes
  `www.github.com` on to npm. Tried with the published v0.2.0: fresh install on js-controller 7.2.5, update from 0.1.1 on 8.0.2.
  The version must stay in the file name, because ioBroker reads the adapter name from `.<name>-<digits>`.
  Fallbacks: file upload in the admin, or `iobroker url <file>`.
- **Rejected:** installing the repository itself (needs the name `ioBroker.kindledashboard` and a branch with built code);
  npm (possible later, but not "from GitHub").
- **Release trigger:** a tag `vX.Y.Z`. It must match `package.json` and `io-package.json`, and `news` must have an entry.
- **Kindle ZIP:** `kindledashboard-kindle.zip` without a version in its name, so `releases/latest/download/` works.
  It holds one folder to copy into `extensions/`. No live config inside, so an update never overwrites one.
- **Guide in the module:** a dialog in the editor, German or English by the ioBroker system language, with the finished
  `kindledashboard.conf`. The instance settings point to it.
- **Not included:** removing the Python server (next step), npm, the ioBroker repository.

## Tasks

- [x] **Config file for the Kindle:** `GET /api/dashboards/<name>/kindle.conf`, dialog, settings hint, tests
- [x] **Release check:** `scripts/release.ts` (version sync for `npm version`, check and notes for a tag), test
- [x] **Workflow:** `.github/workflows/ci.yml`; licence files; `make package` for the ZIP
- [x] **README:** adapter first, Kindle setup from the ZIP, how to release
- [x] **Publish:** push, green CI, `main`, tag `v0.2.0`, install the released file through its own link
- [ ] **On the Pi (user):** install `v0.2.0` with js-controller 7.2.5
