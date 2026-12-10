"use strict";

const { app, BrowserWindow, ipcMain, screen, shell, Tray, Menu, nativeImage } = require("electron");
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { openConsoleWindow: openLogConsole } = require("./consoleWindow.cjs");

const PORT = 20128;
const ORIGIN_URL = `http://127.0.0.1:${PORT}`;
const DASHBOARD_URL = `${ORIGIN_URL}/dashboard`;
const ORIGIN_HOME = path.join(os.homedir(), ".or", "desktop");
const BOUNDS_FILE = path.join(ORIGIN_HOME, "window-bounds.json");
const ICON_PATH = app.isPackaged
  ? path.join(process.resourcesPath, "icon.png")
  : path.join(__dirname, "assets", "icon.png");

// Both background services live in the tray, so nothing may leave a console
// window on screen: the gateway's own output and the orchestrator's output are
// redirected to log files, and the tray menu opens them on demand in a visible
// window the user closes when done.
const ROUTER_LOG = path.join(os.homedir(), ".or", "logs", "router.log");
const PANDA_HOME = path.join(os.homedir(), ".or", "panda");
const PANDA_LOG = path.join(PANDA_HOME, "panda.log");
const PANDA_ERR_LOG = path.join(PANDA_HOME, "panda.err.log");
const PANDA_PORT = 8765;

// PandaOrchestrator is the router's other brain. It is a local Python service, not
// part of this package, so its location is resolved rather than hardcoded: an owner
// that sets OR_PANDA_SERVE wins, then the standard per-user install folder, then a
// copy shipped next to the app. A hardcoded absolute path (it used to be
// C:\\Users\\thaku\\…) is exactly how a best feature quietly stops being available:
// the check failed on every machine but the one it was written on, and the merged
// brain silently degraded to Jev-only.
const PANDA_CANDIDATES = [
  process.env.OR_PANDA_SERVE,
  path.join(os.homedir(), "Tools", "PandaOrchestrator", ".venv-panda", "Scripts", "panda-router-serve.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Programs", "PandaOrchestrator", ".venv-panda", "Scripts", "panda-router-serve.exe"),
  path.join(process.resourcesPath || "", "panda", ".venv-panda", "Scripts", "panda-router-serve.exe"),
].filter(Boolean);

