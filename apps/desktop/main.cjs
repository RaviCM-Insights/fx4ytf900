const { app, BrowserWindow, Menu, Tray, nativeImage, dialog, ipcMain, safeStorage, session, utilityProcess } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { LocalAssistant } = require("./local-assistant.cjs");

const gotSingleInstanceLock = app.requestSingleInstanceLock();
traceStartup(`single-instance lock: ${gotSingleInstanceLock}`);
if (!gotSingleInstanceLock) app.quit();

let mainWindow;
let settingsWindow;
let apiProcess;
let webProcess;
let shuttingDown = false;
let appQuitting = false;
let tray;
let localAssistant;
let voiceStatus = "starting";
let backendPort;
let webPort;
let appSecrets = { secretKey: crypto.randomBytes(48).toString("hex"), apiKey: "", apiKeys: [], providerKeys: {} };
let logPath;

function appendLog(label, chunk) {
  if (!logPath) return;
  const message = String(chunk).replace(/\r?\n$/, "");
  if (message) fs.appendFile(logPath, `[${new Date().toISOString()}] ${label}: ${message}\n`, () => {});
}

function traceStartup(message) {
  const line = `[desktop] ${new Date().toISOString()} ${message}\n`;
  try {
    process.stderr.write(line);
  } catch {}
  const debugLog = process.env.PERSONAL_AI_DEBUG_LOG;
  if (debugLog) {
    try {
      fs.appendFileSync(debugLog, line);
    } catch {}
  }
}

traceStartup("main process entry loaded");

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const listening = Boolean(localAssistant?.running);
  let openAtLogin = false;
  try { openAtLogin = Boolean(app.getLoginItemSettings().openAtLogin); } catch {}
  tray.setToolTip("Personal AI Assistant - " + (listening ? "voice listening" : "voice paused"));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Personal AI Assistant", click: showMainWindow },
    { label: "Voice assistant: " + voiceStatus, enabled: false },
    {
      label: listening ? "Pause voice listening" : "Resume voice listening",
      click: () => {
        if (!localAssistant) return;
        if (localAssistant.running) localAssistant.stop();
        else localAssistant.start();
        updateTrayMenu();
      },
    },
    {
      label: "Start app at Windows sign-in",
      type: "checkbox",
      checked: openAtLogin,
      click: (item) => {
        try {
          app.setLoginItemSettings({ openAtLogin: item.checked, args: item.checked ? ["--background"] : [] });
          updateTrayMenu();
        } catch (error) {
          appendLog("desktop", "Could not update sign-in setting: " + error.message);
        }
      },
    },
    { type: "separator" },
    { label: "Exit", click: () => app.quit() },
  ]));
}

async function createTray() {
  let icon;
  try {
    icon = await app.getFileIcon(process.execPath, { size: "small" });
  } catch {}
  if (!icon || icon.isEmpty()) {
    icon = nativeImage.createFromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Q1cAAAAASUVORK5CYII=");
  }
  tray = new Tray(icon);
  tray.on("double-click", showMainWindow);
  updateTrayMenu();
}

function startLocalAssistant() {
  const scriptPath = app.isPackaged
    ? path.join(process.resourcesPath, "voice-listener.ps1")
    : path.join(__dirname, "voice-listener.ps1");
  if (!fs.existsSync(scriptPath)) {
    voiceStatus = "listener file missing";
    appendLog("voice", "The packaged voice listener script is missing.");
    updateTrayMenu();
    return;
  }
  if (!localAssistant) {
    localAssistant = new LocalAssistant({
      scriptPath,
      log: (message) => appendLog("voice", message),
      onState: (status) => {
        voiceStatus = status;
        updateTrayMenu();
      },
    });
  }
  localAssistant.start();
  updateTrayMenu();
}

function loadSecrets() {
  if (!safeStorage.isEncryptionAvailable()) return;
  const filePath = path.join(app.getPath("userData"), "credentials.bin");
  try {
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
    if (typeof parsed.secretKey === "string" && parsed.secretKey.length >= 32) appSecrets.secretKey = parsed.secretKey;
    if (typeof parsed.apiKey === "string") appSecrets.apiKey = parsed.apiKey;
    if (Array.isArray(parsed.apiKeys)) {
      appSecrets.apiKeys = [...new Set(parsed.apiKeys.filter((key) => typeof key === "string").map((key) => key.trim()).filter(Boolean))].slice(0, 10);
    }
    if (appSecrets.apiKey && !appSecrets.apiKeys.includes(appSecrets.apiKey)) appSecrets.apiKeys.unshift(appSecrets.apiKey);
    appSecrets.apiKeys = appSecrets.apiKeys.slice(0, 10);
    if (parsed.providerKeys && typeof parsed.providerKeys === "object" && !Array.isArray(parsed.providerKeys)) {
      for (const provider of ["nvidia", "openai", "google", "freellmapi", "omniroute"]) {
        const keys = parsed.providerKeys[provider];
        if (Array.isArray(keys)) appSecrets.providerKeys[provider] = [...new Set(keys.filter((key) => typeof key === "string").map((key) => key.trim()).filter(Boolean))].slice(0, 10);
      }
    }
    if (!appSecrets.providerKeys.nvidia?.length && appSecrets.apiKeys.length) appSecrets.providerKeys.nvidia = appSecrets.apiKeys;
  } catch (error) {
    if (error.code !== "ENOENT") appendLog("desktop", "Encrypted credential data could not be read; creating a new local signing key.");
  }
}

