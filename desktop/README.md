# XRPL TOOLS Installer for Windows

A small Windows app that installs XRPL TOOLS on your own Ubuntu server over SSH: the same steps as the guided
installer for Mac and Ubuntu (`guided-install.sh`). It checks the server and the domain, copies the release's
`install.sh` (SHA-256 checked), runs it on the server under `systemd-run` (a lost connection doesn't stop it),
follows the progress and opens the setup page with the code filled in.

- `src/ssh.js`: SSH (password or key, in memory only; the server's fingerprint is confirmed once and remembered).
- `src/installer.js`: the install steps, without Electron (tested on their own).
- `src/main.js`, `src/preload.js`, `src/renderer/`: the window. The page has no Node access and no network access.
- `scripts/pin.js`: pins a build to one release (`src/release.json`). Without it the installer refuses to install.

```bash
npm ci
npm test                      # install logic against a fake server
node test/ui.mjs              # the screens in Chrome with a fake bridge
XT_DEV=1 npm start            # run it (development: XT_INSTALL_SH and XT_INSTALL_ARGS are honoured)
```

The full flow against a real Ubuntu VM: `test/vm/windows-flow-test.sh` in the repository root. Windows builds are made by
`.github/workflows/desktop.yml` on a Windows runner (NSIS, x64 and arm64).
