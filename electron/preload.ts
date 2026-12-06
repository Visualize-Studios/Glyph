import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { ControlAction, MediaUpdate } from "./media";
import type { LyricsPayload, TrackQuery } from "./lyrics";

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

export interface GlyphAPI {
  getOverlayLocked: () => Promise<boolean>;
  onOverlayLockChanged: (callback: (locked: boolean) => void) => () => void;
  getDockState: () => Promise<boolean>;
  toggleDock: () => Promise<boolean>;
  onDockStateChanged: (callback: (docked: boolean) => void) => () => void;
  getMediaState: () => Promise<MediaUpdate>;
  onMediaUpdate: (callback: (update: MediaUpdate) => void) => () => void;
  onReplayIntro: (callback: () => void) => () => void;
  fetchLyrics: (query: TrackQuery) => Promise<LyricsPayload>;
  sendControl: (action: ControlAction, value?: number) => Promise<boolean>;
}

const glyphApi: GlyphAPI = {
  getOverlayLocked: () => ipcRenderer.invoke(GET_OVERLAY_LOCKED_CHANNEL),
  onOverlayLockChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, locked: boolean) => {
      callback(Boolean(locked));
    };
    ipcRenderer.on(OVERLAY_LOCK_CHANGED_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(OVERLAY_LOCK_CHANGED_CHANNEL, listener);
    };
  },
  getDockState: () => ipcRenderer.invoke(GET_DOCK_STATE_CHANNEL),
  toggleDock: () => ipcRenderer.invoke(TOGGLE_DOCK_CHANNEL),
  onDockStateChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, docked: boolean) => {
      callback(Boolean(docked));
    };
    ipcRenderer.on(DOCK_STATE_CHANGED_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(DOCK_STATE_CHANGED_CHANNEL, listener);
    };
  },
  getMediaState: () => ipcRenderer.invoke(GET_MEDIA_STATE_CHANNEL),
  onMediaUpdate: (callback) => {
    const listener = (_event: IpcRendererEvent, update: MediaUpdate) => {
      callback(update);
    };
    ipcRenderer.on(MEDIA_UPDATE_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(MEDIA_UPDATE_CHANNEL, listener);
    };
  },
  onReplayIntro: (callback) => {
    const listener = () => {
      callback();
    };
    ipcRenderer.on(REPLAY_INTRO_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(REPLAY_INTRO_CHANNEL, listener);
    };
  },
  fetchLyrics: (query) => ipcRenderer.invoke(FETCH_LYRICS_CHANNEL, query),
  sendControl: (action, value) => ipcRenderer.invoke(CONTROL_CHANNEL, action, value),
};

contextBridge.exposeInMainWorld("glyph", glyphApi);
