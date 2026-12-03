# adbtune

A small Node CLI for poking at Android's hidden `settings` switches and for
switching off preinstalled apps — over plain ADB, without root, and without
removing anything.

Every change is recorded in a local snapshot first, so `rollback` can put the
device back the way it was.

## What it does

- Scans the attached device (`getprop`): Android release, SDK, manufacturer,
  brand, model and OEM ROM, then only runs rules that fit that device.
- Applies *settings* tweaks (`settings put global|secure|system …`) and
  *command* tweaks (`cmd uimode night yes`) for hidden features.
- Disables preinstalled apps with `pm disable-user --user 0 <pkg>` and restores
  them with `pm enable --user 0 <pkg>`. Nothing is uninstalled.
- Reads every value back after writing. If the ROM ignores the write or the
  shell lacks the permission, that rule is reported as failed, not applied.
- Opens a full-screen terminal UI (`adbtune ui`) with tabbed, keyboard-driven
toggles, or works as plain subcommands.
- Saves `before` values to `.adbtune/snapshots/` before touching the device, and
  can record full **checkpoints** you can return to later.
- Detects root (`adb root` or `su`) for privileged rules, and recognises custom
  ROMs such as LineageOS and AOSP so their own apps and rules apply.
- Wraps the rest of adb for everyday work: `shell`, `install`, `uninstall`,
  `push`, `pull`, `screenshot`, `logcat`, `keyevent`, `reboot`, `tcpip`, `usb`,
  `connect`, `disconnect`, plus a raw passthrough (`adbtune adb …`).
- Explains every rule (`list -v`, `info <rule>`, and `i` in the UI) and verifies
  on the phone itself whether it is on or off (`verify`).
- Speaks English and Russian for the interface, help text and rule descriptions:
  `--lang ru`, `ADBTUNE_LANG=ru`, `adbtune lang ru`, or `l` in the UI.

## Requirements

- Node.js 20 or newer.
- USB debugging enabled, and the RSA prompt accepted on the phone.
- One device attached, or pass `-s <serial>` / set `ANDROID_SERIAL`.
- adb itself is optional: it is discovered automatically, and `adbtune setup`
  can download official platform-tools if it is nowhere to be found.

## Install

```bash
npm install
node bin/adbtune.js setup
node bin/adbtune.js --help
```

Optionally `npm link` to get an `adbtune` command, or call it through
`node bin/adbtune.js` as below.

## Finding adb

`adbtune` resolves the binary in this order, and stops at the first hit:

1. `--adb <path>` (a file or a `platform-tools` directory).
2. The `ADB` environment variable, same rules.
3. The cached path in `.adbtune/adb-path.json`, but only if that file still
   exists and is executable.
4. `PATH`.
5. Known SDK and tool locations:
   - `$ANDROID_HOME/platform-tools/adb[.exe]`, `$ANDROID_SDK_ROOT/...`
   - `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`,
     `%USERPROFILE%\AppData\Local\Android\Sdk\...`,
     `C:\Android\SDK\platform-tools\adb.exe`, `C:\Android\Sdk\...`,
     `C:\platform-tools`, `C:\adb`, Chocolatey's bin
   - `~/Library/Android/sdk/...`, `/usr/local/share/android-sdk`,
     `/opt/homebrew/bin/adb`, `/usr/local/bin/adb`
   - `~/Android/Sdk/...`, `~/android-sdk/...`, `/opt/android-sdk`,
     `/usr/bin/adb`, `/snap/bin/adb`
   - `./platform-tools/adb` next to the project, and the bundled copy below
6. A private copy downloaded into `.adbtune/tools/platform-tools/`.

If nothing is found, commands fail with the number of locations searched and a
pointer to `adbtune setup`. The cached path is rewritten whenever discovery
succeeds, and ignored the moment the file it points at disappears.

### Downloading platform-tools