function saveSecrets() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
  const directory = app.getPath("userData");
  fs.mkdirSync(directory, { recursive: true });
  const destination = path.join(directory, "credentials.bin");
  const temporary = `${destination}.tmp`;
  fs.writeFileSync(temporary, safeStorage.encryptString(JSON.stringify(appSecrets)));
  fs.renameSync(temporary, destination);
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function windowsRuntimeEnvironment() {
  const environment = {};
  for (const name of ["PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA"]) {
    if (process.env[name]) environment[name] = process.env[name];
  }
  return environment;
}

function waitForHttp(url, child, timeoutMs = 90_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (
        shuttingDown
        || child?.killed === true
        || (child && child.exitCode !== null && child.exitCode !== undefined)
      ) {
        reject(new Error("A required local service stopped during startup."));
        return;
      }
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.setTimeout(1_500, () => request.destroy());
      request.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started >= timeoutMs) {
        reject(new Error(`The local service did not become ready: ${url}`));
      } else {
        setTimeout(attempt, 400);
      }
    };
    attempt();
  });
}

function apiEnvironment() {
  const userData = app.getPath("userData");
  const databasePath = path.join(userData, "assistant.db").replace(/\\/g, "/");
  const configuredModel = process.env.NVIDIA_MODEL?.trim();
  const providerKeys = (provider, pluralEnv, singleEnv) => {
    const saved = appSecrets.providerKeys[provider] || (provider === "nvidia" ? appSecrets.apiKeys : []);
    return saved.length ? saved : (process.env[pluralEnv] || process.env[singleEnv] || "").split(/[\r\n;,]+/).map((key) => key.trim()).filter(Boolean).slice(0, 10);
  };
  const nvidiaKeys = providerKeys("nvidia", "NVIDIA_API_KEYS", "NVIDIA_API_KEY");
  const openaiKeys = providerKeys("openai", "OPENAI_API_KEYS", "OPENAI_API_KEY");
  const googleKeys = providerKeys("google", "GOOGLE_API_KEYS", "GOOGLE_API_KEY");
  const freeLlmKeys = providerKeys("freellmapi", "FREELLMAPI_API_KEYS", "FREELLMAPI_API_KEY");
  const omniRouteKeys = providerKeys("omniroute", "OMNIROUTE_API_KEYS", "OMNIROUTE_API_KEY");
  return {
    ...windowsRuntimeEnvironment(),
    PERSONAL_AI_DESKTOP: "1",
    APP_ENV: "development",
    SECRET_KEY: appSecrets.secretKey,
    DATABASE_URL: `sqlite:///${databasePath}`,
    APP_PUBLIC_URL: `http://127.0.0.1:${webPort}`,
    API_CORS_ORIGINS: `http://127.0.0.1:${webPort}`,
    API_ALLOWED_HOSTS: "127.0.0.1,localhost",
    AUTH_COOKIE_SECURE: "false",
    AUTH_COOKIE_SAMESITE: "lax",
    PORT: String(backendPort),
    NVIDIA_API_KEY: nvidiaKeys[0] || "",
    NVIDIA_API_KEYS: nvidiaKeys.join("\n"),
    OPENAI_API_KEY: openaiKeys[0] || "",
    OPENAI_API_KEYS: openaiKeys.join("\n"),
    GOOGLE_API_KEY: googleKeys[0] || "",
    GOOGLE_API_KEYS: googleKeys.join("\n"),
    FREELLMAPI_API_KEY: freeLlmKeys[0] || "",
    FREELLMAPI_API_KEYS: freeLlmKeys.join("\n"),
    OMNIROUTE_API_KEY: omniRouteKeys[0] || "",
    OMNIROUTE_API_KEYS: omniRouteKeys.join("\n"),
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    GOOGLE_BASE_URL: process.env.GOOGLE_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai/",
    FREELLMAPI_BASE_URL: process.env.FREELLMAPI_BASE_URL || "http://127.0.0.1:31415/v1",
    OMNIROUTE_BASE_URL: process.env.OMNIROUTE_BASE_URL || "http://127.0.0.1:20128/v1",
    NVIDIA_BASE_URL: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
    NVIDIA_MODEL: configuredModel && configuredModel.toLowerCase() !== "auto"
      ? configuredModel
      : "meta/muse-glimmer-30b",
    PYTHONUNBUFFERED: "1",
  };
}

