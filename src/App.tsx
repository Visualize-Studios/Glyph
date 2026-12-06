import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ControlAction, LyricScript, LyricsPayload, MediaUpdate } from "./electron";

type LyricsViewState = { status: "idle" } | { status: "loading" } | LyricsPayload;
type IntroPhase = "playing" | "fading" | "done";

const LYRIC_ROW_HEIGHT = 28;
const OFFSET_STEP_SECONDS = 0.5;
const SPEED_STEPS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as const;

const INTRO_SEEN_STORAGE_KEY = "glyph_intro_seen";
const INTRO_EXIT_FADE_MS = 400; // 0.4s smooth fade into main HUD

function readIntroSeen(): boolean {
  try {
    return window.localStorage.getItem(INTRO_SEEN_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function markIntroSeen(): void {
  try {
    window.localStorage.setItem(INTRO_SEEN_STORAGE_KEY, "true");
  } catch {
    // Ignore storage failures in restricted environments.
  }
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "00:00";
  }
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatOffset(offset: number): string {
  const normalized = Math.abs(offset) < 0.05 ? 0 : offset;
  if (normalized === 0) {
    return "0.0s";
  }
  return `${normalized > 0 ? "+" : ""}${normalized.toFixed(1)}s`;
}

function formatSpeed(rate: number): string {
  return Number.isInteger(rate) ? `${rate}.0x` : `${Number(rate.toFixed(2))}x`;
}

function findActiveLyricIndex(lines: readonly { time: number }[], targetTime: number): number {
  let low = 0;
  let high = lines.length - 1;
  let result = -1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].time <= targetTime) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return result;
}

export default function App() {
  const [isLocked, setIsLocked] = useState(false);
  const [isDocked, setIsDocked] = useState(false);
  const [media, setMedia] = useState<MediaUpdate>({ active: false });
  const [displayPosition, setDisplayPosition] = useState(0);
  const [offset, setOffset] = useState(0);
  const [lyricsState, setLyricsState] = useState<LyricsViewState>({ status: "idle" });
  const [scriptPreference, setScriptPreference] = useState<LyricScript | null>(null);

  const [introSeenOnMount] = useState<boolean>(() => readIntroSeen());
  const [introPhase, setIntroPhase] = useState<IntroPhase>(() =>
    introSeenOnMount ? "done" : "playing",
  );
  const [introRunId, setIntroRunId] = useState(0);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [speedLockedNotice, setSpeedLockedNotice] = useState(false);

  const anchorRef = useRef<{
    anchorPos: number;
    timestamp: number;
    lastBasePos: number;
    lastIsPlaying: boolean;
    lastTrackKey: string;
  }>({
    anchorPos: 0,
    timestamp: performance.now(),
    lastBasePos: -1,
    lastIsPlaying: false,
    lastTrackKey: "",
  });
  const lastActiveSongRef = useRef<string | null>(null);
  const introPhaseRef = useRef<IntroPhase>(introPhase);
  const introTimerRef = useRef<number | undefined>(undefined);
  const speedNoticeTimerRef = useRef<number | undefined>(undefined);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const clearIntroTimer = useCallback(() => {
    if (introTimerRef.current !== undefined) {
      window.clearTimeout(introTimerRef.current);
      introTimerRef.current = undefined;
    }
  }, []);

  const dismissIntro = useCallback(
    (persistSeen = true) => {
      if (persistSeen) {
        markIntroSeen();
      }
      if (introPhaseRef.current !== "playing") {
        return;
      }

      introPhaseRef.current = "fading";
      setIntroPhase("fading");

      if (videoRef.current) {
        videoRef.current.pause();
      }

      clearIntroTimer();
      introTimerRef.current = window.setTimeout(() => {
        introPhaseRef.current = "done";
        setIntroPhase("done");
      }, INTRO_EXIT_FADE_MS);
    },
    [clearIntroTimer],
  );

  const finishIntro = useCallback(() => dismissIntro(true), [dismissIntro]);

  const startReplayIntro = useCallback(() => {
    clearIntroTimer();
    setIsVideoReady(false);
    introPhaseRef.current = "playing";
    setIntroPhase("playing");
    setIntroRunId((prev) => prev + 1);
  }, [clearIntroTimer]);

  useEffect(() => {
    return () => {
      clearIntroTimer();
      if (speedNoticeTimerRef.current !== undefined) {
        window.clearTimeout(speedNoticeTimerRef.current);
      }
    };
  }, [clearIntroTimer]);

  const handleLockedSpeedClick = () => {
    setSpeedLockedNotice(true);
    if (speedNoticeTimerRef.current !== undefined) {
      window.clearTimeout(speedNoticeTimerRef.current);
    }
    speedNoticeTimerRef.current = window.setTimeout(() => {
      setSpeedLockedNotice(false);
    }, 2400);
  };

  useEffect(() => {
    if (introPhase !== "playing") {
      return;
    }

    const video = videoRef.current;
    if (video) {
      video.play().catch((err: unknown) => {
        if (introPhaseRef.current !== "playing" || videoRef.current !== video) {
          return;
        }
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        // Fallback to muted playback if the browser blocks unmuted autoplay.
        video.muted = true;
        video.play().catch(() => {
          if (introPhaseRef.current === "playing") {
            dismissIntro(false);
          }
        });
      });
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.code === "Space" || event.key === " ") {
        event.preventDefault();
        finishIntro();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [introPhase, introRunId, finishIntro]);

  const computeCurrentDisplayPosition = useCallback(
    (speed: number, duration: number, isPlaying: boolean) => {
      const elapsedSec = isPlaying ? Math.max(0, (performance.now() - anchorRef.current.timestamp) / 1000) : 0;
      const raw = anchorRef.current.anchorPos + elapsedSec * speed;
      return duration > 0 ? Math.min(duration, Math.max(0, raw)) : Math.max(0, raw);
    },
    [],
  );

  const applyMediaUpdate = useCallback((update: MediaUpdate) => {
    setMedia(update);
    if (update.active) {
      const now = performance.now();
      const basePos = typeof update.basePosition === "number" ? update.basePosition : update.position;
      const age = typeof update.timelineAge === "number" ? update.timelineAge : 0;
      const incomingTrackKey = `${update.title}::${update.artist}::${Math.round(update.duration)}`;

      const nextAnchorPos = update.isPlaying
        ? basePos + age * update.playbackRate
        : basePos;
      const clamped = update.duration > 0 ? Math.min(update.duration, Math.max(0, nextAnchorPos)) : Math.max(0, nextAnchorPos);
      anchorRef.current = {
        anchorPos: clamped,
        timestamp: now,
        lastBasePos: basePos,
        lastIsPlaying: update.isPlaying,
        lastTrackKey: incomingTrackKey,
      };
      setDisplayPosition(clamped);
    } else {
      anchorRef.current = {
        anchorPos: 0,
        timestamp: performance.now(),
        lastBasePos: -1,
        lastIsPlaying: false,
        lastTrackKey: "",
      };
      setDisplayPosition(0);
    }
  }, []);

  useEffect(() => {
    const glyphApi = window.glyph;
    if (!glyphApi) {
      return;
    }

    let isDisposed = false;

    glyphApi
      .getOverlayLocked()
      .then((locked) => {
        if (!isDisposed) {
          setIsLocked(Boolean(locked));
        }
      })
      .catch(() => {
        // Ignore initial sync failure if window closes during mount.
      });

    glyphApi
      .getDockState()
      .then((docked) => {
        if (!isDisposed) {
          setIsDocked(Boolean(docked));
        }
      })
      .catch(() => {
        // Ignore initial sync failure if window closes during mount.
      });

    glyphApi
      .getMediaState()
      .then((initialMedia) => {
        if (!isDisposed && initialMedia) {
          applyMediaUpdate(initialMedia);
        }
      })
      .catch(() => {
        // Ignore initial sync failure if window closes during mount.
      });

    const unsubscribeLock = glyphApi.onOverlayLockChanged((locked) => {
      if (!isDisposed) {
        setIsLocked(Boolean(locked));
      }
    });

    const unsubscribeDock = glyphApi.onDockStateChanged((docked) => {
      if (!isDisposed) {
        setIsDocked(Boolean(docked));
      }
    });

    const unsubscribeMedia = glyphApi.onMediaUpdate((update) => {
      if (!isDisposed && update) {
        applyMediaUpdate(update);
      }
    });

    const unsubscribeReplayIntro = glyphApi.onReplayIntro(() => {
      if (!isDisposed) {
        startReplayIntro();
      }
    });

    return () => {
      isDisposed = true;
      unsubscribeLock();
      unsubscribeDock();
      unsubscribeMedia();
      unsubscribeReplayIntro();
    };
  }, [applyMediaUpdate, startReplayIntro]);

  const effectiveSpeed = media.active ? media.playbackRate : 1.0;

  // Sub-second interpolation scaled by active playback speed between 500ms SMTC polls.
  useEffect(() => {
    if (!media.active) {
      return;
    }

    const updateNow = () => {
      setDisplayPosition(
        computeCurrentDisplayPosition(effectiveSpeed, media.duration, media.isPlaying),
      );
    };

    updateNow();
    if (!media.isPlaying) {
      return;
    }

    const timer = window.setInterval(updateNow, 100);

    return () => window.clearInterval(timer);
  }, [
    media.active,
    media.active ? media.isPlaying : false,
    media.active ? media.duration : 0,
    effectiveSpeed,
    computeCurrentDisplayPosition,
  ]);

  const songIdentity = media.active ? `${media.title}::${media.artist}` : null;
  const trackKey = media.active
    ? `${media.title}::${media.artist}::${Math.round(media.duration)}`
    : null;

  useEffect(() => {
    if (songIdentity && songIdentity !== lastActiveSongRef.current) {
      lastActiveSongRef.current = songIdentity;
      setOffset(0);
    }
  }, [songIdentity]);

  useEffect(() => {
    if (!media.active || !trackKey) {
      setLyricsState({ status: "idle" });
      return;
    }

    const glyphApi = window.glyph;
    if (!glyphApi) {
      return;
    }

    let cancelled = false;
    setLyricsState({ status: "loading" });

    glyphApi
      .fetchLyrics({
        title: media.title,
        artist: media.artist,
        album: media.album,
        duration: media.duration,
      })
      .then((result) => {
        if (!cancelled) {
          setLyricsState(result);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLyricsState({
            status: "error",
            message: err instanceof Error ? err.message : "Failed to fetch lyrics",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [trackKey]);

  const activeScript: LyricScript | null = useMemo(() => {
    if (lyricsState.status !== "synced") {
      return null;
    }
    if (scriptPreference && lyricsState.variants[scriptPreference]) {
      return scriptPreference;
    }
    return lyricsState.defaultScript;
  }, [lyricsState, scriptPreference]);

  const activeSyncedLines = useMemo(() => {
    if (lyricsState.status !== "synced") {
      return [];
    }
    if (activeScript && lyricsState.variants[activeScript]) {
      return lyricsState.variants[activeScript].lines;
    }
    return lyricsState.lines;
  }, [lyricsState, activeScript]);

  const hasBothScripts =
    lyricsState.status === "synced" &&
    Boolean(lyricsState.variants.devanagari && lyricsState.variants.romanized);

  const activeLyricIndex = useMemo(() => {
    if (lyricsState.status !== "synced" || activeSyncedLines.length === 0) {
      return -1;
    }
    const effectiveTime = Math.max(0, displayPosition + offset);
    return findActiveLyricIndex(activeSyncedLines, effectiveTime);
  }, [lyricsState.status, activeSyncedLines, displayPosition, offset]);

  const nudgeOffset = (delta: number) => {
    setOffset((prev) => Math.round((prev + delta) * 10) / 10);
  };

  const stepPlaybackSpeed = (direction: -1 | 1) => {
    if (!media.active || !media.canChangeRate) {
      return;
    }
    let closestIdx = 0;
    let minDiff = Infinity;
    SPEED_STEPS.forEach((step, idx) => {
      const diff = Math.abs(step - effectiveSpeed);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = idx;
      }
    });
    const nextIdx = Math.max(0, Math.min(SPEED_STEPS.length - 1, closestIdx + direction));
    void window.glyph?.sendControl("playback-rate", SPEED_STEPS[nextIdx]);
  };

  const resetPlaybackSpeed = () => {
    if (!media.active || !media.canChangeRate) {
      return;
    }
    void window.glyph?.sendControl("playback-rate", 1.0);
  };

  const handleSeekClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!media.active || !media.canSeek || media.duration <= 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const targetSeconds = ratio * media.duration;
    anchorRef.current = {
      ...anchorRef.current,
      anchorPos: targetSeconds,
      timestamp: performance.now(),
    };
    setDisplayPosition(targetSeconds);
    void window.glyph?.sendControl("seek", targetSeconds);
  };

  const triggerControl = (action: ControlAction, value?: number) => {
    void window.glyph?.sendControl(action, value);
  };

  const handleToggleDock = () => {
    void window.glyph?.toggleDock();
  };

  const progressPercent =
    media.active && media.duration > 0
      ? Math.min(100, Math.max(0, (displayPosition / media.duration) * 100))
      : 0;

  const isIntroVisible = introPhase === "playing";
  const canRemoteChangeRate = media.active && media.canChangeRate;
  const speedTooltip = canRemoteChangeRate
    ? "Playback speed"
    : "Speed locked: Chrome/browser disables remote playback rate via Windows SMTC";
  const hasOffset = Math.abs(offset) >= 0.05;
  const shiftedLyricSeconds = Math.max(0, displayPosition + offset);

  return (
    <main
      className={[
        "relative flex h-full w-full flex-col overflow-hidden",
        "bg-black/85 backdrop-blur-md text-zinc-100 transition-all duration-300 ease-out",
        isDocked
          ? "rounded-t-none rounded-b-2xl border-x border-b border-t-0 border-emerald-500/25"
          : "rounded-2xl border border-emerald-500/20",
        isLocked ? "pointer-events-none" : "",
      ].join(" ")}
    >
      {/* Subtle emerald top edge sheen */}
      <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-emerald-400/35 to-transparent" />

      {/* Live HUD shell (0.25s fast fade-in when intro already seen; 0.4s cross-fade after intro) */}
      <div
        aria-hidden={isIntroVisible}
        className={[
          "flex h-full w-full flex-col overflow-hidden transition-all duration-400 ease-out",
          introSeenOnMount && introRunId === 0 ? "animate-hud-fade-in" : "",
          isIntroVisible ? "pointer-events-none opacity-0 scale-[0.985]" : "opacity-100 scale-100",
        ].join(" ")}
      >
        {/* Top bar — stays draggable when floating & unlocked, pins at top when docked */}
        <header
          aria-hidden={isLocked || isIntroVisible}
          className={[
            "relative z-20 flex shrink-0 items-center justify-between px-4 overflow-hidden transition-all duration-300 ease-out",
            isLocked
              ? "app-no-drag h-0 pt-0 opacity-0 border-b-0 pointer-events-none"
              : isDocked
                ? "app-no-drag h-8 pt-1 opacity-100 border-b border-emerald-500/15"
                : "app-drag-region h-8 pt-1 opacity-100 border-b border-emerald-500/10",
          ].join(" ")}
        >
          <div className="flex items-center gap-2">
            <div className="pointer-events-none flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/90 shadow-[0_0_8px_rgba(52,211,153,0.75)]" />
              <span className="text-[10px] font-semibold uppercase tracking-[0.22em] text-zinc-400">
                Glyph
              </span>
            </div>

            <button
              type="button"
              tabIndex={isLocked || isIntroVisible ? -1 : 0}
              onClick={handleToggleDock}
              title={isDocked ? "Undock back to floating overlay" : "Dock to top of screen"}
              aria-label={isDocked ? "Undock overlay" : "Dock overlay to top"}
              className={[
                "app-no-drag flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-medium transition-colors",
                isDocked
                  ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                  : "border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:border-emerald-500/30 hover:text-zinc-200",
              ].join(" ")}
            >
              <svg viewBox="0 0 16 16" fill="currentColor" className="h-2.5 w-2.5">
                <path d="M2.5 2.25A.75.75 0 0 1 3.25 1.5h9.5a.75.75 0 0 1 0 1.5h-9.5a.75.75 0 0 1-.75-.75ZM8 4.75a.75.75 0 0 1 .53.22l2.75 2.75a.75.75 0 1 1-1.06 1.06L8.75 7.31v5.94a.75.75 0 0 1-1.5 0V7.31L5.78 8.78a.75.75 0 0 1-1.06-1.06l2.75-2.75A.75.75 0 0 1 8 4.75Z" />
              </svg>
              <span>{isDocked ? "Docked" : "Dock"}</span>
            </button>
          </div>

          {!isDocked && <div className="pointer-events-none h-1 w-8 rounded-full bg-zinc-600/60" />}

          {/* Lyric sync timing offset nudge controls */}
          <div
            title="Shift lyric sync timing (does not change audio speed)"
            className="app-no-drag flex items-center gap-1"
          >
            <span className="text-[9px] font-medium uppercase tracking-wider text-zinc-500 mr-0.5">
              Sync
            </span>
            <button
              type="button"
              tabIndex={isLocked || isIntroVisible ? -1 : 0}
              onClick={() => nudgeOffset(-OFFSET_STEP_SECONDS)}
              title="Delay lyrics by 0.5s"
              className="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              -0.5s
            </button>
            <button
              type="button"
              tabIndex={isLocked || isIntroVisible ? -1 : 0}
              onClick={() => setOffset(0)}
              title="Reset lyric sync offset to 0.0s"
              className={[
                "cursor-pointer rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums transition-colors",
                Math.abs(offset) >= 0.05
                  ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                  : "bg-white/[0.06] text-zinc-400 hover:bg-white/10 hover:text-zinc-200",
              ].join(" ")}
            >
              {formatOffset(offset)}
            </button>
            <button
              type="button"
              tabIndex={isLocked || isIntroVisible ? -1 : 0}
              onClick={() => nudgeOffset(OFFSET_STEP_SECONDS)}
              title="Advance lyrics by 0.5s"
              className="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              +0.5s
            </button>
          </div>
        </header>

        {/* Main lyric / idle view + bottom controls */}
        <div className="relative flex flex-1 flex-col overflow-hidden">
          {media.active ? (
            <>
              {/* Compact now-playing track header */}
              <section
                aria-label="Now playing"
                className="shrink-0 border-b border-white/[0.06] px-5 pt-1.5 pb-1.5"
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={[
                        "h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-300",
                        media.isPlaying
                          ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                          : "bg-zinc-500",
                      ].join(" ")}
                    />
                    <h1 className="truncate text-[12.5px] font-semibold leading-tight text-white">
                      {media.title || "Unknown Track"}
                    </h1>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {hasBothScripts && (
                      <div
                        className="app-no-drag flex items-center rounded-full border border-emerald-500/25 bg-white/[0.04] p-0.5 text-[9.5px] font-medium"
                        role="group"
                        aria-label="Lyric script toggle"
                      >
                      <button
                        type="button"
                        tabIndex={isLocked || isIntroVisible ? -1 : 0}
                        onClick={() => setScriptPreference("devanagari")}
                        className={[
                          "cursor-pointer rounded-full px-1.5 py-0.5 leading-none transition-colors",
                          activeScript === "devanagari"
                            ? "bg-emerald-500/25 text-emerald-300"
                            : "text-zinc-400 hover:text-zinc-200",
                        ].join(" ")}
                      >
                        हिं
                      </button>
                      <button
                        type="button"
                        tabIndex={isLocked || isIntroVisible ? -1 : 0}
                        onClick={() => setScriptPreference("romanized")}
                          className={[
                            "cursor-pointer rounded-full px-1.5 py-0.5 leading-none transition-colors",
                            activeScript === "romanized"
                              ? "bg-emerald-500/25 text-emerald-300"
                              : "text-zinc-400 hover:text-zinc-200",
                          ].join(" ")}
                        >
                          EN
                        </button>
                      </div>
                    )}

                    <span className="font-mono text-[10.5px] tabular-nums text-zinc-400">
                      {formatTime(displayPosition)}
                      {hasOffset && (
                        <span
                          title="Active lyric match time after Sync offset"
                          className="ml-1 text-emerald-300/90"
                        >
                          (→ {formatTime(shiftedLyricSeconds)})
                        </span>
                      )}{" "}
                      / {formatTime(media.duration)}
                    </span>
                  </div>
                </div>

                <p className="mt-0.5 truncate pl-3.5 text-[10.5px] leading-tight text-zinc-400/80">
                  {media.artist || "Unknown Artist"}
                </p>

                <div
                  role={media.canSeek ? "slider" : undefined}
                  aria-label={media.canSeek ? "Seek track position" : undefined}
                  aria-valuemin={0}
                  aria-valuemax={Math.round(media.duration)}
                  aria-valuenow={Math.round(displayPosition)}
                  onClick={handleSeekClick}
                  title={media.canSeek ? "Click to seek track" : undefined}
                  className={[
                    "app-no-drag mt-1.5 w-full py-0.5",
                    media.canSeek && media.duration > 0 ? "cursor-pointer group" : "",
                  ].join(" ")}
                >
                  <div className="h-1 w-full overflow-hidden rounded-full bg-white/10 transition-all group-hover:h-1.5">
                    <div
                      className="h-full rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)] transition-[width] duration-150 ease-linear"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              </section>

              {/* Lyrics stage */}
              <section
                aria-label="Lyrics"
                className="flex flex-1 flex-col justify-center overflow-hidden px-5 py-0.5"
              >
                {lyricsState.status === "synced" && (
                  <div className="relative h-[84px] overflow-hidden">
                    <div
                      className="transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
                      style={{
                        transform: `translateY(${-activeLyricIndex * LYRIC_ROW_HEIGHT}px)`,
                      }}
                    >
                      {/* Virtual intro row before first timestamp */}
                      <div
                        style={{ height: `${LYRIC_ROW_HEIGHT}px` }}
                        className={[
                          "flex items-center gap-2.5 transition-all duration-500 ease-out",
                          activeLyricIndex === -1 ? "opacity-80" : "opacity-0",
                        ].join(" ")}
                      >
                        <span className="h-1.5 w-1 shrink-0 rounded-full bg-emerald-400/60" />
                        <p className="font-lyrics lyric-line-ellipsis text-[13px] font-medium leading-relaxed tracking-widest text-emerald-300/75">
                          ♪  •  •  •
                        </p>
                      </div>

                      {activeSyncedLines.map((line, index) => {
                        const distance = index - activeLyricIndex;
                        const isActive = distance === 0;
                        const isPrev = distance === -1;
                        const isNext = distance === 1;
                        const isVisible = isActive || isPrev || isNext;

                        return (
                          <div
                            key={`${activeScript}-${line.time}-${index}`}
                            style={{ height: `${LYRIC_ROW_HEIGHT}px` }}
                            className={[
                              "flex items-center gap-2.5 transition-all duration-500 ease-out",
                              isVisible ? "opacity-100" : "opacity-0",
                            ].join(" ")}
                          >
                            <span
                              className={[
                                "shrink-0 rounded-full transition-all duration-500 ease-out",
                                isActive
                                  ? "h-4 w-1 bg-emerald-400 opacity-100 shadow-[0_0_10px_rgba(52,211,153,0.85)]"
                                  : "h-1.5 w-1 bg-emerald-500/25 opacity-45",
                              ].join(" ")}
                            />
                            <p
                              className={[
                                "font-lyrics lyric-line-ellipsis origin-left leading-relaxed transition-all duration-500 ease-out",
                                isActive
                                  ? "text-[14px] font-semibold tracking-[-0.01em] text-white opacity-100 scale-[1.01] drop-shadow-[0_0_12px_rgba(16,185,129,0.32)]"
                                  : isPrev
                                    ? "text-[12.5px] font-normal text-zinc-400/50 opacity-60 scale-100"
                                    : "text-[12.5px] font-normal text-zinc-300/65 opacity-75 scale-100",
                              ].join(" ")}
                            >
                              {line.text}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {lyricsState.status === "plain" && (
                  <div className="app-no-drag lyrics-scroll flex h-[84px] flex-col gap-1 overflow-y-auto pr-1">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-emerald-400/70">
                      Plain lyrics (unsynced)
                    </span>
                    {lyricsState.lines.map((line, idx) => (
                      <p key={idx} className="font-lyrics text-[12.5px] leading-relaxed text-zinc-300/85">
                        {line}
                      </p>
                    ))}
                  </div>
                )}

                {lyricsState.status === "loading" && (
                  <div className="flex items-center justify-center gap-2 text-zinc-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400/80" />
                    <p className="text-[12.5px]">Searching LRCLIB...</p>
                  </div>
                )}

                {lyricsState.status === "instrumental" && (
                  <p className="text-center text-[13px] font-medium text-emerald-300/80">
                    ♪ Instrumental track
                  </p>
                )}

                {lyricsState.status === "not-found" && (
                  <p className="text-center text-[12.5px] text-zinc-500">
                    No synced lyrics found for this track
                  </p>
                )}

                {lyricsState.status === "error" && (
                  <p className="text-center text-[12px] text-zinc-500">
                    Unable to reach LRCLIB right now
                  </p>
                )}
              </section>
            </>
          ) : (
            /* Subtle idle state when no SMTC media session is active */
            <section
              aria-label="Idle"
              className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
            >
              <div className="flex items-center gap-2.5">
                <span className="h-2 w-2 rounded-full bg-emerald-400/70 animate-pulse shadow-[0_0_10px_rgba(52,211,153,0.55)]" />
                <p className="text-[14px] font-medium tracking-[-0.01em] text-zinc-300">
                  Waiting for music...
                </p>
              </div>
              <p className="text-[11px] text-zinc-500">
                Play audio in any Windows media player or browser
              </p>
            </section>
          )}

          {/* Floating dark glass bottom control dock — hides smoothly when overlay is locked */}
          <footer
            aria-hidden={isLocked || isIntroVisible}
            className={[
              "flex shrink-0 items-center justify-between overflow-hidden transition-all duration-300 ease-out",
              isLocked
                ? "app-no-drag mx-3 mb-0 h-0 px-2.5 opacity-0 border-0 shadow-none pointer-events-none"
                : "mx-3 mb-1.5 h-8 px-2.5 bg-zinc-950/85 border border-emerald-400/25 rounded-xl shadow-[0_0_24px_rgba(16,185,129,0.16)] opacity-100",
            ].join(" ")}
          >
            {/* Miniature 3-bar equalizer + SMTC Playback controls */}
            <div className="app-no-drag flex items-center gap-1.5">
              {/* Miniature 3-bar emerald/teal equalizer */}
              <div
                aria-label={media.active && media.isPlaying ? "Audio playing" : "Audio paused"}
                className="flex h-3.5 items-end gap-[2px] px-1"
              >
                <span
                  className={[
                    "eq-bar h-3.5 w-[2.5px] rounded-full bg-gradient-to-t from-emerald-500 to-emerald-300",
                    media.active && media.isPlaying ? "eq-bar-playing-1" : "eq-bar-idle",
                  ].join(" ")}
                />
                <span
                  className={[
                    "eq-bar h-3.5 w-[2.5px] rounded-full bg-gradient-to-t from-emerald-400 to-teal-300",
                    media.active && media.isPlaying ? "eq-bar-playing-2" : "eq-bar-idle",
                  ].join(" ")}
                />
                <span
                  className={[
                    "eq-bar h-3.5 w-[2.5px] rounded-full bg-gradient-to-t from-teal-500 to-emerald-300",
                    media.active && media.isPlaying ? "eq-bar-playing-3" : "eq-bar-idle",
                  ].join(" ")}
                />
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  tabIndex={isLocked || isIntroVisible ? -1 : 0}
                  onClick={() => triggerControl("previous")}
                  title="Previous track"
                  aria-label="Previous track"
                  className="cursor-pointer rounded-lg p-1 text-zinc-400 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_12px_rgba(16,185,129,0.22)] active:scale-95"
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5">
                    <path d="M3.5 3a.75.75 0 0 1 .75.75v8.5a.75.75 0 0 1-1.5 0v-8.5A.75.75 0 0 1 3.5 3Zm9.22.97a.75.75 0 0 1 .28.58v6.9a.75.75 0 0 1-1.18.61L6.68 8.61a.75.75 0 0 1 0-1.22l5.14-3.45a.75.75 0 0 1 .9.03Z" />
                  </svg>
                </button>

                <button
                  type="button"
                  tabIndex={isLocked || isIntroVisible ? -1 : 0}
                  onClick={() => triggerControl("play-pause")}
                  title={media.active && media.isPlaying ? "Pause" : "Play"}
                  aria-label={media.active && media.isPlaying ? "Pause" : "Play"}
                  className={[
                    "cursor-pointer rounded-lg border px-2 py-1 transition-all active:scale-95",
                    media.active && media.isPlaying
                      ? "bg-gradient-to-r from-emerald-500/25 to-teal-400/20 border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_14px_rgba(16,185,129,0.28)]"
                      : "border-transparent text-zinc-200 hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_12px_rgba(16,185,129,0.22)]",
                  ].join(" ")}
                >
                  {media.active && media.isPlaying ? (
                    <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5">
                      <path d="M4.5 3A1.5 1.5 0 0 1 6 4.5v7A1.5 1.5 0 0 1 4.5 13 1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3Zm7 0A1.5 1.5 0 0 1 13 4.5v7a1.5 1.5 0 0 1-1.5 1.5A1.5 1.5 0 0 1 10 11.5v-7A1.5 1.5 0 0 1 11.5 3Z" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5">
                      <path d="M4.22 3.16a.75.75 0 0 1 .78.04l7.5 4.8a.75.75 0 0 1 0 1.26l-7.5 4.8A.75.75 0 0 1 3.85 13.4V3.8a.75.75 0 0 1 .37-.64Z" />
                    </svg>
                  )}
                </button>

                <button
                  type="button"
                  tabIndex={isLocked || isIntroVisible ? -1 : 0}
                  onClick={() => triggerControl("next")}
                  title="Next track"
                  aria-label="Next track"
                  className="cursor-pointer rounded-lg p-1 text-zinc-400 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_12px_rgba(16,185,129,0.22)] active:scale-95"
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5">
                    <path d="M12.5 3a.75.75 0 0 1 .75.75v8.5a.75.75 0 0 1-1.5 0v-8.5A.75.75 0 0 1 12.5 3ZM3.28 3.97a.75.75 0 0 1 .9-.03l5.14 3.45a.75.75 0 0 1 0 1.22l-5.14 3.45A.75.75 0 0 1 3 11.45v-6.9a.75.75 0 0 1 .28-.58Z" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Playback speed pill — shows interactive stepper when player supports SMTC rate control, otherwise read-only lock badge */}
            {canRemoteChangeRate ? (
              <div
                title={speedTooltip}
                className="app-no-drag flex items-center gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-1.5 py-0.5"
              >
                <button
                  type="button"
                  tabIndex={isLocked || isIntroVisible ? -1 : 0}
                  onClick={() => stepPlaybackSpeed(-1)}
                  title="Decrease playback speed"
                  aria-label="Decrease playback speed"
                  className="cursor-pointer rounded px-1 py-0.5 font-mono text-[10px] text-zinc-400 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 active:scale-95"
                >
                  −
                </button>
                <button
                  type="button"
                  tabIndex={isLocked || isIntroVisible ? -1 : 0}
                  onClick={resetPlaybackSpeed}
                  title="Reset speed to 1.0x"
                  aria-label="Reset playback speed"
                  className={[
                    "cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-all hover:scale-105",
                    Math.abs(effectiveSpeed - 1.0) >= 0.05
                      ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                      : "text-zinc-300 hover:bg-emerald-500/20 hover:text-emerald-300",
                  ].join(" ")}
                >
                  {formatSpeed(effectiveSpeed)}
                </button>
                <button
                  type="button"
                  tabIndex={isLocked || isIntroVisible ? -1 : 0}
                  onClick={() => stepPlaybackSpeed(1)}
                  title="Increase playback speed"
                  aria-label="Increase playback speed"
                  className="cursor-pointer rounded px-1 py-0.5 font-mono text-[10px] text-zinc-400 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 active:scale-95"
                >
                  +
                </button>
              </div>
            ) : (
              <button
                type="button"
                tabIndex={isLocked || isIntroVisible ? -1 : 0}
                onClick={handleLockedSpeedClick}
                title={speedTooltip}
                aria-label="Playback speed locked by browser or player"
                className="app-no-drag flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2 py-0.5 font-mono text-[10px] text-zinc-400 transition-all hover:border-emerald-400/25 hover:bg-white/[0.05] hover:text-zinc-300"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="h-2.5 w-2.5 opacity-70">
                  <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2h.75c.69 0 1.25.56 1.25 1.25v4.5c0 .69-.56 1.25-1.25 1.25h-6.5C4.06 14 3.5 13.44 3.5 12.75v-4.5C3.5 7.56 4.06 7 4.75 7h.75Zm1.5 0h2V5a1 1 0 1 0-2 0v2Z" />
                </svg>
                <span>{speedLockedNotice ? "Browser locks speed" : formatSpeed(effectiveSpeed)}</span>
              </button>
            )}

            {/* System volume rocker & mute */}
            <div className="app-no-drag flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.03] px-1 py-0.5">
              <button
                type="button"
                tabIndex={isLocked || isIntroVisible ? -1 : 0}
                onClick={() => triggerControl("volume-down")}
                title="Volume down"
                aria-label="Volume down"
                className="cursor-pointer rounded-md px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_12px_rgba(16,185,129,0.22)] active:scale-95"
              >
                −
              </button>

              <button
                type="button"
                tabIndex={isLocked || isIntroVisible ? -1 : 0}
                onClick={() => triggerControl("mute")}
                title="Toggle system mute"
                aria-label="Toggle system mute"
                className="cursor-pointer rounded-md p-0.5 text-zinc-300 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_12px_rgba(16,185,129,0.22)] active:scale-95"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5">
                  <path d="M7.56 2.72a.75.75 0 0 1 .94.58v9.4a.75.75 0 0 1-1.26.55L4.54 10.75H2.75A1.25 1.25 0 0 1 1.5 9.5v-3A1.25 1.25 0 0 1 2.75 5.25h1.79l2.7-2.5a.75.75 0 0 1 .32-.03Zm3.08 2.47a.75.75 0 0 1 1.06 0 4 4 0 0 1 0 5.62.75.75 0 1 1-1.06-1.06 2.5 2.5 0 0 0 0-3.5.75.75 0 0 1 0-1.06Z" />
                </svg>
              </button>

              <button
                type="button"
                tabIndex={isLocked || isIntroVisible ? -1 : 0}
                onClick={() => triggerControl("volume-up")}
                title="Volume up"
                aria-label="Volume up"
                className="cursor-pointer rounded-md px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 transition-all hover:bg-emerald-500/20 hover:text-emerald-300 hover:scale-105 hover:shadow-[0_0_12px_rgba(16,185,129,0.22)] active:scale-95"
              >
                +
              </button>
            </div>
          </footer>
        </div>
      </div>

      {/* First-time / replayed full-bleed video intro overlay */}
      {introPhase !== "done" && (
        <div
          aria-label="Glyph startup intro video"
          className={[
            "absolute inset-0 z-30 overflow-hidden bg-black transition-opacity duration-400 ease-out",
            isDocked ? "rounded-t-none rounded-b-2xl" : "rounded-2xl",
            !isLocked && !isDocked ? "app-drag-region" : "",
            introPhase === "fading" ? "pointer-events-none opacity-0" : "opacity-100",
          ].join(" ")}
        >
          {!isVideoReady && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-black">
              <div className="h-20 w-44 rounded-full bg-emerald-500/20 blur-2xl animate-pulse" />
              <span className="relative text-sm font-bold tracking-[0.28em] text-emerald-300/90 drop-shadow-[0_0_12px_rgba(16,185,129,0.55)]">
                GLYPH
              </span>
            </div>
          )}

          <video
            key={introRunId}
            ref={videoRef}
            src="./intro.mp4"
            autoPlay
            playsInline
            preload="metadata"
            onLoadedData={() => setIsVideoReady(true)}
            onPlaying={() => setIsVideoReady(true)}
            onEnded={finishIntro}
            onError={() => dismissIntro(false)}
            className={[
              "relative h-full w-full object-cover transition-opacity duration-200 ease-out",
              isVideoReady ? "opacity-100" : "opacity-0",
              isDocked ? "rounded-t-none rounded-b-2xl" : "rounded-2xl",
            ].join(" ")}
          />

          {!isLocked && (
            <button
              type="button"
              onClick={finishIntro}
              title="Skip intro (Esc or Space)"
              aria-label="Skip intro"
              className="app-no-drag absolute right-3 bottom-2.5 z-10 cursor-pointer rounded-full border border-emerald-400/30 bg-black/65 px-2.5 py-1 text-[10px] font-medium tracking-wider text-zinc-200 backdrop-blur-md transition-all hover:scale-105 hover:border-emerald-400/60 hover:bg-emerald-500/20 hover:text-emerald-200 hover:shadow-[0_0_12px_rgba(16,185,129,0.25)] active:scale-95"
            >
              Skip
            </button>
          )}
        </div>
      )}
    </main>
  );
}