```bash
node bin/adbtune.js setup            # locate, or offer to download
node bin/adbtune.js setup --yes      # download without asking
node bin/adbtune.js setup --force    # re-download even if adb is already found
```

`setup` (alias `install-adb`) downloads Google's own stable archive for the
current OS — `https://dl.google.com/android/repository/platform-tools-latest-{windows,darwin,linux}.zip`
— over HTTPS, extracts it with a zip-slip check into a staging directory,
confirms `<staging>/platform-tools/adb` actually runs, and only then replaces
`.adbtune/tools/platform-tools`. The archive is deleted afterwards. Nothing is
written outside `.adbtune/`, and no elevation or system changes are attempted.

Passing `--auto-install` on any other command offers the same download only
when adb is missing. In a terminal it prompts; with `--yes` it proceeds; with
no terminal it refuses and tells you to use `--yes` or install adb yourself.

```bash
node bin/adbtune.js status --auto-install --yes
```

## Typical session

```bash
# 0. Make sure adb is available (discovery first, download only if needed).
node bin/adbtune.js setup

# 1. Which devices are visible?
node bin/adbtune.js devices

# 2. What is this device, and which rules fit it?
node bin/adbtune.js scan
node bin/adbtune.js list --all

# 3. What is the current state?
node bin/adbtune.js status

# 4. Preview, then apply the safe feature profile.
node bin/adbtune.js apply safe --dry-run
node bin/adbtune.js apply safe

# 4b. Read the result back from the phone, and ask what a rule does.
node bin/adbtune.js verify --strict
node bin/adbtune.js info animation-window

# 5. Disable preinstalled apps for the primary user.
node bin/adbtune.js apply debloat

# 6. Undo, one snapshot at a time.
node bin/adbtune.js snapshots
node bin/adbtune.js rollback            # newest snapshot
node bin/adbtune.js rollback <snapshot-id>
```

`apply` prompts before changing anything. In a script or CI use `--yes`; without
a TTY it refuses to run unless you pass `--yes` or `--dry-run`. After applying it
reads every successful rule back from the device and prints
`verified on device: n/m`, so a green `ok` is not just the write exit code.

## Device commands

These are thin, honest wrappers around real adb calls. The device is selected
with `-s <serial>` (or the only attached one), and every command prints what adb
actually answered.

| Command | What it runs |
| --- | --- |
| `shell <command…>` | `adb shell <command…>`, raw output, exit code kept |
| `install <apk>` | `adb install -r [-g] [-d] [-t] <apk>` |
| `uninstall <package>` | `adb uninstall [-k] [--user id] <package>` (asks first) |
| `push <local> <remote>` | `adb push`, up to 10 minutes |
| `pull <remote> [local]` | `adb pull`, local defaults to `.` |
| `screenshot [file]` | `adb exec-out screencap -p`, binary-safe PNG |
| `logcat [filters…]` | `adb logcat -d -t 200 [filters…]`, `-n` for another count |
| `keyevent <key>` | `adb shell input keyevent KEYCODE_HOME` or a numeric code |
| `reboot [mode]` | plain, `recovery`, `bootloader`, `sideload`; asks first |
| `tcpip [port]` / `usb` | restart adbd over TCP (default 5555) or USB |
| `connect <host:port>` / `disconnect [host]` | TCP device connections |
| `adb <args…>` | every other adb command, unchanged: `adbtune adb devices -l` |

`reboot` and `uninstall` ask for confirmation and accept `--yes`. The raw
`adb` passthrough forwards `-s` itself, so `adbtune adb -s X shell getprop`
means exactly what adb means.

## Verifying on the device

`status` compares the rules with the device, and `verify` is the explicit
read-back pass: it prints the value the phone reports for each rule next to the
wanted value, marks it `match` / `off` / `not installed` / `unreadable`, and
summarises the counts. `--strict` exits with code 1 when anything is off, which
makes it usable in a script after `apply`.

