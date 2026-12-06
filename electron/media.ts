import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";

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

export interface MediaWatcherController {
  sendControl: (action: ControlAction, value?: number) => boolean;
  stop: () => void;
}

const VALID_CONTROL_ACTIONS = new Set<ControlAction>([
  "play-pause",
  "previous",
  "next",
  "volume-up",
  "volume-down",
  "mute",
  "playback-rate",
  "seek",
]);

const WINRT_PREAMBLE = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionTimelineProperties, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackInfo, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`1" + `'
})[0]

function Await-WinRT($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

function Resolve-TargetSession($currentManager) {
  if ($null -eq $currentManager) {
    return $null
  }
  $selfPattern = 'com\.visualizestudios\.glyph|electron\.exe'
  $session = $currentManager.GetCurrentSession()
  if ($null -ne $session -and $session.SourceAppUserModelId -match $selfPattern) {
    $session = $null
  }
  $playingStatus = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing
  $currentIsPlaying = ($null -ne $session) -and ($session.GetPlaybackInfo().PlaybackStatus -eq $playingStatus)
  if (-not $currentIsPlaying) {
    $sessions = $currentManager.GetSessions()
    if ($null -ne $sessions -and $sessions.Count -gt 0) {
      foreach ($candidate in $sessions) {
        if ($null -ne $candidate -and ($candidate.SourceAppUserModelId -notmatch $selfPattern) -and ($candidate.GetPlaybackInfo().PlaybackStatus -eq $playingStatus)) {
          return $candidate
        }
      }
      if ($null -eq $session) {
        foreach ($candidate in $sessions) {
          if ($null -ne $candidate -and ($candidate.SourceAppUserModelId -notmatch $selfPattern)) {
            return $candidate
          }
        }
      }
    }
  }
  return $session
}
`;

const SMTC_POLL_SCRIPT =
  WINRT_PREAMBLE +
  String.raw`
$manager = $null

while ($true) {
  try {
    if ($null -eq $manager) {
      $manager = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }

    $session = Resolve-TargetSession $manager

    if ($null -eq $session) {
      [Console]::WriteLine('{"active":false}')
    } else {
      $props = Await-WinRT ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $timeline = $session.GetTimelineProperties()
      $playback = $session.GetPlaybackInfo()

      $title = if ($null -ne $props -and $null -ne $props.Title) { [string]$props.Title } else { "" }
      $artist = if ($null -ne $props -and $null -ne $props.Artist) { [string]$props.Artist } else { "" }
      $album = if ($null -ne $props -and $null -ne $props.AlbumTitle) { [string]$props.AlbumTitle } else { "" }
      $isPlaying = ($null -ne $playback) -and ($playback.PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing)

      $playbackRate = 1.0
      if ($null -ne $playback -and $null -ne $playback.PlaybackRate -and $playback.PlaybackRate -gt 0) {
        $playbackRate = [double]$playback.PlaybackRate
      }
      $canChangeRate = ($null -ne $playback -and $null -ne $playback.Controls) -and [bool]$playback.Controls.IsPlaybackRateEnabled
      $canSeek = ($null -ne $playback -and $null -ne $playback.Controls) -and [bool]$playback.Controls.IsPlaybackPositionEnabled

      $duration = 0.0
      $basePosition = 0.0
      $timelineAge = 0.0
      $position = 0.0
      if ($null -ne $timeline) {
        $startSec = $timeline.StartTime.TotalSeconds
        $endSec = $timeline.EndTime.TotalSeconds
        $duration = [Math]::Max(0.0, $endSec - $startSec)
        $basePosition = [Math]::Max(0.0, $timeline.Position.TotalSeconds - $startSec)
        $position = $basePosition

        if ($isPlaying -and $timeline.LastUpdatedTime.Year -ge 2000) {
          $elapsed = ([DateTimeOffset]::UtcNow - $timeline.LastUpdatedTime).TotalSeconds
          if ($elapsed -gt 0 -and $elapsed -lt 86400) {
            $timelineAge = $elapsed
            $position += ($elapsed * $playbackRate)
          }
        }

        if ($duration -gt 0 -and $position -gt $duration) {
          $position = $duration
        }
      }

      if ([string]::IsNullOrWhiteSpace($title) -and [string]::IsNullOrWhiteSpace($artist) -and -not $isPlaying -and $duration -le 0) {
        [Console]::WriteLine('{"active":false}')
      } else {
        $payload = [ordered]@{
          active = $true
          title = $title
          artist = $artist
          album = $album
          isPlaying = [bool]$isPlaying
          position = [Math]::Round($position, 2)
          basePosition = [Math]::Round($basePosition, 2)
          timelineAge = [Math]::Round($timelineAge, 2)
          duration = [Math]::Round($duration, 2)
          playbackRate = [Math]::Round($playbackRate, 2)
          canChangeRate = [bool]$canChangeRate
          canSeek = [bool]$canSeek
        }
        [Console]::WriteLine(($payload | ConvertTo-Json -Compress))
      }
    }
  } catch {
    $manager = $null
    [Console]::WriteLine('{"active":false}')
  }

  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 500
}
`;

const SMTC_CONTROL_SCRIPT =
  WINRT_PREAMBLE +
  String.raw`
$coreAudioDef = @'
using System;
using System.Runtime.InteropServices;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGlyphAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
    int GetVolumeStepInfo(out uint pnStep, out uint pnStepCount);
    int VolumeStepUp(Guid pguidEventContext);
    int VolumeStepDown(Guid pguidEventContext);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGlyphMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGlyphMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IGlyphMMDevice ppEndpoint);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class GlyphMMDeviceEnumerator {}

