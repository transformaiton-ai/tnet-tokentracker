'use strict';
/*
 * tnet.js: shared by every TNet tool (free tools from Transformaiton.net).
 * The same file goes into every tool unchanged.
 *
 * In the main process it:
 *  - names the app and gives it its own Windows identity (AppUserModelID), so its
 *    notifications, Start Menu entry and taskbar button belong to it, not to "Electron"
 *  - opens links to our own sites (Help, "by Transformaiton") in the user's browser,
 *    and nothing else
 *  - turns "start at login" on and off on Windows, macOS and Linux
 *  - removes what it added to the system when the installer runs it with --tnet-uninstall
 *
 * It sends nothing anywhere: no analytics, no tracking, no accounts.
 */
const { app, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SITE = 'https://www.transformaiton.net';
const OWN_HOSTS = ['transformaiton.net', 'transformaiton.com', 'advertiserobot.com'];

function isOwnUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && OWN_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch {
    return false;
  }
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Call once, first thing in main.js.
 * @param {{id: string, name: string, description?: string, icon?: {ico?: string, png?: string}}} o
 */
function init(o) {
  const t = {
    id: o.id,
    name: o.name,
    description: o.description || '',
    icon: o.icon || {},
    aumid: `Transformaiton.${o.id}`,
    siteUrl: SITE,
    toolsUrl: `${SITE}/tools`,
    helpUrl: `${SITE}/tools/${o.id}`,
    /** true when the installer started us only to clean up; main.js must not start the app */
    uninstalling: process.argv.includes('--tnet-uninstall'),
  };

  app.setName(t.name);
  if (process.platform === 'win32') app.setAppUserModelId(t.aumid);

  // the command that starts this app (the shared runtime + this folder)
  const launchArgs = () => (process.defaultApp ? [app.getAppPath()] : []);

  t.openUrl = (url) => {
    if (isOwnUrl(url)) shell.openExternal(url).catch(() => {});
  };
  t.openHelp = () => t.openUrl(t.helpUrl);
  t.openTools = () => t.openUrl(t.toolsUrl);

  /** Links in the window: our own sites open in the browser, everything else is blocked. */
  t.guardWindow = (win) => {
    win.webContents.setWindowOpenHandler(({ url }) => {
      t.openUrl(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      e.preventDefault();
      t.openUrl(url);
    });
  };

  // ------------------------------------------------------------ Start Menu --
  const startMenuLnk = () => path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${t.name}.lnk`);

  /** Windows only shows notifications for apps that own a Start Menu shortcut with their AppUserModelID. */
  t.ensureShortcut = () => {
    if (process.platform !== 'win32' || !process.defaultApp) return;
    try {
      const lnk = startMenuLnk();
      const opts = {
        target: process.execPath,
        args: launchArgs().map((a) => `"${a}"`).join(' '),
        cwd: app.getAppPath(),
        appUserModelId: t.aumid,
        icon: t.icon.ico || process.execPath,
        iconIndex: 0,
        description: t.description,
      };
      if (fs.existsSync(lnk)) {
        try {
          const cur = shell.readShortcutLink(lnk);
          if (cur.target === opts.target && cur.args === opts.args && cur.appUserModelId === opts.appUserModelId && cur.icon === opts.icon) return;
        } catch {}
        shell.writeShortcutLink(lnk, 'replace', opts);
      } else shell.writeShortcutLink(lnk, 'create', opts);
    } catch {}
  };

  // -------------------------------------------------------- start at login --
  const macAgent = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `net.transformaiton.${t.id}.plist`);
  const linuxAutostart = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', `${t.id}.desktop`);

  t.setAutostart = (on) => {
    try {
      if (process.platform === 'win32') {
        app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: launchArgs(), name: t.aumid });
      } else if (process.platform === 'darwin') {
        const f = macAgent();
        if (!on) return void fs.rmSync(f, { force: true });
        const args = [process.execPath, ...launchArgs()].map((a) => `<string>${xml(a)}</string>`).join('');
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>net.transformaiton.${xml(t.id)}</string>
<key>ProgramArguments</key><array>${args}</array>
<key>RunAtLoad</key><true/>
<key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
`);
      } else {
        const f = linuxAutostart();
        if (!on) return void fs.rmSync(f, { force: true });
        const exec = [process.execPath, ...launchArgs()].map((a) => `"${a}"`).join(' ');
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=${t.name}\nExec=${exec}\n${t.icon.png ? `Icon=${t.icon.png}\n` : ''}X-GNOME-Autostart-enabled=true\n`);
      }
    } catch {}
  };

  /** Label for the "start at login" menu item. */
  t.autostartLabel = process.platform === 'win32' ? 'Start with Windows' : 'Open at login';

  // ------------------------------------------------------------- uninstall --
  t.runUninstall = () => {
    t.setAutostart(false);
    if (process.platform === 'win32') {
      try { fs.rmSync(startMenuLnk(), { force: true }); } catch {}
    }
    app.exit(0);
  };

  if (t.uninstalling) app.whenReady().then(t.runUninstall);
  else if (process.platform === 'darwin' && t.icon.png) {
    app.whenReady().then(() => {
      try { if (app.dock && app.dock.isVisible()) app.dock.setIcon(t.icon.png); } catch {}
    });
  }
  return t;
}

module.exports = { init, isOwnUrl, SITE };
