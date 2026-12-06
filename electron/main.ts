import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
  type NativeImage,
  type Rectangle,
} from "electron";
import {
  startMediaWatcher,
  type ControlAction,
  type MediaUpdate,
  type MediaWatcherController,
} from "./media";
import { fetchTrackLyrics, type TrackQuery } from "./lyrics";

const APP_IDENTIFIER = "com.visualizestudios.glyph";
const OVERLAY_LOCK_CHANGED_CHANNEL = "overlay-lock-changed";
const GET_OVERLAY_LOCKED_CHANNEL = "get-overlay-locked";
const DOCK_STATE_CHANGED_CHANNEL = "dock-state-changed";
const GET_DOCK_STATE_CHANNEL = "get-dock-state";
const TOGGLE_DOCK_CHANNEL = "glyph:toggle-dock";
const MEDIA_UPDATE_CHANNEL = "media-update";
const GET_MEDIA_STATE_CHANNEL = "get-media-state";
const FETCH_LYRICS_CHANNEL = "fetch-lyrics";
const CONTROL_CHANNEL = "glyph:control";
const REPLAY_INTRO_CHANNEL = "replay-intro";

const DEFAULT_WIDTH = 520;
const DEFAULT_HEIGHT = 220;
const DOCK_WIDTH = 540;
const DOCK_HEIGHT = 220;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let mediaController: MediaWatcherController | null = null;
let isLocked = false;
let isDocked = false;
let savedFloatingBounds: Rectangle | null = null;
let latestMediaState: MediaUpdate = { active: false };

function resolveAssetPath(filename: string): string {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, "assets", filename),
        path.join(process.resourcesPath, filename),
        path.join(app.getAppPath(), "assets", filename),
        path.join(app.getAppPath(), "build", filename),
      ]
    : [
        path.join(app.getAppPath(), "assets", filename),
        path.join(app.getAppPath(), "build", filename),
        path.join(__dirname, "../assets", filename),
        path.join(__dirname, "../build", filename),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function loadFirstAvailableImage(filenames: readonly string[]): NativeImage {
  for (const name of filenames) {
    const resolved = resolveAssetPath(name);
    if (fs.existsSync(resolved)) {
      const image = nativeImage.createFromPath(resolved);
      if (!image.isEmpty()) {
        return image;
      }
    }
  }
  return nativeImage.createEmpty();
}

function applyOverlayLockState(win: BrowserWindow, locked: boolean): void {
  if (locked) {
    win.setIgnoreMouseEvents(true, { forward: true });
  } else {
    win.setIgnoreMouseEvents(false);
  }
}

function positionAsTopDock(win: BrowserWindow): void {
  const display = screen.getDisplayMatching(win.getBounds());
  const { workArea } = display;
  const x = Math.round(workArea.x + (workArea.width - DOCK_WIDTH) / 2);
  const y = workArea.y;
  win.setResizable(false);
  win.setMovable(false);
  win.setBounds({ x, y, width: DOCK_WIDTH, height: DOCK_HEIGHT });
  win.setAlwaysOnTop(true, "screen-saver");
}

function setDockState(nextDocked: boolean): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return isDocked;
  }

  if (nextDocked === isDocked) {
    return isDocked;
  }

  if (nextDocked) {
    savedFloatingBounds = mainWindow.getBounds();
    isDocked = true;
    positionAsTopDock(mainWindow);
  } else {
    isDocked = false;
    mainWindow.setResizable(true);
    mainWindow.setMovable(true);

    if (savedFloatingBounds) {
      mainWindow.setBounds(savedFloatingBounds);
    } else {
      const display = screen.getDisplayMatching(mainWindow.getBounds());
      const { workArea } = display;
      mainWindow.setBounds({
        x: Math.round(workArea.x + (workArea.width - DEFAULT_WIDTH) / 2),
        y: Math.round(workArea.y + (workArea.height - DEFAULT_HEIGHT) / 2),
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
      });
    }
    mainWindow.setAlwaysOnTop(true, "screen-saver");
  }

  mainWindow.webContents.send(DOCK_STATE_CHANGED_CHANNEL, isDocked);
  refreshTrayMenu();
  return isDocked;
}

function toggleDockState(): boolean {
  return setDockState(!isDocked);
}

function toggleOverlayLock(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  isLocked = !isLocked;
  applyOverlayLockState(mainWindow, isLocked);
  mainWindow.webContents.send(OVERLAY_LOCK_CHANGED_CHANNEL, isLocked);
  refreshTrayMenu();
}

function toggleWindowVisibility(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    if (isDocked) {
      positionAsTopDock(mainWindow);
    } else {
      mainWindow.setAlwaysOnTop(true, "screen-saver");
    }
    applyOverlayLockState(mainWindow, isLocked);
    if (!isLocked) {
      mainWindow.focus();
    }
  }

  refreshTrayMenu();
}