function startApi() {
  const apiPath = path.join(process.resourcesPath, "backend", "personal-assistant-api.exe");
  if (!fs.existsSync(apiPath)) throw new Error("The packaged API service is missing.");
  apiProcess = spawn(apiPath, [], {
    cwd: app.getPath("userData"),
    env: apiEnvironment(),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  apiProcess.stdout.on("data", (chunk) => appendLog("api", chunk));
  apiProcess.stderr.on("data", (chunk) => appendLog("api", chunk));
  apiProcess.on("error", (error) => appendLog("api", error.message));
  apiProcess.on("exit", (code) => {
    appendLog("api", `service exited with code ${code}`);
    if (!shuttingDown && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox("Assistant service stopped", "The local API service stopped. Close and reopen the app. See the app log in the local data folder for details.");
    }
  });
  return apiProcess;
}

function startWeb() {
  const webRoot = path.join(process.resourcesPath, "web");
  const nextCli = path.join(webRoot, "node_modules", "next", "dist", "bin", "next");
  if (!fs.existsSync(nextCli) || !fs.existsSync(path.join(webRoot, ".next", "BUILD_ID"))) {
    throw new Error("The packaged web app is missing its production build.");
  }
  webProcess = utilityProcess.fork(
    nextCli,
    ["start", "--hostname", "127.0.0.1", "--port", String(webPort)],
    {
      cwd: webRoot,
      env: {
        ...windowsRuntimeEnvironment(),
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_PUBLIC_API_BASE_URL: "/api",
        API_INTERNAL_URL: `http://127.0.0.1:${backendPort}`,
        HOSTNAME: "127.0.0.1",
        PORT: String(webPort),
      },
      stdio: "pipe",
      serviceName: "Personal AI Assistant web server",
    },
  );
  webProcess.stdout?.on("data", (chunk) => appendLog("web", chunk));
  webProcess.stderr?.on("data", (chunk) => appendLog("web", chunk));
  webProcess.on("error", (type, location, report) => appendLog("web", `${type} at ${location}: ${report}`));
  webProcess.on("exit", (code) => {
    appendLog("web", `service exited with code ${code}`);
    if (!shuttingDown && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox("Assistant window stopped", "The local web service stopped. Close and reopen the app. See the app log in the local data folder for details.");
    }
  });
  return webProcess;
}

async function stopApi() {
  const child = apiProcess;
  apiProcess = undefined;
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 4_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

async function restartApi() {
  await stopApi();
  const child = startApi();
  await waitForHttp(`http://127.0.0.1:${backendPort}/health/ready`, child);
}

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 620,
    height: 900,
    minWidth: 540,
    minHeight: 640,
    resizable: true,
    title: "AI provider settings",
    parent: mainWindow,
    modal: false,
    webPreferences: {
      preload: path.join(__dirname, "settings-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.loadFile(path.join(__dirname, "settings.html"));
  settingsWindow.on("closed", () => (settingsWindow = undefined));
}

function installMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: "Voice Assistant",
      submenu: [
        { label: "Toggle voice listening", click: () => {
          if (!localAssistant) return;
          if (localAssistant.running) localAssistant.stop();
          else localAssistant.start();
          updateTrayMenu();
        } },
        { label: "Open Personal AI Assistant", click: showMainWindow },
      ],
    },
    {
      label: "Settings",
      submenu: [
        { label: "AI provider keys…", click: createSettingsWindow },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "Open app data folder",
          click: () => require("electron").shell.openPath(app.getPath("userData")),
        },
        {
          label: "Open app log",
          click: () => require("electron").shell.openPath(logPath),
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 800,
    minHeight: 620,
    show: false,
    title: "Personal AI Assistant",
    backgroundColor: "#10131b",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const trustedOrigin = `http://127.0.0.1:${webPort}`;
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, destination) => {
    if (!destination.startsWith(`${trustedOrigin}/`)) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => {
    if (process.argv.includes("--background")) mainWindow.hide();
    else mainWindow.show();
  });
  mainWindow.on("close", (event) => {
    if (!appQuitting && process.platform === "win32") {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("closed", () => (mainWindow = undefined));
  return mainWindow.loadURL(trustedOrigin);
}

ipcMain.handle("desktop:key-status", () => ({
  available: safeStorage.isEncryptionAvailable(),
  configured: Object.values(appSecrets.providerKeys).some((keys) => keys.length > 0)
    || Boolean(process.env.NVIDIA_API_KEYS || process.env.NVIDIA_API_KEY || process.env.OPENAI_API_KEYS || process.env.OPENAI_API_KEY || process.env.GOOGLE_API_KEYS || process.env.GOOGLE_API_KEY || process.env.FREELLMAPI_API_KEYS || process.env.FREELLMAPI_API_KEY || process.env.OMNIROUTE_API_KEYS || process.env.OMNIROUTE_API_KEY),
  count: Object.values(appSecrets.providerKeys).reduce((total, keys) => total + keys.length, 0),
}));

ipcMain.handle("desktop:save-provider-keys", async (_event, value) => {
  const providerKeys = {};
  for (const provider of ["nvidia", "openai", "google", "freellmapi", "omniroute"]) {
    const raw = value && typeof value[provider] === "string" ? value[provider] : "";
    const keys = [...new Set(raw.split(/[\r\n;,]+/).map((key) => key.trim()).filter(Boolean))];
    if (keys.length > 10 || keys.some((key) => key.length > 4_096 || /[\0\t ]/.test(key))) {
      return { ok: false, message: `Enter no more than 10 valid ${provider} API keys, one per line.` };
    }
    providerKeys[provider] = keys;
  }
  if (!Object.values(providerKeys).some((keys) => keys.length)) return { ok: false, message: "Add at least one API key to save." };
  try {
    appSecrets.providerKeys = providerKeys;
    appSecrets.apiKeys = providerKeys.nvidia;
    appSecrets.apiKey = providerKeys.nvidia[0] || "";
    saveSecrets();
    await restartApi();
    const count = Object.values(providerKeys).reduce((total, keys) => total + keys.length, 0);
    return { ok: true, message: `${count} API key${count === 1 ? "" : "s"} saved securely. The API service restarted.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not save the API key." };
  }
});

ipcMain.handle("desktop:clear-key", async () => {
  try {
    appSecrets.apiKey = "";
    appSecrets.apiKeys = [];
    appSecrets.providerKeys = {};
    saveSecrets();
    await restartApi();
    return { ok: true, message: "Saved NVIDIA API keys removed." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not remove the API key." };
  }
});

function installMediaPermissionHandler() {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const isTrustedApp = webContents.getURL().startsWith(`http://127.0.0.1:${webPort}/`);
    const requestedAudioOnly = Array.isArray(details.mediaTypes)
      && details.mediaTypes.includes("audio")
      && !details.mediaTypes.includes("video");
    callback(permission === "media" && isTrustedApp && requestedAudioOnly);
  });
}

app.on("second-instance", () => {
  showMainWindow();
});

app.whenReady().then(async () => {
  traceStartup("Electron ready");
  if (!gotSingleInstanceLock) return;
  app.setAppUserModelId("com.personalaiassistant.desktop");
  installMediaPermissionHandler();
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  logPath = path.join(app.getPath("userData"), "assistant-desktop.log");
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 5 * 1024 * 1024) fs.renameSync(logPath, `${logPath}.old`);
  } catch {}
  loadSecrets();
  installMenu();
  try {
    await createTray();
    traceStartup("selecting local ports");
    backendPort = await reservePort();
    webPort = await reservePort();
    traceStartup(`starting local API on ${backendPort}`);
    const api = startApi();
    await waitForHttp(`http://127.0.0.1:${backendPort}/health/ready`, api);
    traceStartup(`starting local web server on ${webPort}`);
    const web = startWeb();
    await waitForHttp(`http://127.0.0.1:${webPort}/`, web);
    traceStartup("opening application window");
    await createMainWindow();
    startLocalAssistant();
  } catch (error) {
    traceStartup(`startup error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    appendLog("desktop", error instanceof Error ? error.stack || error.message : String(error));
    dialog.showErrorBox(
      "Personal AI Assistant could not start",
      `${error instanceof Error ? error.message : "A local service failed to start."}\n\nLog file: ${logPath}`,
    );
    app.quit();
  }
});

app.on("before-quit", () => {
  appQuitting = true;
  shuttingDown = true;
  if (localAssistant) localAssistant.stop();
  if (tray && !tray.isDestroyed()) tray.destroy();
  if (webProcess) webProcess.kill();
  if (apiProcess && apiProcess.exitCode === null) apiProcess.kill();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", showMainWindow);
