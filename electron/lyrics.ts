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

interface CleanedMetadata {
  cleanTitle: string;
  cleanArtist: string;
  alternateTitle?: string;
  alternateArtist?: string;
  artistHints: string[];
  isYouTubeSource: boolean;
}

interface LrcLibRecord {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string | null;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

interface ScoredCandidate {
  record: LrcLibRecord;
  lines: SyncedLyricLine[];
  script: LyricScript;
  titleScore: number;
  totalScore: number;
}

const LRCLIB_BASE_URL = "https://lrclib.net/api";
const LRCLIB_USER_AGENT = "Glyph v0.1.0 (https://github.com/visualize-studios/glyph)";
const MAX_CACHE_ENTRIES = 200;

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

const GENERIC_CHANNEL_PATTERNS: readonly RegExp[] = [
  /t[-\s]?series/i,
  /\bvevo\b/i,
  /sony\s*music(\s*india)?/i,
  /zee\s*music(\s*company)?/i,
  /\byrf\b/i,
  /tips\s*official/i,
  /saregama(\s*music)?/i,
  /speed\s*records/i,
  /eros\s*now/i,
  /desimusicfactory/i,
  /warner\s*(music|records)/i,
  /universal\s*music/i,
  /atlantic\s*records/i,
  /monstercat/i,
  /trap\s*nation/i,
  /chill\s*nation/i,
  /\byoutube(\s*music)?\b/i,
  /microsoft\s*edge/i,
  /google\s*chrome/i,
  /\bfirefox\b/i,
  /\bspotify\b/i,
  /\bvlc\b/i,
];

const YOUTUBE_CLUTTER_HINT_REGEX =
  /\||[\(\[]\s*(?:official|full|lyrical|lyrics|4k|hd|audio|video|from)\b|\b(?:official\s+(?:music\s+)?video|full\s+video(?:\s+song)?|lyrical|4k|hd|t[-\s]?series|sony\s*music|zee\s*music|yrf)\b|vevo$/i;

const BRACKETED_CLUTTER_REGEX =
  /\s*[\(\[【][^()\[\]【】]*?\b(?:official(?:\s+(?:music|lyric|lyrics|audio))?(?:\s*(?:video|audio))?|(?:music|lyric|lyrics|lyrical)\s*video|full\s*(?:video\s*)?song|full\s*video|video\s*song|lyrical|lyrics|lyric|audio|visuali[sz]er|from\s+["'“].*?["'”]|from\s+\w+|feat\.?|ft\.?|m\/v|mv|4k|8k|uhd|hd|hq|1080p|720p|t[-\s]?series|sony\s*music(?:\s*india)?|zee\s*music|yrf)\b[^()\[\]【】]*?[\)\]】]/gi;

const BARE_CLUTTER_PATTERNS: readonly RegExp[] = [
  /\b(?:official\s+(?:music\s+|lyric\s+|lyrics\s+|audio\s+)?(?:video|audio))\b/gi,
  /\b(?:full\s+video\s+song|full\s+song|full\s+video|video\s+song|music\s+video|lyrical\s+video|lyric\s+video|lyrics\s+video)\b/gi,
  /\blyrical\b/gi,
  /\b(?:4k\s*uhd|4k|8k|uhd|1080p|720p|hd|hq)\b/gi,
  /\b(?:t[-\s]?series|sony\s*music(?:\s*india)?|zee\s*music(?:\s*company)?|yrf|tips\s*official|saregama(?:\s*music)?)\b/gi,
  /\b(?:feat\.?|ft\.?)\s+[^|\-–—]+$/gi,
];

const LRC_TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ALT_VERSION_TAG_REGEX = /\b(?:cover|slowed|reverb|lofi|lo-fi|remix|mashup|unplugged|acoustic|instrumental|karaoke|8d|sped\s*up)\b/i;

const lyricsCache = new Map<string, LyricsPayload>();
const inFlightRequests = new Map<string, Promise<LyricsPayload>>();

function normalizeCompare(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAlpha(value: string): string {
  return normalizeCompare(value).replace(/\s+/g, "");
}

function isGenericChannel(artist: string): boolean {
  const trimmed = artist.trim();
  if (!trimmed) {
    return true;
  }
  return GENERIC_CHANNEL_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function stripArtistNoise(rawArtist: string): string {
  let cleaned = rawArtist.trim().replace(/\s*-\s*Topic$/i, "");
  if (/VEVO$/i.test(cleaned)) {
    cleaned = cleaned
      .replace(/VEVO$/i, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  }
  for (const pattern of GENERIC_CHANNEL_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }
  return cleaned
    .replace(/\b(?:feat\.?|ft\.?)\b/gi, ",")
    .replace(/\s+/g, " ")
    .replace(/^[\s,|&\-–—]+|[\s,|&\-–—]+$/g, "")
    .trim();
}

function stripTitleClutter(text: string): string {
  let cleaned = text.trim();
  cleaned = cleaned.replace(BRACKETED_CLUTTER_REGEX, "");

  for (const pattern of BARE_CLUTTER_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }

  return cleaned
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—/:]+|[\s\-–—/:]+$/g, "")
    .trim();
}

function extractArtistsFromPipeSegments(segments: string[]): string[] {
  const hints: string[] = [];
  for (const segment of segments) {
    const cleanedSegment = stripTitleClutter(segment);
    if (!cleanedSegment || isGenericChannel(cleanedSegment)) {
      continue;
    }
    const parts = cleanedSegment
      .split(/[,&]|\band\b/i)
      .map((part) => stripArtistNoise(part))
      .filter((part) => part.length >= 2 && !isGenericChannel(part));
    for (const part of parts) {
      if (!hints.includes(part)) {
        hints.push(part);
      }
    }
  }
  return hints;
}

export function cleanTrackMetadata(
  rawTitle: string,
  rawArtist: string,
  album = "",
): CleanedMetadata {
  const pipeSegments = rawTitle
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  const headRaw = pipeSegments[0] ?? rawTitle.trim();
  const pipeArtists = extractArtistsFromPipeSegments(pipeSegments.slice(1));

  const cleanedHead = stripTitleClutter(headRaw);
  const strippedArtist = stripArtistNoise(rawArtist);
  const usableArtist = isGenericChannel(rawArtist) || isGenericChannel(strippedArtist) ? "" : strippedArtist;

  const isYouTubeSource =
    YOUTUBE_CLUTTER_HINT_REGEX.test(rawTitle) ||
    isGenericChannel(rawArtist) ||
    /VEVO$/i.test(rawArtist.trim()) ||
    /\s*-\s*Topic$/i.test(rawArtist.trim()) ||
    !album.trim();

  const artistHints = [
    ...(usableArtist ? [usableArtist] : []),
    ...pipeArtists.filter((hint) => normalizeAlpha(hint) !== normalizeAlpha(usableArtist)),
  ];

  // Handle "Song - Movie/Album" vs "Artist - Song" / "Song - Artist"
  const dashSplit = cleanedHead.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashSplit) {
    const left = stripTitleClutter(dashSplit[1]);
    const right = stripTitleClutter(dashSplit[2]);
    const normLeft = normalizeAlpha(left);
    const normRight = normalizeAlpha(right);
    const normArtist = normalizeAlpha(usableArtist);

    if (normArtist) {
      if (normLeft && (normLeft === normArtist || normLeft.includes(normArtist) || normArtist.includes(normLeft))) {
        return {
          cleanTitle: right || left,
          cleanArtist: left,
          artistHints,
          isYouTubeSource,
        };
      }
      if (normRight && (normRight === normArtist || normRight.includes(normArtist) || normArtist.includes(normRight))) {
        return {
          cleanTitle: left || right,
          cleanArtist: right,
          artistHints,
          isYouTubeSource,
        };
      }
      // Title likely has "<SongName> - <Movie/AlbumName>" with real artist reported in SMTC
      return {
        cleanTitle: left || cleanedHead,
        cleanArtist: usableArtist,
        alternateTitle: right,
        alternateArtist: left,
        artistHints,
        isYouTubeSource,
      };
    }

    // Channel/generic artist (e.g. T-Series, Sony Music, VEVO):
    // Prioritize Left as track (covers Bollywood "<Song> - <Movie> | <Singers>")
    // and keep Right/Left fallback in case it's Western "<Artist> - <Song>".
    const primarySinger = pipeArtists[pipeArtists.length - 1] ?? pipeArtists[0] ?? "";
    return {
      cleanTitle: left || cleanedHead,
      cleanArtist: primarySinger,
      alternateTitle: right,
      alternateArtist: left,
      artistHints,
      isYouTubeSource,
    };
  }

  return {
    cleanTitle: cleanedHead || rawTitle.trim(),
    cleanArtist: usableArtist || pipeArtists[0] || "",
    artistHints,
    isYouTubeSource,
  };
}

export function parseLrc(lrc: string): SyncedLyricLine[] {
  const lines: SyncedLyricLine[] = [];

  for (const rawLine of lrc.split(/\r?\n/)) {
    const timestamps: number[] = [];
    LRC_TIMESTAMP_REGEX.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = LRC_TIMESTAMP_REGEX.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
      if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(fraction)) {
        timestamps.push(minutes * 60 + seconds + fraction);
      }
    }

    if (timestamps.length === 0) {
      continue;
    }

    const text = rawLine.replace(LRC_TIMESTAMP_REGEX, "").trim();
    if (!text) {
      continue;
    }

    for (const time of timestamps) {
      lines.push({ time, text });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return lines;
}

function parsePlainLyrics(plain: string): string[] {
  return plain
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function computeTitleScore(recordTitle: string, cleanTitle: string): number {
  const normTarget = normalizeCompare(cleanTitle);
  const normRecord = normalizeCompare(recordTitle);
  if (!normTarget || !normRecord) {
    return 0;
  }

  if (normRecord === normTarget) {
    return 100;
  }

  // Compare base title without parenthetical/from tags, e.g. "Kesariya (From \"Brahmastra\")"
  const normRecordBase = normalizeCompare(stripTitleClutter(recordTitle.replace(/\([^)]*\)/g, "")));
  let score = 0;

  if (normRecordBase && normRecordBase === normTarget) {
    score = 85;
  } else if (normRecord.startsWith(`${normTarget} `) || normRecord.includes(normTarget)) {
    score = 65;
  } else {
    const targetTokens = normTarget.split(" ").filter(Boolean);
    const recordTokens = new Set(normRecord.split(" ").filter(Boolean));
    if (targetTokens.length > 0) {
      const hits = targetTokens.filter((t) => recordTokens.has(t)).length;
      const recall = hits / targetTokens.length;
      const precision = hits / Math.max(1, recordTokens.size);
      if (recall >= 0.8 && precision >= 0.55) {
        score = Math.round(60 * ((recall + precision) / 2));
      }
    }
  }

  if (score > 0 && ALT_VERSION_TAG_REGEX.test(recordTitle) && !ALT_VERSION_TAG_REGEX.test(cleanTitle)) {
    score -= 22;
  }

  return Math.max(0, score);
}

function scoreSyncedCandidate(
  record: LrcLibRecord,
  cleanTitle: string,
  artistHints: readonly string[],
  targetDuration: number,
): ScoredCandidate | null {
  if (!record.syncedLyrics || !record.syncedLyrics.trim()) {
    return null;
  }

  const lines = parseLrc(record.syncedLyrics);
  if (lines.length === 0) {
    return null;
  }

  const titleScore = computeTitleScore(record.trackName ?? "", cleanTitle);
  if (titleScore < 45) {
    return null;
  }

  let totalScore = titleScore;

  const normRecArtist = normalizeCompare(record.artistName ?? "");
  for (const hint of artistHints) {
    const normHint = normalizeCompare(hint);
    if (!normHint || !normRecArtist) {
      continue;
    }
    if (normRecArtist.includes(normHint) || normHint.includes(normRecArtist)) {
      totalScore += 35;
      break;
    }
  }

  if (targetDuration > 0 && typeof record.duration === "number" && record.duration > 0) {
    const diff = Math.abs(record.duration - targetDuration);
    if (diff <= 5) {
      totalScore += 25;
    } else if (diff <= 20) {
      totalScore += 12;
    } else if (diff > 90) {
      totalScore -= 45;
    }
  }

  if (lines.length >= 10) {
    totalScore += 10;
  }

  const script: LyricScript = DEVANAGARI_REGEX.test(record.syncedLyrics) ? "devanagari" : "romanized";

  return {
    record,
    lines,
    script,
    titleScore,
    totalScore,
  };
}

function buildSyncedPayloadFromCandidates(candidates: ScoredCandidate[]): LyricsPayload | null {
  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => b.totalScore - a.totalScore);
  const primary = candidates[0];
  const qualified = candidates.filter((c) => c.totalScore >= 55);
  const pool = qualified.length > 0 ? qualified : [primary];

  const bestDevanagari = pool.find((c) => c.script === "devanagari");
  const bestRomanized = pool.find((c) => c.script === "romanized");
  const variants: { devanagari?: SyncedLyricsVariant; romanized?: SyncedLyricsVariant } = {};

  if (bestDevanagari) {
    variants.devanagari = {
      script: "devanagari",
      lines: bestDevanagari.lines,
      sourceTitle: bestDevanagari.record.trackName?.trim() ?? "",
      sourceArtist: bestDevanagari.record.artistName?.trim() ?? "",
    };
  }

  if (bestRomanized) {
    variants.romanized = {
      script: "romanized",
      lines: bestRomanized.lines,
      sourceTitle: bestRomanized.record.trackName?.trim() ?? "",
      sourceArtist: bestRomanized.record.artistName?.trim() ?? "",
    };
  }

  return {
    status: "synced",
    lines: primary.lines,
    sourceTitle: primary.record.trackName?.trim() ?? "",
    sourceArtist: primary.record.artistName?.trim() ?? "",
    defaultScript: primary.script,
    variants,
  };
}

function recordToFallbackPayload(record: LrcLibRecord): LyricsPayload | null {
  const sourceTitle = record.trackName?.trim() ?? "";
  const sourceArtist = record.artistName?.trim() ?? "";

  if (record.plainLyrics && record.plainLyrics.trim().length > 0) {
    const plainLines = parsePlainLyrics(record.plainLyrics);
    if (plainLines.length > 0) {
      return {
        status: "plain",
        lines: plainLines,
        sourceTitle,
        sourceArtist,
      };
    }
  }

  if (record.instrumental) {
    return {
      status: "instrumental",
      sourceTitle,
      sourceArtist,
    };
  }

  return null;
}

async function fetchLrcLibJson<T>(url: URL): Promise<{ status: number; data: T | null }> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": LRCLIB_USER_AGENT,
      Accept: "application/json",
    },
  });

  if (response.status === 404) {
    return { status: 404, data: null };
  }

  if (!response.ok) {
    throw new Error(`LRCLIB HTTP ${response.status}`);
  }

  const data = (await response.json()) as T;
  return { status: response.status, data };
}

async function tryGetEndpoint(
  trackName: string,
  artistName: string,
  duration: number,
  omitDuration: boolean,
): Promise<LrcLibRecord | null> {
  if (!trackName || !artistName) {
    return null;
  }

  const url = new URL(`${LRCLIB_BASE_URL}/get`);
  url.searchParams.set("track_name", trackName);
  url.searchParams.set("artist_name", artistName);
  if (!omitDuration && duration > 0) {
    url.searchParams.set("duration", String(Math.round(duration)));
  }

  const { status, data } = await fetchLrcLibJson<LrcLibRecord>(url);
  if (status === 404 || !data) {
    return null;
  }
  return data;
}

async function trySearchEndpoint(query: string): Promise<LrcLibRecord[]> {
  if (!query.trim()) {
    return [];
  }

  const url = new URL(`${LRCLIB_BASE_URL}/search`);
  url.searchParams.set("q", query.trim());

  const { data } = await fetchLrcLibJson<LrcLibRecord[]>(url);
  return Array.isArray(data) ? data : [];
}

function setCachedLyrics(cacheKey: string, payload: LyricsPayload): void {
  if (lyricsCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey !== undefined) {
      lyricsCache.delete(oldestKey);
    }
  }
  lyricsCache.set(cacheKey, payload);
}

function collectScoredCandidates(
  records: LrcLibRecord[],
  cleanTitle: string,
  artistHints: readonly string[],
  duration: number,
): ScoredCandidate[] {
  const scored: ScoredCandidate[] = [];
  for (const record of records) {
    const candidate = scoreSyncedCandidate(record, cleanTitle, artistHints, duration);
    if (candidate) {
      scored.push(candidate);
    }
  }
  return scored;
}

async function resolveLyricsFromLrcLib(query: TrackQuery): Promise<LyricsPayload> {
  const cleaned = cleanTrackMetadata(query.title, query.artist, query.album ?? "");
  if (!cleaned.cleanTitle) {
    return { status: "not-found" };
  }

  const omitDuration = query.duration <= 0 || cleaned.isYouTubeSource;
  let plainFallback: LrcLibRecord | null = null;

  // Stage 1: Exact GET /api/get?track_name=<cleanTitle>&artist_name=<cleanArtist>
  if (cleaned.cleanArtist) {
    const exactMatch = await tryGetEndpoint(
      cleaned.cleanTitle,
      cleaned.cleanArtist,
      query.duration,
      omitDuration,
    );
    if (exactMatch) {
      const scored = collectScoredCandidates(
        [exactMatch],
        cleaned.cleanTitle,
        cleaned.artistHints,
        query.duration,
      );
      const exactPayload = buildSyncedPayloadFromCandidates(scored);
      if (exactPayload) {
        // For Hindi Devanagari matches, check title search too so Romanized EN toggle can be offered if available.
        if (exactPayload.status === "synced" && exactPayload.defaultScript === "devanagari") {
          const titleRecords = await trySearchEndpoint(cleaned.cleanTitle);
          const merged = collectScoredCandidates(
            [exactMatch, ...titleRecords],
            cleaned.cleanTitle,
            cleaned.artistHints,
            query.duration,
          );
          const enriched = buildSyncedPayloadFromCandidates(merged);
          if (enriched) {
            return enriched;
          }
        }
        return exactPayload;
      }
      plainFallback ??= exactMatch;
    }
  }

  // Also check swapped "<Artist> - <Song>" exact match if title had a dash split
  if (cleaned.alternateTitle && cleaned.alternateArtist) {
    const altExact = await tryGetEndpoint(
      cleaned.alternateTitle,
      cleaned.alternateArtist,
      query.duration,
      omitDuration,
    );
    if (altExact) {
      const scored = collectScoredCandidates(
        [altExact],
        cleaned.alternateTitle,
        [cleaned.alternateArtist, ...cleaned.artistHints],
        query.duration,
      );
      const altPayload = buildSyncedPayloadFromCandidates(scored);
      if (altPayload) {
        return altPayload;
      }
      plainFallback ??= altExact;
    }
  }

  // Stage 2: Search with "<cleanTitle> <cleanArtist>"
  const stage2Records: LrcLibRecord[] = [];
  if (cleaned.cleanArtist) {
    const res = await trySearchEndpoint(`${cleaned.cleanTitle} ${cleaned.cleanArtist}`);
    stage2Records.push(...res);
    const scoredStage2 = collectScoredCandidates(
      res,
      cleaned.cleanTitle,
      cleaned.artistHints,
      query.duration,
    );
    const stage2Payload = buildSyncedPayloadFromCandidates(scoredStage2);
    if (stage2Payload) {
      return stage2Payload;
    }
  }

  // Stage 3: Title-only fallback GET /api/search?q=<cleanTitle>
  // Crucial for Hindi songs where SMTC reports YouTube channel or composer instead of singer.
  const stage3Records = await trySearchEndpoint(cleaned.cleanTitle);
  const scoredStage3 = collectScoredCandidates(
    [...stage2Records, ...stage3Records],
    cleaned.cleanTitle,
    cleaned.artistHints,
    query.duration,
  );
  const stage3Payload = buildSyncedPayloadFromCandidates(scoredStage3);
  if (stage3Payload) {
    return stage3Payload;
  }

  // Backup for Western "<Artist> - <Song>" with generic channel name
  if (cleaned.alternateTitle && cleaned.alternateArtist) {
    const altSearch = await trySearchEndpoint(`${cleaned.alternateTitle} ${cleaned.alternateArtist}`);
    const scoredAlt = collectScoredCandidates(
      altSearch,
      cleaned.alternateTitle,
      [cleaned.alternateArtist],
      query.duration,
    );
    const altPayload = buildSyncedPayloadFromCandidates(scoredAlt);
    if (altPayload) {
      return altPayload;
    }
    stage3Records.push(...altSearch);
  }

  // Stage 4: Plain lyrics or instrumental fallback matching close title
  const allFallbackPool = [...stage2Records, ...stage3Records];
  const closePlain = allFallbackPool.find(
    (item) =>
      typeof item.plainLyrics === "string" &&
      item.plainLyrics.trim().length > 0 &&
      computeTitleScore(item.trackName ?? "", cleaned.cleanTitle) >= 45,
  );
  const fallbackRecord =
    plainFallback ??
    closePlain ??
    allFallbackPool.find((item) => typeof item.plainLyrics === "string" && item.plainLyrics.trim().length > 0) ??
    allFallbackPool.find((item) => Boolean(item.instrumental));

  if (fallbackRecord) {
    const payload = recordToFallbackPayload(fallbackRecord);
    if (payload) {
      return payload;
    }
  }

  return { status: "not-found" };
}

export async function fetchTrackLyrics(query: TrackQuery): Promise<LyricsPayload> {
  const cleaned = cleanTrackMetadata(query.title, query.artist, query.album ?? "");
  const roundedDuration = query.duration > 0 ? Math.round(query.duration) : 0;
  const cacheKey = `${cleaned.cleanTitle.toLowerCase()}::${cleaned.cleanArtist.toLowerCase()}::${roundedDuration}`;

  const cached = lyricsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const requestPromise = resolveLyricsFromLrcLib(query)
    .then((payload) => {
      setCachedLyrics(cacheKey, payload);
      return payload;
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : "Failed to fetch lyrics";
      return { status: "error", message } satisfies LyricsPayload;
    })
    .finally(() => {
      inFlightRequests.delete(cacheKey);
    });

  inFlightRequests.set(cacheKey, requestPromise);
  return requestPromise;
}