```bash
node bin/adbtune.js verify --strict
node bin/adbtune.js verify --only dark-mode,clock-seconds
node bin/adbtune.js info clock-seconds
```

`info <rule>` prints the localized name and rationale, the exact target
(`namespace/key`, package or shell command), the wanted value, the current value
read from the phone, the risk, the group and whether the rule fits this device.
The same panel opens with `i` on a selected row in the UI.

## fastfetch

`adbtune fastfetch` (alias `ff`) prints a fetch-style summary of the attached
phone next to the logo of its brand — Xiaomi, Samsung, HUAWEI, nothing and so
on — instead of the generic Android robot:

```text
██╗  ██╗██╗ █████╗  ██████╗ ███╗   ███╗██╗  u0_a232@zeus
╚██╗██╔╝██║██╔══██╗██╔═══██╗████╗ ████║██║  OS       Android 13 (SDK 33)
 ╚███╔╝ ██║███████║██║   ██║██╔████╔██║██║  Device   Xiaomi 2201117TY (zeus)
 ██╔██╗ ██║██╔══██║██║   ██║██║╚██╔╝██║██║  Brand    Redmi
██╔╝ ██╗██║██║  ██║╚██████╔╝██║ ╚═╝ ██║██║  ROM      MIUI V14.0.4.0
╚═╝  ╚═╝╚═╝╚═╝  ╚═╝ ╚═════╝ ╚═╝     ╚═╝╚═╝  Root     no
                                            Shell    u0_a232 (uid 10232)
                                            Battery  87% (31°C)
                                            Serial   2201117TY
```

The brand is matched from `ro.product.brand` and `ro.product.manufacturer`,
with aliases (`redmi`/`poco` → Xiaomi, `iqoo` → vivo) and an Android fallback
for phones without their own art. On a terminal too narrow for both columns
the logo stacks on top. The battery line comes from a single
`dumpsys battery` call.

