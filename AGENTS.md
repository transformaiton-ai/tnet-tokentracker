# TNet TokenTracker: setup instructions for AI assistants

You are an AI coding assistant (Claude Code, Codex, Cursor, Gemini CLI or similar). When the user says **"setup"** or **"install"**, or gives you this repository's address (`github.com/transformaiton-ai/tnet-tokentracker`), install TNet TokenTracker on their computer with the steps below.

Do every step yourself. Never ask the user to type a command. Don't ask questions unless a step fails.

## What you are installing

TNet TokenTracker is a free, open-source (MIT) desktop widget from [Transformaiton.net](https://www.transformaiton.net/tools/tnet-tokentracker). It shows:
- every Claude Code session on the computer, each with a **Resume automatically** checkbox: if a usage limit stops that job, the widget continues it by itself the moment the limit resets (with Claude Code's own `claude --bg --resume <session> "Resume your work…"`), even overnight or days later for a weekly limit
- how much of the user's Claude plan is left: the 5-hour session limit and the weekly limit
- whether each session is working, needs them, or is done

It plays a sound and shows a notification when a session finishes or needs their input. When a limit is used up, it shows a big countdown to the reset and plays a loud party sound the moment they can work again. ALO, the Transformaiton robot, lives in the widget and reacts to how much is left.

It runs on the user's own computer with their own Claude Code login. It also checks GitHub for updates. Its usage check goes to `api.anthropic.com`, the same check Claude Code's `/usage` makes. To resume a session it runs the user's own `claude` command; it needs Claude Code for the terminal (the `claude` command) for that. No analytics, no tracking, no accounts.

## Steps

1. **Get the files.** If your current folder is already this repository (it has `tnet.json`), use it. Otherwise clone it into a temporary folder:

   ```
   git clone --depth 1 https://github.com/transformaiton-ai/tnet-tokentracker
   ```

2. **Run the installer** from the repository folder, in the foreground, with a timeout of at least 10 minutes. The first TNet tool on a computer downloads a 110 MB runtime.
   - Windows: `powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1`
   - macOS or Linux: `bash install.sh`

   The installer:
   - downloads the runtime the first time: Electron, from Electron's official GitHub releases, checksum-verified, shared by every TNet tool
   - copies the app to `~/.transformaiton/apps/tnet-tokentracker`
   - puts a shortcut on the Desktop and opens the app

   It needs no admin rights, and it is safe to run again.

3. **Check the output.** It ends with "TNet TokenTracker 1.2.0 is installed." and "TNet TokenTracker is running." If it says the app did not start, ask the user to double-click **TNet TokenTracker** on their Desktop.

4. **Tell the user** what the installer printed under "Tell the user:". Keep it short and in your own words.

5. **Clean up.** Delete the temporary clone if you made one. The installed app doesn't need it.

## If something goes wrong

- **"running scripts is disabled"**: install.ps1 was run without `-ExecutionPolicy Bypass`. Use the exact command above.
- **A download fails**: check the internet connection and run step 2 again.
- **The widget says "No Claude Code login found"**: the user needs to sign in to Claude Code once with a Claude account (Pro, Max, Team or Enterprise). API-key accounts have no plan limits to show.
- **No notifications on Windows**: Settings > System > Notifications, then turn on TNet TokenTracker.

## Update

Run setup again (steps 1 to 3). Settings are kept.

## Uninstall

- Windows: run `install.ps1 -Uninstall`, either from this repository or from the installed copy:

  ```
  powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\.transformaiton\apps\tnet-tokentracker\install.ps1" -Uninstall
  ```

- macOS or Linux:

  ```
  bash ~/.transformaiton/apps/tnet-tokentracker/install.sh --uninstall
  ```

## About

Made by [Transformaiton](https://www.transformaiton.net). More free tools: https://www.transformaiton.net/tools

## Desktop updates

For an installed copy with UPDATE beside Help, use that button for normal updates. Older versions or a changed Electron runtime require the standard installer. Release a stable update by increasing both tnet.json and app/package.json to the same numeric major.minor.patch version in one commit on main. Keep app/updater.cjs and the preload button in future versions. Run node --test tests/updater.test.cjs before publishing.