public static class GlyphSystemAudio {
    private static IGlyphAudioEndpointVolume GetEndpoint() {
        var enumerator = (IGlyphMMDeviceEnumerator)(new GlyphMMDeviceEnumerator());
        IGlyphMMDevice dev;
        enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
        var iid = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        object epvObj;
        dev.Activate(ref iid, 23, IntPtr.Zero, out epvObj);
        return (IGlyphAudioEndpointVolume)epvObj;
    }

    public static void StepUp(int count) {
        var ep = GetEndpoint();
        for (int i = 0; i < count; i++) {
            ep.VolumeStepUp(Guid.Empty);
        }
    }

    public static void StepDown(int count) {
        var ep = GetEndpoint();
        for (int i = 0; i < count; i++) {
            ep.VolumeStepDown(Guid.Empty);
        }
    }

    public static void ToggleMute() {
        var ep = GetEndpoint();
        bool muted;
        ep.GetMute(out muted);
        ep.SetMute(!muted, Guid.Empty);
    }
}
'@

try {
  Add-Type -TypeDefinition $coreAudioDef | Out-Null
  $hasCoreAudio = $true
} catch {
  $hasCoreAudio = $false
}

$wshShell = New-Object -ComObject WScript.Shell
$manager = $null

while ($null -ne ($cmdLine = [Console]::In.ReadLine())) {
  try {
    $parts = $cmdLine.Split(':')
    $action = $parts[0].Trim()
    $rawArg = if ($parts.Length -gt 1) { $parts[1].Trim() } else { "1" }

    switch ($action) {
      'play-pause' {
        if ($null -eq $manager) {
          $manager = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        }
        $sess = Resolve-TargetSession $manager
        if ($null -ne $sess) {
          Await-WinRT ($sess.TryTogglePlayPauseAsync()) ([bool]) | Out-Null
        }
      }
      'previous' {
        if ($null -eq $manager) {
          $manager = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        }
        $sess = Resolve-TargetSession $manager
        if ($null -ne $sess) {
          Await-WinRT ($sess.TrySkipPreviousAsync()) ([bool]) | Out-Null
        }
      }
      'next' {
        if ($null -eq $manager) {
          $manager = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        }
        $sess = Resolve-TargetSession $manager
        if ($null -ne $sess) {
          Await-WinRT ($sess.TrySkipNextAsync()) ([bool]) | Out-Null
        }
      }
      'playback-rate' {
        $targetRate = 1.0
        if ([double]::TryParse($rawArg, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$targetRate)) {
          $clampedRate = [Math]::Max(0.25, [Math]::Min(4.0, $targetRate))
          if ($null -eq $manager) {
            $manager = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
          }
          $sess = Resolve-TargetSession $manager
          if ($null -ne $sess) {
            $pb = $sess.GetPlaybackInfo()
            if ($null -ne $pb -and $null -ne $pb.Controls -and $pb.Controls.IsPlaybackRateEnabled) {
              Await-WinRT ($sess.TryChangePlaybackRateAsync($clampedRate)) ([bool]) | Out-Null
            }
          }
        }
      }
      'seek' {
        $targetSec = 0.0
        if ([double]::TryParse($rawArg, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$targetSec)) {
          $clampedSec = [Math]::Max(0.0, $targetSec)
          if ($null -eq $manager) {
            $manager = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
          }
          $sess = Resolve-TargetSession $manager
          if ($null -ne $sess) {
            $tl = $sess.GetTimelineProperties()
            $startTicks = if ($null -ne $tl) { $tl.StartTime.Ticks } else { 0L }
            $targetTicks = [int64]($startTicks + [TimeSpan]::FromSeconds($clampedSec).Ticks)
            Await-WinRT ($sess.TryChangePlaybackPositionAsync($targetTicks)) ([bool]) | Out-Null
          }
        }
      }
      'volume-up' {
        $count = 1
        $parsedCount = 1
        if ([int]::TryParse($rawArg, [ref]$parsedCount)) {
          $count = [Math]::Max(1, [Math]::Min(10, $parsedCount))
        }
        if ($hasCoreAudio) {
          [GlyphSystemAudio]::StepUp($count)
        } else {
          for ($i = 0; $i -lt $count; $i++) { $wshShell.SendKeys([char]175) }
        }
      }
      'volume-down' {
        $count = 1
        $parsedCount = 1
        if ([int]::TryParse($rawArg, [ref]$parsedCount)) {
          $count = [Math]::Max(1, [Math]::Min(10, $parsedCount))
        }
        if ($hasCoreAudio) {
          [GlyphSystemAudio]::StepDown($count)
        } else {
          for ($i = 0; $i -lt $count; $i++) { $wshShell.SendKeys([char]174) }
        }
      }
      'mute' {
        if ($hasCoreAudio) {
          [GlyphSystemAudio]::ToggleMute()
        } else {
          $wshShell.SendKeys([char]173)
        }
      }
    }
  } catch {
    $manager = $null
  }
}
`;

function parseMediaLine(line: string): MediaUpdate | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed.active === false) {
      return { active: false };
    }
    if (parsed.active === true) {
      const rawRate = typeof parsed.playbackRate === "number" && Number.isFinite(parsed.playbackRate)
        ? parsed.playbackRate
        : 1;
      const pos =
        typeof parsed.position === "number" && Number.isFinite(parsed.position)
          ? Math.max(0, parsed.position)
          : 0;
      const basePos =
        typeof parsed.basePosition === "number" && Number.isFinite(parsed.basePosition)
          ? Math.max(0, parsed.basePosition)
          : pos;
      const age =
        typeof parsed.timelineAge === "number" && Number.isFinite(parsed.timelineAge)
          ? Math.max(0, parsed.timelineAge)
          : 0;
      return {
        active: true,
        title: typeof parsed.title === "string" ? parsed.title : "",
        artist: typeof parsed.artist === "string" ? parsed.artist : "",
        album: typeof parsed.album === "string" ? parsed.album : "",
        isPlaying: Boolean(parsed.isPlaying),
        position: pos,
        basePosition: basePos,
        timelineAge: age,
        duration:
          typeof parsed.duration === "number" && Number.isFinite(parsed.duration)
            ? Math.max(0, parsed.duration)
            : 0,
        playbackRate: rawRate > 0 ? rawRate : 1,
        canChangeRate: Boolean(parsed.canChangeRate),
        canSeek: Boolean(parsed.canSeek),
      };
    }
  } catch {
    return null;
  }

  return null;
}

function terminateChild(proc: ChildProcessWithoutNullStreams | null): void {
  if (!proc) {
    return;
  }
  proc.removeAllListeners();
  if (proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill();
    } catch {
      // Ignore errors if the process already exited during shutdown.
    }
  }
}

export function startMediaWatcher(onUpdate: (update: MediaUpdate) => void): MediaWatcherController {
  if (process.platform !== "win32") {
    onUpdate({ active: false });
    return {
      sendControl: () => false,
      stop: () => {},
    };
  }

  let isDisposed = false;
  let pollChild: ChildProcessWithoutNullStreams | null = null;
  let controlChild: ChildProcessWithoutNullStreams | null = null;
  let lineReader: readline.Interface | null = null;
  let pollRestartTimer: NodeJS.Timeout | null = null;
  let controlRestartTimer: NodeJS.Timeout | null = null;

  const cleanupPollWorker = () => {
    if (pollRestartTimer) {
      clearTimeout(pollRestartTimer);
      pollRestartTimer = null;
    }
    terminateChild(pollChild);
    pollChild = null;
    if (lineReader) {
      lineReader.removeAllListeners();
      lineReader.close();
      lineReader = null;
    }
  };

  const cleanupControlWorker = () => {
    if (controlRestartTimer) {
      clearTimeout(controlRestartTimer);
      controlRestartTimer = null;
    }
    terminateChild(controlChild);
    controlChild = null;
  };

  const spawnPollWorker = () => {
    if (isDisposed) {
      return;
    }

    const psChild = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    pollChild = psChild;

    lineReader = readline.createInterface({
      input: psChild.stdout,
      crlfDelay: Infinity,
    });

    lineReader.on("line", (line) => {
      if (isDisposed) {
        return;
      }
      const update = parseMediaLine(line);
      if (update) {
        onUpdate(update);
      }
    });

    psChild.stderr.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) {
        console.error("[SMTC]", msg);
      }
    });

    psChild.on("error", (err) => {
      console.error("[SMTC] Failed to spawn PowerShell poll worker:", err);
    });

    psChild.on("exit", () => {
      if (isDisposed) {
        return;
      }
      cleanupPollWorker();
      onUpdate({ active: false });
      pollRestartTimer = setTimeout(spawnPollWorker, 2000);
    });

    const encoded = Buffer.from(SMTC_POLL_SCRIPT, "utf8").toString("base64");
    psChild.stdin.write(
      `Invoke-Expression ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}')))\n`,
      "utf8",
    );
    psChild.stdin.end();
  };

  const spawnControlWorker = () => {
    if (isDisposed) {
      return;
    }

    const psChild = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    controlChild = psChild;

    psChild.stderr.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) {
        console.error("[SMTC-CTL]", msg);
      }
    });

    psChild.on("error", (err) => {
      console.error("[SMTC-CTL] Failed to spawn PowerShell control worker:", err);
    });

    psChild.on("exit", () => {
      if (isDisposed) {
        return;
      }
      cleanupControlWorker();
      controlRestartTimer = setTimeout(spawnControlWorker, 2000);
    });

    const encoded = Buffer.from(SMTC_CONTROL_SCRIPT, "utf8").toString("base64");
    psChild.stdin.write(
      `Invoke-Expression ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}')))\n`,
      "utf8",
    );
  };

  spawnPollWorker();
  spawnControlWorker();

  return {
    sendControl: (action, value) => {
      if (isDisposed || !VALID_CONTROL_ACTIONS.has(action)) {
        return false;
      }
      if (
        !controlChild ||
        controlChild.exitCode !== null ||
        controlChild.signalCode !== null ||
        !controlChild.stdin.writable
      ) {
        return false;
      }
      const arg =
        action === "playback-rate"
          ? typeof value === "number" && Number.isFinite(value)
            ? Math.max(0.25, Math.min(4.0, value)).toFixed(2)
            : "1.00"
          : action === "seek"
            ? typeof value === "number" && Number.isFinite(value)
              ? Math.max(0, value).toFixed(2)
              : "0.00"
            : typeof value === "number" && Number.isFinite(value)
              ? String(Math.max(1, Math.min(10, Math.round(value))))
              : "1";
      try {
        controlChild.stdin.write(`${action}:${arg}\n`, "utf8");
        return true;
      } catch {
        return false;
      }
    },
    stop: () => {
      isDisposed = true;
      cleanupPollWorker();
      cleanupControlWorker();
    },
  };
}