The wordmarks in `data/logos/` were generated with the
[Asciified](https://asciified.thelicato.io/) ASCII art generator using its
figlet fonts; the Android fallback art is taken from the
[fastfetch](https://github.com/fastfetch-cli/fastfetch) project (MIT).

## Languages

The visual interface, command descriptions, rule names and rationales, and the
`verify` / `info` output exist in English and Russian. Option flags keep their
English wording, and the older subcommands print their technical summaries in
English on purpose; adb output and rule targets are identifiers, not prose.

```bash
node bin/adbtune.js --lang ru list
ADBTUNE_LANG=ru node bin/adbtune.js ui
node bin/adbtune.js lang ru      # save the choice in .adbtune/config.json
node bin/adbtune.js lang         # show the current language
```

Priority: `--lang`, then `ADBTUNE_LANG`, then the saved value. In the UI, `l`
switches language live (and saves it) without restarting.

## Visual interface

```bash
node bin/adbtune.js          # no arguments: opens the UI
node bin/adbtune.js ui       # same, explicit
node bin/adbtune.js ui --root
```

The UI is a real terminal surface, not a wrapper around the prompts: a fixed
header bar with the device, numbered tabs, a list with column captions, a
coloured status line and a key bar.

```
 adbtune  Redmi 2201117TY  |  Android 13 (SDK 33)  |  MIUI V14.0.4.0  |  root: no
 1 Features   2 Debloat   3 Root   4 Checkpoints   5 Device
 Features  14 rules
     FEATURE                   RISK   TARGET                         STATE
 > [+] animation-window         low    global/window_animation_scale   staged on
   [x] dark-mode                low    cmd uimode night               applied
   [ ] refresh-rate             medium surface_fps                 pending
 + 2 change(s) applied
 space toggle  a apply  c checkpoint  / filter  i info  v verify
 1-5 tabs  q quit  mouse click
```

Colour carries meaning: green means applied, yellow means pending or staged
off, cyan means a staged change or an active control, magenta marks root-only
rules and checkpoints, red is an error. The selected row is highlighted across
the full width, and the tab you are on is drawn as a filled block.

| Key | Action |
| --- | --- |
| up/down, k/j | move |
| space, enter | stage a toggle on/off |
| a | apply staged changes (asks y/n, writes a snapshot first) |
| tab, shift-tab, left/right | switch tab |
| 1-5 | jump straight to Features, Debloat, Root, Checkpoints or Device |
| i | explain the selected rule (target, value, current state, rationale) |
| v | verify every applicable rule against the device right now |
| l | switch the interface between English and Russian |
| c / n | save a checkpoint of the current state |
| enter (Checkpoints) | restore the selected point |
| p | request root through `su` and rescan |
| u | also show rules that do not fit this device |
| / | filter by id, name, package or key |
| r | rescan the device |
| q | quit |

Mouse works too when the terminal supports it:

- click a tab to switch;
- click a row to select it, click the same row again to toggle it (or, in the
  Checkpoints tab, to open the restore prompt);
- the wheel scrolls the list.

Mouse reporting uses SGR tracking (`CSI ? 1000` + `CSI ? 1006`) and falls back
to legacy X10 reports. It is only enabled when both stdin and stdout are real
terminals, and it is switched off on exit so the shell is left clean.

Every frame is drawn by positioning each line at an absolute row and erasing
the rest of it, and a tab switch clears the screen first. Nothing is left over
from the previous tab, even when the old tab had more rows.

Toggling off uses the newest recorded baseline for that rule (from a checkpoint
or an apply snapshot). Without a baseline the UI refuses instead of guessing a
default. If the terminal looks garbled, use Windows Terminal, and add
`--no-color` to drop the colours (layout and mouse keep working).

### Profiles

| Profile      | Max risk | Touches packages | Use it for                                  |
| ------------ | -------- | ---------------- | ------------------------------------------- |
| `safe`       | low      | no               | animation scales, dark mode, dev overlays   |
| `tune`       | medium   | no               | adds heads-up notification / sound tweaks   |
| `debloat`    | medium   | yes              | preinstalled apps only                      |
| `everything` | high     | yes              | also the high-risk rules (e.g. killing every background activity) |

Narrow a run with `--type settings|packages`, `--group <group>`, `--only a,b`,
`--skip c`, or override the ceiling with `--risk low,medium`.

## How rules work

Rules live in two files, kept apart on purpose:

- `data/features.json` — hidden settings and `cmd` flags.
- `data/bloatware.json` — app packages, filtered by OEM brand.

A setting rule:

```json
{
  "id": "animation-window",
  "type": "setting",
  "name": "Window animations off",
  "namespace": "global",
  "key": "window_animation_scale",
  "value": "0.0",
  "risk": "low",
  "minSdk": 17,
  "group": "performance",
  "why": "Removes the open/close animation without touching transitions."
}
```

A package rule adds `type: "package"` and `package`, and may use `brands`
(matched against `ro.product.brand` and `ro.product.manufacturer`), `roms`
(matched against the detected ROM name) and `minSdk`/`maxSdk`. Unknown ids and
malformed rules fail at load time rather than mid-run.

`why` is shown by `list --verbose`; it explains the side effect rather than
restating the key name.

## Snapshots, checkpoints and rollback

Each `apply` writes one JSON snapshot to `.adbtune/snapshots/` containing the
device identity and the `before` value for every rule in the plan. `rollback`
restores those `before` values. `adbtune checkpoint` (or `c` in the UI) stores
the **current** value of every applicable rule, so you can return to that moment
later even if several applies happened in between:

```bash
node bin/adbtune.js checkpoint --label before-tinkering
node bin/adbtune.js snapshots
node bin/adbtune.js rollback <checkpoint-id>
```

Checkpoint snapshots are tagged `checkpoint` in `snapshots` output, apply
snapshots `apply`; both restore through the same command. Restoring a checkpoint
writes settings back, re-enables or disables packages to the recorded state and
replays command rules:

- settings go back with `settings put`, or `settings delete` when the key was
  unset before;
- packages go back with `pm enable --user 0`;
- commands replay their revert form, e.g. `cmd uimode night auto` if that is
  what the device was on.

`rollback latest` always targets the newest snapshot, and is idempotent: entries
already at their recorded `before` value are skipped. To walk further back, pass
an older id from `adbtune snapshots`. A snapshot from another device is refused
unless you add `--force`.

`.adbtune/` is gitignored.

## Root and custom ROMs

Root is detected, never assumed: `adb shell` may already be uid 0 (`adb root` on
userdebug builds), or an `su` binary may be present (Magisk, KernelSU). The UI
asks that binary only when you press `p`, so a Magisk prompt never appears by
surprise. On the command line, add `--root` to probe and unlock root-only rules.

```bash
node bin/adbtune.js status --root
node bin/adbtune.js apply tune --root --dry-run
```

- Rules marked `"rootOnly": true` are listed in the Root tab and run through
  `su -c "..."`. They are the writes that `com.android.shell` is denied, e.g.
  `secure/sysui_nav_bar` or `secure/back_gesture_inset_scale_left`.
- Ordinary rules are retried through root once if the ROM rejects the shell
  write, and the summary says so.
- Without root those rules show as `needs root` — the tool never pretends they
  worked, and never tries an exploit.

Custom ROMs are recognised from their own properties (`ro.lineage.version`,
`ro.cm.version`, `ro.havoc.version`, `ro.modversion`) plus the test-keys
fingerprint. OEM-only rules are then reported as not applicable, and ROM rules
match through the `roms` field:

```json
{ "id": "lineage-jelly", "type": "package", "package": "org.lineageos.jelly",
  "roms": ["lineageos"], "risk": "medium" }
```

## When a rule fails

Failures are printed with the device's own message. The usual causes:

- `java.lang.SecurityException: … WRITE_SECURE_SETTINGS` — that key is only
  writable by system apps. Without root there is no way around it; the tool
  does not attempt privilege escalation.
- `Failure [not installed for 0]` — the package is gone or was never there.
- A write that "succeeds" but reads back the old value — some OEM builds ignore
  settings they do not own. This is reported as a failure, because the value is
  not on the device.
- A package that is protected on that ROM (`Cannot disable protected package`).

`adb shell` often returns exit code 0 even when the remote command failed, so
this tool inspects the output for these errors instead of trusting the exit
status.

## Notes and limits

- Everything is scoped to `--user 0` and standard ADB-shell permissions. No
  `su`, no uninstall, no partition changes.
- Disabling a package can break features that depend on it (for example
  disabling a store breaks updates of other apps from that vendor). That is
  what the risk levels and the snapshot are for.
- Package names are OEM- and region-specific. `status` shows `not-installed`
  for rules that do not exist on your device; add your own entries to
  `data/bloatware.json` if something is missing.
- Settings keys here come from AOSP (`Settings.Global`, `Settings.Secure`,
  `Settings.System`). OEM-specific keys are intentionally not guessed.
- The downloaded platform-tools archive is Google's `latest` bundle, not a
  pinned version, so the adb version can move over time. `setup` prints the
  version it got. Integrity is HTTPS plus a smoke test of the extracted binary;
  no checksum is pinned.
- `.adbtune/` can be deleted at any time. That removes the cached path, the
  downloaded tools, snapshots and checkpoints.
- Theme overlays (`cmd overlay`) and prop rewrites are out of scope: both can
  boot-loop a device, and neither has a trustworthy automatic undo here.

## Development

```bash
npm start -- --help
node bin/adbtune.js list --serial <serial>
```

No build step. `src/adb.js` is the only place that spawns processes; the rest is
plain data handling.
