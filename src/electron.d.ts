export interface ActiveMediaUpdate {
  active: true;
  title: string;
  artist: string;
  album: string;
  isPlaying: boolean;
  position: number;
  basePosition: number;
  timelineAge: number;
  duration: number;
  playbackRate: number;
  canChangeRate: boolean;
  canSeek: boolean;
}

export interface IdleMediaUpdate {
  active: false;
}

export type MediaUpdate = ActiveMediaUpdate | IdleMediaUpdate;

export type ControlAction =
  | "play-pause"
  | "previous"
  | "next"
  | "volume-up"
  | "volume-down"
  | "mute"
  | "playback-rate"
  | "seek";

export interface SyncedLyricLine {
  time: number;
  text: string;
}

export type LyricScript = "devanagari" | "romanized";

export interface SyncedLyricsVariant {
  script: LyricScript;
  lines: SyncedLyricLine[];
  sourceTitle: string;
  sourceArtist: string;
}

export type LyricsPayload =
  | {
      status: "synced";
      lines: SyncedLyricLine[];
      sourceTitle: string;
      sourceArtist: string;
      defaultScript: LyricScript;
      variants: {
        devanagari?: SyncedLyricsVariant;
        romanized?: SyncedLyricsVariant;
      };
    }
  | {
      status: "plain";
      lines: string[];
      sourceTitle: string;
      sourceArtist: string;
    }
  | {
      status: "instrumental";
      sourceTitle: string;
      sourceArtist: string;
    }
  | {
      status: "not-found";
    }
  | {
      status: "error";
      message: string;
    };

export interface TrackQuery {
  title: string;
  artist: string;
  album?: string;
  duration: number;
}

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

declare global {
  interface Window {
    glyph?: GlyphAPI;
  }
}
