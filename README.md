# DeskReps

A small local app for Linux that reminds you to do short workouts while you work from home, and logs what you did.

## Install

Needs Node.js 24.

```sh
npm ci
```

To add or update a dependency, run `npm install <pkg>`; `.npmrc` makes npm refuse any version published less than 3 days ago.

## Run in dev

```sh
npm run dev
```

Starts the daemon on `http://127.0.0.1:4777` and the Vite dev server, which proxies `/api` to the daemon. Open the URL Vite prints.

## Build and start

```sh
npm run build
npm start
```

The daemon serves the built UI and the API on `http://127.0.0.1:4777`. Stop it with Ctrl+C.

## Start at login (systemd user service)

The unit `assets/systemd/deskreps.service` runs the built daemon when you log in to your desktop and stops it when you log out.

### Install

From the repo root, build the app, then fill in the unit and install it. The `sed` command replaces `@NODE@` with the absolute path of your `node` and `@APP_DIR@` with this folder. Both paths may contain only letters, digits, `/`, `.`, `_` and `-`: any other character, such as a space, `%`, `$`, `\`, a quote, `&` or `|`, breaks the `sed` command or the filled-in unit. Run it again if you move the folder or switch Node versions (with nvm, the path to `node` changes).

```sh
npm ci
npm run build
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$(command -v node)|" -e "s|@APP_DIR@|$PWD|" \
  assets/systemd/deskreps.service > ~/.config/systemd/user/deskreps.service
systemctl --user daemon-reload
systemctl --user enable --now deskreps
```

Stop a daemon you started with `npm start` first: only one runs at a time. After pulling a new version, run `npm run build` and `systemctl --user restart deskreps`.

On Ubuntu 24.04 with `kernel.apparmor_restrict_unprivileged_userns=1` (the default), systemd cannot set up the file system sandbox of a user unit, so `ProtectSystem`, `ProtectHome` and `ReadWritePaths` have no effect; `UMask` and `NoNewPrivileges` still apply. To check your machine, compare the mount namespace of a sandboxed process with your shell's:

```sh
systemd-run --user --wait --pipe --quiet -p ProtectHome=read-only readlink /proc/self/ns/mnt
readlink /proc/self/ns/mnt
```

The same `mnt:[…]` number twice means the sandbox is not applied; different numbers mean it is.

### Status and logs

```sh
systemctl --user status deskreps
```

The daemon logs to `~/.local/state/deskreps/deskreps.log` (older lines in `deskreps.log.1` and `deskreps.log.2`). If it does not start, for example because the port is in use or the data file is invalid, the one-line reason is in the journal:

```sh
journalctl --user -u deskreps
```

After a failure systemd restarts the daemon, and gives up after five starts within 10 seconds. Fix the cause, then run `systemctl --user restart deskreps`.

### Uninstall

```sh
systemctl --user disable --now deskreps
rm ~/.config/systemd/user/deskreps.service
systemctl --user daemon-reload
```

This keeps your data and logs. To remove them too, delete these folders by hand:

- data and backup: `~/.local/share/deskreps`
- logs: `~/.local/state/deskreps`

## Settings

There is no settings file. The settings (reminder interval, snooze, nags, skip reasons, sound, meeting check, port) are constants in `src/config.ts`. To change one, edit it there, run `npm run build`, and restart the daemon (`systemctl --user restart deskreps`, or stop and run `npm start` again).

## Restore a backup

The data lives in `~/.local/share/deskreps/data.json`. Next to it the daemon keeps one backup, `data.json.bak`: before the first write of each day it copies `data.json` there.

1. Stop the daemon: `systemctl --user stop deskreps`, or Ctrl+C on `npm start`. A file copied while the daemon runs is overwritten by its next write.
2. Copy the backup over `data.json`. Copy it, never move it, so the backup stays:

   ```sh
   cd ~/.local/share/deskreps
   cp data.json.bak data.json
   ```

3. Start the daemon again: `systemctl --user start deskreps`, or `npm start`.

The daemon checks the restored file at startup like any data file. Reminders that were still open in it count as missed.

## Files from earlier versions

Earlier versions kept a settings file and more backups. The daemon ignores these files, and you can delete them:

- `~/.config/deskreps/config.json` (and the `~/.config/deskreps` folder)
- `data.json.bak.1` to `data.json.bak.7`, `data.json.before-migration-<time>` and `data.json.invalid-<time>` in `~/.local/share/deskreps`
- `deskreps.lock` in `$XDG_RUNTIME_DIR` or `~/.local/state/deskreps`

## Checks

```sh
npm run typecheck
npm run lint
npm test
```
