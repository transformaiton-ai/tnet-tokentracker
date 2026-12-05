# TNet TokenTracker

**Always see how much Claude you have left, and hear when Claude Code is done.**

A free desktop widget for Claude Code users, from [Transformaiton.net](https://www.transformaiton.net/tools/tnet-tokentracker).

![TNet TokenTracker on the desktop: 8% of the session left, and ALO, the Transformaiton robot, doing the potty dance](docs/screenshot.png)

<p>
  <img src="docs/countdown.png" width="300" alt="Out of Claude: a big countdown to the reset">
  &nbsp;
  <img src="docs/mini.png" width="420" alt="The mini view">
</p>

## Install

Paste this into Claude Code, Codex, Cursor, Gemini CLI or another AI coding assistant:

```
Setup github.com/transformaiton-ai/tnet-tokentracker
```

Your assistant follows [AGENTS.md](AGENTS.md): it downloads the app, puts a shortcut on your Desktop and opens it. It takes 1 to 3 minutes.

Or install it yourself:

- **Windows** (PowerShell):

  ```
  irm https://raw.githubusercontent.com/transformaiton-ai/tnet-tokentracker/main/install.ps1 | iex
  ```

- **macOS / Linux** (Terminal):

  ```
  curl -fsSL https://raw.githubusercontent.com/transformaiton-ai/tnet-tokentracker/main/install.sh | bash
  ```

## What it does

- **Usage left:** the percentage left of your 5-hour session limit and your weekly limit, with reset times. It is checked every 5 minutes, which you can change.
- **ALO, our robot:** he lives in the widget and feels your usage. Plenty left, he floats and smiles. Past 75% he gets nervous. Past 90% he does the potty dance: he really has to go and can't hold it much longer. When you're out, he falls asleep until the reset.
- **Out of Claude? A big countdown:** when your 5-hour or weekly limit is used up, the time until it resets shows in large numbers, ticking every second. The last ten seconds count down 10, 9, 8 … 0 like a rocket launch. You can turn this off in the settings.
- **A party when you're back:** the moment the limit resets, a loud fanfare with cheering, fireworks on screen, ALO jumping for joy and a notification, so you know you can get back to work even if you walked away. You can turn this off too.
- **Pace:** when you're using Claude fast, it tells you when you'd hit the limit, for example "At this pace you'll hit the session limit around 3:35 PM".
- **Every Claude Code session:** the desktop app, VS Code, JetBrains and the terminal. Each one shows its live status:
  - **working**, with what it's doing ("Editing app.js", "Running command")
  - **needs you**
  - **done**, with how long it took
- **Alerts:** a sound and a notification when:
  - a session finishes after a long run
  - Claude asks a question or waits for your approval
  - your usage passes 80%, 95% or 100%

  Click an alert to jump to that session.
- **Stays out of the way:**
  - always on top, or a mini view
  - double-click the widget to switch between the full and the mini view
  - make either one bigger (up to 2x for the mini view, 150% for the full view): in the settings, with Ctrl + mouse wheel, or Ctrl + plus/minus
  - a tray icon that shows the % left
  - `Ctrl+Alt+U` shows or hides it
  - it starts with your computer

## Privacy

- It runs on your computer and uses your own Claude Code login. The login never leaves your computer except to check usage at `api.anthropic.com`, the same check Claude Code's `/usage` makes.
- It only reads Claude Code's own status files (in `~/.claude`) to show your sessions. It changes no Claude settings and installs no hooks.
- No analytics, no tracking, no accounts. The only links to us are the Help and "by Transformaiton" links at the bottom of the widget, and they only open our website when you click them.
- Open source (MIT). You can read every line.

## Requirements

- Claude Code, signed in with a Claude plan: Pro, Max, Team or Enterprise
- Windows 10 or 11. macOS 12+ and Linux should work, but haven't been tested yet.

## Uninstall

- Windows:

  ```
  powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\.transformaiton\apps\tnet-tokentracker\install.ps1" -Uninstall
  ```

- macOS / Linux:

  ```
  bash ~/.transformaiton/apps/tnet-tokentracker/install.sh --uninstall
  ```

Or ask your AI assistant to "uninstall TNet TokenTracker".

## Good to know

- The usage numbers come from the same endpoint Claude Code uses for `/usage`. Anthropic doesn't publish it and may change it. If that happens, the usage bars show "unavailable" until we update the app.
- Session status comes from the files Claude Code writes in `~/.claude/sessions` and its transcripts. Nothing is sent to Claude Code, and nothing in it changes.

## For developers

- `app/`: the Electron app. It has no npm dependencies.
  - `main.js`: window, tray and alerts
  - `lib/usage.js`: the usage check
  - `lib/reset.js`: knows when you're out and fires once when the limit resets
  - `lib/sessions.js`: session status
  - `renderer/`: the widget's UI. `alo.js` and `alo.png` are ALO, the same robot as in TNet Timer; `fireworks.js` is the party.
- `app/tnet.js`: shared by every TNet tool. It handles the app's name and identity, the Start Menu entry, start at login, and links to our website.
- `install.ps1` / `install.sh`: the shared TNet installer. It reads `tnet.json`.
- To run from source on Windows:

  ```
  %USERPROFILE%\.transformaiton\runtime\electron-v45.6.0-win32-x64\electron.exe app
  ```

## About

TNet TokenTracker is one of the free AI tools from [Transformaiton](https://www.transformaiton.net). See them all at [transformaiton.net/tools](https://www.transformaiton.net/tools).

Transformaiton also makes [AdvertiseRobot.com](https://advertiserobot.com): an AI marketing team that never sleeps.