function triggerReplayIntro(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  if (!mainWindow.isVisible()) {
    mainWindow.show();
    if (isDocked) {
      positionAsTopDock(mainWindow);
    } else {
      mainWindow.setAlwaysOnTop(true, "screen-saver");
    }
    applyOverlayLockState(mainWindow, isLocked);
    if (!isLocked) {
      mainWindow.focus();
    }
    refreshTrayMenu();
  }

  mainWindow.webContents.send(REPLAY_INTRO_CHANNEL);
}

function buildTrayMenu(): Menu {
  const isVisible = mainWindow ? !mainWindow.isDestroyed() && mainWindow.isVisible() : true;

  return Menu.buildFromTemplate([
    {
      label: isLocked ? "Unlock Overlay" : "Lock Overlay",
      click: toggleOverlayLock,
    },
    {
      label: isDocked ? "Undock (Floating)" : "Dock to Top",
      click: () => {
        toggleDockState();
      },
    },
    {
      label: isVisible ? "Hide Overlay" : "Show Overlay",
      click: toggleWindowVisibility,
    },
    {
      label: "Replay Intro",
      click: triggerReplayIntro,
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        app.quit();
      },
    },
  ]);
}

function refreshTrayMenu(): void {
  if (tray && !tray.isDestroyed()) {
    tray.setContextMenu(buildTrayMenu());
  }
}

function createOverlayWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: "Glyph",
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    minWidth: 340,
    minHeight: 150,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    alwaysOnTop: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    icon: loadFirstAvailableImage(["icon.png", "icon.ico"]),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setAlwaysOnTop(true, "screen-saver");

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(path.join(app.getAppPath(), "dist", "index.html"));
  }

  win.webContents.on("did-finish-load", () => {
    if (!win.isDestroyed()) {
      win.webContents.send(OVERLAY_LOCK_CHANGED_CHANNEL, isLocked);
      win.webContents.send(DOCK_STATE_CHANGED_CHANNEL, isDocked);
      win.webContents.send(MEDIA_UPDATE_CHANNEL, latestMediaState);
    }
  });

  win.on("show", refreshTrayMenu);
  win.on("hide", refreshTrayMenu);
  win.on("closed", () => {
    mainWindow = null;
  });

  return win;
}

function createSystemTray(): Tray {
  const trayInstance = new Tray(loadFirstAvailableImage(["tray-icon.png", "icon.ico", "icon.png"]));
  trayInstance.setToolTip("Glyph");
  trayInstance.setContextMenu(buildTrayMenu());
  trayInstance.on("click", () => {
    trayInstance.popUpContextMenu();
  });
  return trayInstance;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.setName("Glyph");
  if (process.platform === "win32") {
    app.setAppUserModelId(APP_IDENTIFIER);
  }
  // Allow unmuted intro video playback cleanly without SMTC hijacking or 5s HW decoder stall.
  app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
  app.commandLine.appendSwitch("disable-features", "HardwareMediaKeyHandling");
  app.commandLine.appendSwitch("disable-accelerated-video-decode");

  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    if (isDocked) {
      positionAsTopDock(mainWindow);
    } else {
      mainWindow.setAlwaysOnTop(true, "screen-saver");
    }
    if (!isLocked) {
      mainWindow.focus();
    }
    refreshTrayMenu();
  });

  app.whenReady().then(() => {
    ipcMain.handle(GET_OVERLAY_LOCKED_CHANNEL, () => isLocked);
    ipcMain.handle(GET_DOCK_STATE_CHANNEL, () => isDocked);
    ipcMain.handle(TOGGLE_DOCK_CHANNEL, () => toggleDockState());
    ipcMain.handle(GET_MEDIA_STATE_CHANNEL, () => latestMediaState);
    ipcMain.handle(FETCH_LYRICS_CHANNEL, (_event, query: TrackQuery) =>
      fetchTrackLyrics(query),
    );
    ipcMain.handle(CONTROL_CHANNEL, (_event, action: ControlAction, value?: unknown) => {
      const numericValue = typeof value === "number" ? value : undefined;
      return mediaController?.sendControl(action, numericValue) ?? false;
    });

    mainWindow = createOverlayWindow();
    tray = createSystemTray();

    screen.on("display-metrics-changed", () => {
      if (isDocked && mainWindow && !mainWindow.isDestroyed()) {
        positionAsTopDock(mainWindow);
      }
    });

    mediaController = startMediaWatcher((update) => {
      latestMediaState = update;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(MEDIA_UPDATE_CHANNEL, update);
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("will-quit", () => {
    if (mediaController) {
      mediaController.stop();
      mediaController = null;
    }
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
  });
}