function findPandaServe() {
  return PANDA_CANDIDATES.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

// The ONNX profiler/artifacts live next to the venv they came from:
// <pandaHome>/.venv-panda/Scripts/panda-router-serve.exe → <pandaHome>/artifacts/…
function pandaArtifactsFor(servePath) {
  if (process.env.OR_PANDA_ARTIFACTS) return process.env.OR_PANDA_ARTIFACTS;
  if (!servePath) return null;
  const pandaRoot = path.dirname(path.dirname(path.dirname(servePath)));
  return path.join(pandaRoot, "artifacts", "panda-router-v4");
}
const TRAY_ICON_PATH = app.isPackaged
  ? path.join(process.resourcesPath, "icon.ico")
  : path.join(__dirname, "assets", "icon.ico");
const REPO_URL = "https://github.com/origin-labs-ai/origin-router-suite";

app.setName("OriginRouter");
app.setAppUserModelId("ai.originlabs.originrouter.desktop");
app.setPath("userData", ORIGIN_HOME);

let mainWindow = null;
let serverChild = null;
let startedServer = false;
let pandaChild = null;
let tray = null;
let quitting = false;

function readBounds() {
  try {
    const value = JSON.parse(fs.readFileSync(BOUNDS_FILE, "utf8"));
    if (Number.isInteger(value.width) && Number.isInteger(value.height)) return value;
  } catch {}
  return { width: 1440, height: 900 };
}

// Saved bounds can point at a monitor that is no longer attached, or past the
// right edge after a resolution change. A frameless window in that state shows
// no titlebar controls and looks frozen, so clamp it into the work area.
function clampBounds(bounds) {
  const primary = screen.getPrimaryDisplay().workArea;
  const requested = {
    x: Number.isFinite(bounds.x) ? bounds.x : primary.x,
    y: Number.isFinite(bounds.y) ? bounds.y : primary.y,
    width: Number.isFinite(bounds.width) ? bounds.width : 1440,
    height: Number.isFinite(bounds.height) ? bounds.height : 900,
  };
  const display = screen.getDisplayMatching(requested);
  const area = display?.workArea || primary;
  const width = Math.max(960, Math.min(requested.width, area.width));
  const height = Math.max(640, Math.min(requested.height, area.height));
  const x = Math.min(Math.max(requested.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(requested.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

function saveBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    fs.mkdirSync(ORIGIN_HOME, { recursive: true });
    fs.writeFileSync(BOUNDS_FILE, JSON.stringify(mainWindow.getBounds(), null, 2));
  } catch {}
}

function health(timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get(`${ORIGIN_URL}/api/health`, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

function findServerCli() {
  const candidates = [
    path.join(process.resourcesPath, "server", "cli.js"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "OriginRouter", "cli.js"),
    // `electron .` during development: use the freshly built CLI artifact.
    path.join(__dirname, "..", "dist", "win", "cli.js"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

// Prefer the real Node runtime. Electron's embedded Node lacks the ABI for the
// native SQLite driver and can also miss sql.js's wasm path, which surfaces as
// "[DB] No SQLite driver available".
function findNodeExecutable() {
  const candidates = [
    process.env.NODE_EXE,
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "nodejs", "node.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "nodejs", "node.exe"),
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function startBundledServer() {
  if (startedServer || serverChild) return;
  const cli = findServerCli();
  if (!cli) return;
  startedServer = true;
  const systemNode = findNodeExecutable();
  const runtime = systemNode || process.execPath;
  const env = {
    ...process.env,
    PORT: String(PORT),
    HOSTNAME: "127.0.0.1",
    TRAY_MODE: "1",
  };
  if (!systemNode) env.ELECTRON_RUN_AS_NODE = "1";
  try {
    fs.mkdirSync(path.dirname(ROUTER_LOG), { recursive: true });
  } catch {}
  // windowsHide keeps the child off the screen; the log file is what the tray's
  // "Open Router Console" item tails, so nothing is lost by running hidden.
  const logStream = fs.createWriteStream(ROUTER_LOG, { flags: "a" });
  serverChild = spawn(
    runtime,
    [cli, "--tray", "--skip-update", "--host", "127.0.0.1"],
    {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  serverChild.stdout?.pipe(logStream);
  serverChild.stderr?.pipe(logStream);
  serverChild.on("error", (error) => logStream.write(`[spawn] ${error.message}\n`));
  // Reset the started flag too: otherwise a server this app started (and
  // later stopped or crashed) could never be started again from the
  // server-off page's Start button.
  serverChild.on("exit", () => { serverChild = null; startedServer = false; });
}

async function ensureServer(forceStart = false) {
  if (forceStart) {
    startedServer = false;
    serverChild = null;
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await health()) return true;
    if (attempt === 0) startBundledServer();
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  return false;
}

function stopOwnedServer() {
  if (!serverChild || !startedServer) return;
  const pid = serverChild.pid;
  serverChild = null;
  try {
    const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
    execFile(path.join(systemRoot, "System32", "taskkill.exe"), ["/F", "/T", "/PID", String(pid)], { windowsHide: true });
  } catch {}
}

const START_SERVER_ONCLICK = `if(window.originRouterDesktop&&window.originRouterDesktop.startServer){window.originRouterDesktop.startServer()}else{location.href='${DASHBOARD_URL}'}`;

function offlinePage() {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OriginRouter</title><style>
  body{margin:0;background:#1a1a1a;color:#ededed;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{width:min(520px,90vw);text-align:center;padding:32px;border:1px solid #333;border-radius:16px;background:#222}
  h1{font-size:20px;margin:0 0 8px} p{color:#9ca3af;line-height:1.6;font-size:14px}
  button{margin-top:18px;border:0;border-radius:10px;background:#2B7FFF;color:#fff;padding:10px 18px;font-weight:700;cursor:pointer}
  </style></head><body><div class="card"><h1>OriginRouter is starting…</h1>
  <p>The local gateway is not reachable yet. It starts with the desktop app; if this persists, make sure Node.js 18+ is installed and port 20128 is free.</p>
  <button onclick="${START_SERVER_ONCLICK}">Start server</button></div></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

// Shown instead of an unstyled black error page when the gateway stops
// answering — at startup after the start attempts, or mid-session when the
// server is stopped while this window is open. The health watcher below
// swaps back to the dashboard automatically once the gateway answers again.
function serverOffPage() {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OriginRouter — server off</title><style>
  body{margin:0;background:#1a1a1a;color:#ededed;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{width:min(520px,90vw);text-align:center;padding:32px;border:1px solid #333;border-radius:16px;background:#222}
  h1{font-size:20px;margin:0 0 8px} p{color:#9ca3af;line-height:1.6;font-size:14px}
  .dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:#f87171;margin-right:8px}
  button{margin-top:18px;border:0;border-radius:10px;background:#2B7FFF;color:#fff;padding:10px 18px;font-weight:700;cursor:pointer}
  button.secondary{background:#333;color:#ededed;margin-left:8px}
  </style></head><body><div class="card"><h1><span class="dot"></span>OriginRouter server is off</h1>
  <p>The local gateway at 127.0.0.1:${PORT} isn't answering. Your models, keys and settings are untouched — only the server stopped. Start it again here, or launch the OriginRouter server (CLI or tray) and this window will reconnect on its own.</p>
  <button onclick="${START_SERVER_ONCLICK}">Start server</button><button class="secondary" onclick="location.href='${DASHBOARD_URL}'">Retry</button></div></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

let serverWatchTimer = null;
let serverDownChecks = 0;

function currentWindowUrl() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return "";
    return mainWindow.webContents.getURL() || "";
  } catch {
    return "";
  }
}

function showServerOffPage() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (currentWindowUrl().startsWith("data:")) return;
  mainWindow.loadURL(serverOffPage()).catch(() => {});
}

// Polls the gateway while this window exists. Two consecutive failures swap
// a live dashboard for the server-off page (a stopped server otherwise
// leaves a bare black error screen); the first success swaps either local
// page back to the dashboard, so recovery needs no click.
function startServerWatch() {
  if (serverWatchTimer) return;
  serverWatchTimer = setInterval(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const url = currentWindowUrl();
    if (!url) return;
    const up = await health(800);
    if (!up) {
      serverDownChecks += 1;
      if (url.startsWith(ORIGIN_URL) && serverDownChecks >= 2) showServerOffPage();
      return;
    }
    serverDownChecks = 0;
    if (url.startsWith("data:")) {
      mainWindow.loadURL(DASHBOARD_URL).catch(() => {});
    }
  }, 4000);
  if (typeof serverWatchTimer.unref === "function") serverWatchTimer.unref();
}

function sendMaximizedState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("or:window-maximized", mainWindow.isMaximized());
}

function powershellPath() {
  const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * Start the PandaOrchestrator model picker if port 8765 is not answering.
 * Fully hidden: no console flashes, its output goes to ~/.or/panda/panda.log.
 * The router works without it (it falls back to its own ordering), so a failure
 * here is logged and ignored — but it is logged, because "the brain is missing"
 * used to be invisible: the spawn was a detached PowerShell round-trip whose every
 * error path was swallowed, so the merged brain ran Jev-only and nobody could tell
 * from the outside why. Now the orchestrator is started the same way the gateway
 * is: a direct child with its output piped to its own log file.
 */
function isPortOpen(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const settle = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => settle(true));
    socket.on("error", () => settle(false));
    socket.on("timeout", () => settle(false));
  });
}

async function ensurePandaOrchestrator({ force = false } = {}) {
  try {
    if (force) {
      // "Restart" has to actually restart. The old code returned as soon as
      // the port answered, so the menu item did nothing at all when the
      // service was already up - which is the only time anyone clicks it.
      await stopPandaOrchestrator();
    } else if (await isPortOpen(PANDA_PORT)) {
      return;
    }
    const serve = findPandaServe();
    fs.mkdirSync(PANDA_HOME, { recursive: true });
    const out = fs.createWriteStream(PANDA_LOG, { flags: "a" });
    const err = fs.createWriteStream(PANDA_ERR_LOG, { flags: "a" });
    if (!serve) {
      err.write(`[panda] no panda-router-serve.exe found. Looked in:\n  ${PANDA_CANDIDATES.join("\n  ")}\n`);
      return;
    }
    const db = path.join(PANDA_HOME, "router_log.sqlite");
    const artifacts = pandaArtifactsFor(serve);
    if (artifacts && !fs.existsSync(artifacts)) {
      err.write(`[panda] artifacts missing at ${artifacts} — starting anyway, the service will report it\n`);
    }
    pandaChild = spawn(serve, ["--port", String(PANDA_PORT), "--db", db], {
      env: { ...process.env, PANDA_ROUTER_ARTIFACTS: artifacts || "", PANDA_ROUTER_DB: db },
      cwd: path.dirname(serve),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    pandaChild.stdout?.pipe(out);
    pandaChild.stderr?.pipe(err);
    pandaChild.on("error", (error) => err.write(`[panda][spawn] ${error.message}\n`));
    pandaChild.on("exit", (code, signal) => {
      err.write(`[panda][exit] code=${code} signal=${signal} — the gateway will keep routing without the Panda brain\n`);
      pandaChild = null;
    });
    // The service outlives the window on purpose (the router only asks it while it
    // is up), so the app is not the owner of its lifecycle once it is listening.
    pandaChild.unref();
  } catch (error) {
    try {
      fs.appendFileSync(PANDA_ERR_LOG, `[panda] ${error?.message || String(error)}\n`);
    } catch {}
  }
}

// Stop the brain, whoever started it: our own child first, then whatever is
// still holding the port.
async function stopPandaOrchestrator() {
  if (pandaChild) {
    try {
      pandaChild.kill();
    } catch {}
    pandaChild = null;
  }
  await new Promise((resolve) => {
    try {
      const script = [
        `$ids = Get-NetTCPConnection -LocalPort ${PANDA_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`,
        `foreach ($id in $ids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }`,
      ].join("; ");
      const killer = spawn(powershellPath(), ["-NoProfile", "-Command", script], { windowsHide: true });
      killer.on("exit", resolve);
      killer.on("error", resolve);
    } catch {
      resolve();
    }
  });
}

// A visible terminal that follows one of the background services' logs.
//
// This used to tail a file that only existed when this app had started the
// gateway itself. When the gateway was already running - the usual case,
// because the CLI owns it - the file was missing, the console printed "No log
// yet" and closed in the user's face, which reads as "nothing happened". The
// file is created up front, the console waits for it instead of closing, and
// the dashboard takes over if the terminal cannot be opened at all.
// The gateway log always exists before its console opens, with a first line
// that explains where the live output is when the CLI owns the gateway.
function ensureGatewayLog() {
  try {
    fs.mkdirSync(path.dirname(ROUTER_LOG), { recursive: true });
    if (!fs.existsSync(ROUTER_LOG) || fs.statSync(ROUTER_LOG).size === 0) {
      fs.writeFileSync(
        ROUTER_LOG,
        `[gateway] console opened at ${new Date().toISOString()}\n` +
          `[gateway] this file carries the gateway's own output when the desktop app started it.\n` +
          `[gateway] when the CLI owns the gateway, its output is in that terminal; the dashboard's\n` +
          `[gateway] console-log page (http://127.0.0.1:${PORT}/dashboard/console-log) always shows the live request log.\n`,
        "utf8",
      );
    }
  } catch {}
}

// The Panda error log always exists before its console opens, with a first
// line that either points at the failure or explains the brain was never
// started and exactly where it would have been found.
function ensurePandaLog() {
  try {
    fs.mkdirSync(PANDA_HOME, { recursive: true });
    if (!fs.existsSync(PANDA_ERR_LOG) || fs.statSync(PANDA_ERR_LOG).size === 0) {
      fs.appendFileSync(
        PANDA_ERR_LOG,
        `[panda] console opened at ${new Date().toISOString()}\n` +
          `[panda] no Panda Orchestrator has been started by this app yet.\n` +
          `[panda] "Restart Panda Orchestrator" starts it if panda-router-serve.exe is found in:\n` +
          `  ${PANDA_CANDIDATES.join("\n  ")}\n` +
          `[panda] the gateway routes fine without the Panda brain (fail-open); install it from\n` +
          `[panda] https://github.com/aicodeking/PandaOrchestrator to upgrade the routing brain.\n`,
        "utf8",
      );
    }
  } catch {}
}

function openConsoleWindow(file, title, dashboardPath) {
  // The window itself is created by `cmd /c start` inside consoleWindow.cjs;
  // a detached PowerShell would run headless and look like a dead menu item.
  // If the launcher cannot start at all, the dashboard page is the fallback so
  // a click always has a visible outcome.
  return openLogConsole({
    file,
    title,
    onFallback: () => {
      if (!dashboardPath) return;
      try {
        shell.openExternal(`http://127.0.0.1:${PORT}${dashboardPath}`);
      } catch {}
    },
  });
}

// A page of the dashboard in the default browser. The gateway's own output
// is only in a file when this app started the gateway, so the live pages are
// the reliable place to look.
function openDashboardPage(pathname) {
  try {
    shell.openExternal(`http://127.0.0.1:${PORT}${pathname}`);
  } catch {}
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: "Open OriginRouter (GUI)", click: showMainWindow },
    {
      label: "Open Gateway Console (log)",
      click: () => {
        // The log window, not the browser: a dashboard URL from a cold
        // browser lands on the login wall, which reads as "the button did
        // nothing". The log file always answers.
        ensureGatewayLog();
        openConsoleWindow(ROUTER_LOG, "OriginRouter gateway console", "/dashboard/console-log");
      },
    },
    {
      label: "Open Panda Orchestrator Console (log)",
      click: () => {
        // With a log file there is something to tail. Without one the brain
        // was never started — so write the answer INTO the log (why, and
        // every path that was searched) and open the console. A dashboard
        // redirect here read as "the button did nothing".
        ensurePandaLog();
        openConsoleWindow(PANDA_ERR_LOG, "PandaOrchestrator console", "/dashboard/profile");
      },
    },
    {
      label: "Restart Panda Orchestrator",
      click: () => {
        // Fire-and-forget was invisible: the restart "did nothing" whenever
        // the brain was not installed. Now the outcome lands in the console
        // the user sees — success, failure, or the exact install paths.
        ensurePandaOrchestrator({ force: true }).finally(() => {
          ensurePandaLog();
          openConsoleWindow(PANDA_ERR_LOG, "PandaOrchestrator console", "/dashboard/profile");
        });
      },
    },
    { type: "separator" },
    { label: "Check for Updates", click: () => shell.openExternal(`${REPO_URL}/releases/latest`) },
    { label: "Hide Window (keep running)", click: () => mainWindow?.hide() },
    { type: "separator" },
    { label: "Quit OriginRouter", click: () => { quitting = true; app.quit(); } },
  ]);
}

function createTray() {
  if (tray) return;
  try {
    // An empty image would make the tray entry invisible, and then a hidden
    // window with no way back would look exactly like a process that cannot be
    // closed. Try the .ico, then the .png, and only fall back to a text-less
    // icon after both fail.
    let image = nativeImage.createFromPath(TRAY_ICON_PATH);
    if (image.isEmpty()) image = nativeImage.createFromPath(ICON_PATH);
    if (image.isEmpty()) {
      tray = null;
      return;
    }
    tray = new Tray(image.resize({ width: 16, height: 16 }));
    tray.setToolTip("OriginRouter — gateway running");
    tray.setContextMenu(buildTrayMenu());
    tray.on("double-click", showMainWindow);
  } catch {
    tray = null;
  }
}

// Tell the user once where the app went, so hiding on close is never mistaken
// for a stuck process.
function notifyHiddenOnce() {
  if (!tray) return;
  try {
    tray.displayBalloon({
      title: "OriginRouter is still running",
      content: "Minimised to the tray. Right-click the tray icon to open the gateway, its logs, or to Quit.",
      iconType: "info",
    });
  } catch {}
}

function registerWindowControls() {
  const windowFor = (event) => BrowserWindow.fromWebContents(event.sender);

  ipcMain.on("or:window-minimize", (event) => windowFor(event)?.minimize());
  ipcMain.on("or:window-toggle-maximize", (event) => {
    const win = windowFor(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on("or:window-close", (event) => windowFor(event)?.close());
  ipcMain.handle("or:window-is-maximized", (event) => Boolean(windowFor(event)?.isMaximized()));
  // Start (or restart) the bundled gateway from the starting/server-off
  // pages, then land on the dashboard when it answers.
  ipcMain.handle("or:start-server", async () => {
    const ready = await ensureServer(true);
    if (ready && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(DASHBOARD_URL).catch(() => {});
    }
    return ready;
  });
}

function createWindow() {
  // The dashboard is served from the local gateway, whose bundle changes on every
  // update. Electron's disk cache survives restarts, so a stale page would keep
  // rendering the previous build's logic (and its old capability labels) after an
  // auto-update. Clearing on startup guarantees the UI matches the installed server.
  try {
    app.defaultSession?.clearCache();
  } catch {}

  mainWindow = new BrowserWindow({
    ...clampBounds(readBounds()),
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#1b1b1b",
    icon: ICON_PATH,
    // Native Windows frame: standard caption with the app icon and the title
    // text, plus the OS min/max/close buttons. The in-page caption strip used to
    // replace this; it needs no bridge anymore, so the window is framed and
    // `DesktopTitleBar` stays hidden (it only renders for a frameless window).
    frame: true,
    title: "OriginRouter",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Closing the window hides it: the gateway and the orchestrator keep running
  // in the tray, and both consoles stay reachable from the tray menu.
  mainWindow.on("close", (event) => {
    saveBounds();
    if (!quitting && tray) {
      event.preventDefault();
      mainWindow.hide();
      notifyHiddenOnce();
    }
  });
  app.on("before-quit", () => { quitting = true; });
  createTray();
  void ensurePandaOrchestrator();
  mainWindow.on("maximize", sendMaximizedState);
  mainWindow.on("unmaximize", sendMaximizedState);
  mainWindow.on("restore", sendMaximizedState);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });
  // A refused main-frame load (gateway stopped) otherwise renders as a bare
  // black error page. Swap it for the server-off page; aborted loads (-3)
  // are superseded navigations, not failures.
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _description, validatedURL, isMainFrame) => {
    if (errorCode === -3 || isMainFrame === false) return;
    if (validatedURL && validatedURL.startsWith(ORIGIN_URL)) showServerOffPage();
  });
  mainWindow.on("closed", () => {
    if (serverWatchTimer) {
      clearInterval(serverWatchTimer);
      serverWatchTimer = null;
    }
    serverDownChecks = 0;
  });

  mainWindow.loadURL(offlinePage());
  startServerWatch();
  ensureServer().then((ready) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.loadURL(ready ? DASHBOARD_URL : serverOffPage()).catch(() => {});
  });
}

registerWindowControls();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    try {
      app.setLoginItemSettings({ openAtLogin: true, path: process.execPath });
    } catch {}
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", stopOwnedServer);
}
