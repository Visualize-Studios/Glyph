# Glyph

**A Visualize Studios Production**

Glyph is a lightweight, translucent always-on-top Windows desktop lyric overlay built with Electron, React, TypeScript, and Tailwind CSS. It connects directly to Windows' built-in System Media Transport Controls (SMTC) and fetches synchronized lyrics from LRCLIB—with zero native C++ build dependencies.

---

## Features

- **Frameless Translucent Glass Overlay** — Sleek pure-black/charcoal card (`520 × 220`, always on top) with a smooth startup splash intro and a top drag handle.
- **Windows SMTC Now-Playing Detection** — Automatically detects active media across Spotify, Chrome, Edge, YouTube, YouTube Music, and local players using Windows' native SMTC APIs.
- **English & Hindi Synced Lyrics via LRCLIB** —
  - Smart YouTube/Bollywood title & artist cleaner that strips clutter (`(Official Video)`, `Full VIDEO Song`, `Lyrical`, `4K`, `HD`, `| ...`, channel labels like `T-Series` and `VEVO`).
  - Multi-stage LRCLIB lookup with in-memory caching and fallback title search.
  - Supports both **Devanagari (`हिं`)** and **Romanized Hinglish (`EN`)** scripts with a quick header toggle pill whenever multiple versions exist, plus `Noto Sans Devanagari` / `Nirmala UI` font support.
- **Sync Offset Fine-Tuning** — Nudge lyric timing (`-0.5s` / `0.0s` / `+0.5s`) in the top bar for music videos with long intros.
- **Click-Through Lock Mode & System Tray** —
  - **Lock / Unlock Overlay**: Makes the overlay completely click-through (`setIgnoreMouseEvents`) and hides the drag and control bars so it never interrupts work or gaming.
  - **Show / Hide** and **Quit** directly from the Windows system tray icon.
- **Playback, Seek & System Volume Controls** — Control **Previous**, **Play/Pause**, **Next**, click-to-seek on the progress bar, and adjust Windows master **Volume − / Mute / Volume +** directly from the overlay footer.

---

## Download & Install (Windows x64)

1. Go to the **Releases** page on GitHub and download either:
   - **`Glyph-Setup-1.0.0.exe`** — Standard Windows NSIS installer (adds Start Menu & Desktop shortcuts).
   - **`Glyph-1.0.0-Portable.exe`** — Standalone portable executable (runs directly without installation).
2. **Windows SmartScreen Notice:** Because Glyph is an unsigned open-source release, Windows Defender SmartScreen may display *"Windows protected your PC"* on first launch. To run it, click **More info** → **Run anyway**.

---

## Local Development & Packaging

### Prerequisites
- **Node.js** (v20+ recommended) and **npm**
- **Windows 10 / 11** (for Windows SMTC and Core Audio integration)

### Commands

```powershell
# Install dependencies
npm install

# Run in development mode (Vite HMR + Electron)
npm run dev

# Build and launch locally
npm start

# Package Windows NSIS installer and Portable .exe into release/
npm run build:win
```

---

## License & Disclaimer

Released under the [MIT License](LICENSE) — Copyright © 2026 **Visualize Studios**.

Glyph is an independent open-source project and is not affiliated with, endorsed by, or connected to LRCLIB, YouTube, Spotify, Microsoft, or any third-party lyric or media services.
