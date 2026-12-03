/**
 * URL-only heuristics for media detection.
 *
 * Many third-party players serve video from URLs that carry no useful
 * Content-Type (`application/octet-stream`, empty, `text/xml`) and no file
 * extension. Audio, on the other hand, is usually a plain `.m4a` / `.mp3`
 * file. These helpers let the detectors recognise a video stream from its URL
 * shape instead of silently dropping it.
 *
 * They deliberately never *confirm* a stream on their own: callers combine the
 * hint with the response headers and always run the segment check first so
 * that HLS/DASH chunks do not turn into hundreds of popup rows.
 */

export type MediaKind = "video" | "audio" | "manifest" | "segment" | "unknown"
export type ManifestKind = "hls" | "dash"

export type UrlMediaHint = {
    /** File extension from the path (or a media query value), lower-case, without dot. */
    extension: string | null
    kind: MediaKind
    manifest: ManifestKind | null
    /** URL looks like a chunk of a segmented stream, not a standalone file. */
    segment: boolean
    /** URL strongly signals a media stream even without a recognised extension. */
    strong: boolean
}

const VIDEO_EXTENSIONS = new Set([
    "mp4", "m4v", "mkv", "webm", "avi", "mov", "flv", "ogv", "mpeg", "mpg",
    "3gp", "3g2", "ts", "m2ts", "mts", "wmv", "asf", "vob", "mxf",
])

const AUDIO_EXTENSIONS = new Set([
    "mp3", "m4a", "aac", "flac", "ogg", "oga", "opus", "wav", "weba", "wma",
    "ac3", "eac3", "ape", "aiff", "aif", "mid", "midi",
])

const MANIFEST_EXTENSIONS: Record<string, ManifestKind> = {
    m3u8: "hls",
    mpd: "dash",
}

/** These extensions can legitimately be either audio or video. */
const AMBIGUOUS_EXTENSIONS = new Set(["webm"])

const SEGMENT_EXTENSIONS = new Set([
    "m4s", "m4i", "cmfv", "cmfa", "cmft", "m4f", "ismv", "isma",
])

const HLS_CONTENT_TYPES = new Set([
    "application/vnd.apple.mpegurl",
    "application/x-mpegurl",
    "application/mpegurl",
    "audio/mpegurl",
    "audio/x-mpegurl",
])

const DASH_CONTENT_TYPES = new Set([
    "application/dash+xml",
])

const SEGMENT_NAME_PATTERN =
    /^(?:init|seg|segment|chunk|frag|fragment|part)[-_.]?\d*/i

const SEGMENT_SUFFIX_PATTERN = /[-_.](?:init|seg|segment|chunk|frag|fragment)\.(?:mp4|m4a|m4v|webm|ts|aac)$/i

const NUMERIC_MEDIA_PATTERN = /^\d+\.(?:ts|m4s|m4v|mp4|aac)$/i

const SEGMENT_DIRECTORY_PATTERN =
    /(?:^|\/)(?:seg|segs|segment|segments|chunk|chunks|frag|frags|fragment|fragments)\//i

const VIDEO_PATH_PATTERN =
    /(?:^|\/)(?:videoplayback|videos?|movies?|media\/video|stream\/video)(?:\/|$|[?_.-])/i

const AUDIO_PATH_PATTERN =
    /(?:^|\/)(?:audios?|media\/audio|stream\/audio)(?:\/|$|[?_.-])/i

const QUERY_MEDIA_KEYS = new Set([
    "mime", "mimetype", "contenttype", "type", "format", "stream", "streamtype",
    "kind", "media", "mediatype", "videotype", "audiotype", "manifest",
])

type QueryMediaHint = {
    kind: "video" | "audio" | null
    manifest: ManifestKind | null
    extension: string | null
}

/**
 * Read media hints from query parameters (`mime=video/mp4`, `format=hls`,
 * `type=mpd`, ...). Parsing URLSearchParams is more reliable than regexes,
 * which broke on percent-encoded values like `mime=video%2Fmp4`.
 */
function getQueryMediaHint(parsed: URL): QueryMediaHint {
    const hint: QueryMediaHint = {kind: null, manifest: null, extension: null}
    for (const [rawKey, rawValue] of parsed.searchParams) {
        const key = rawKey.toLowerCase().replace(/[^a-z]/g, "")
        if (!QUERY_MEDIA_KEYS.has(key)) continue
        const value = rawValue.toLowerCase().trim()
        if (!value) continue

        if (!hint.manifest) {
            if (value.includes("dash") || value === "mpd") {
                hint.manifest = "dash"
            } else if (value.includes("mpegurl") || value.includes("m3u8") || value === "hls") {
                hint.manifest = "hls"
            }
        }
        if (!hint.kind) {
            if (value === "video" || value.startsWith("video/") || value.startsWith("video-")
                || value.includes("/video/")) {
                hint.kind = "video"
            } else if (value === "audio" || value.startsWith("audio/") || value.startsWith("audio-")
                || value.includes("/audio/")) {
                hint.kind = "audio"
            }
        }
        if (!hint.extension) {
            const candidate = extensionFromQueryValue(value)
            if (candidate && (VIDEO_EXTENSIONS.has(candidate)
                || AUDIO_EXTENSIONS.has(candidate)
                || MANIFEST_EXTENSIONS[candidate])) {
                // `audio/mp4` is an .m4a file, not a video mp4.
                hint.extension = hint.kind === "audio" && candidate === "mp4" ? "m4a" : candidate
            }
        }
    }
    return hint
}

export function isVideoExtension(extension: string | null | undefined): boolean {
    if (!extension) return false
    return VIDEO_EXTENSIONS.has(extension.toLowerCase())
}

export function isAudioExtension(extension: string | null | undefined): boolean {
    if (!extension) return false
    return AUDIO_EXTENSIONS.has(extension.toLowerCase())
}

export function isManifestExtension(extension: string | null | undefined): ManifestKind | null {
    if (!extension) return null
    return MANIFEST_EXTENSIONS[extension.toLowerCase()] ?? null
}

export function manifestKindFromContentType(contentType: string | null | undefined): ManifestKind | null {
    if (!contentType) return null
    const normalized = contentType.toLowerCase().split(";")[0].trim()
    if (HLS_CONTENT_TYPES.has(normalized) || normalized.endsWith("/mpegurl")) {
        return "hls"
    }
    if (DASH_CONTENT_TYPES.has(normalized)) {
        return "dash"
    }
    return null
}

export function mediaKindFromContentType(contentType: string | null | undefined): "video" | "audio" | null {
    if (!contentType) return null
    const normalized = contentType.toLowerCase().split(";")[0].trim()
    if (normalized.startsWith("video/")) return "video"
    if (normalized.startsWith("audio/")) return "audio"
    return null
}

function extensionFromFileName(fileName: string): string | null {
    const clean = fileName.split(/[?#]/)[0] ?? ""
    const match = clean.match(/\.([a-z0-9]{1,5})$/i)
    return match ? match[1].toLowerCase() : null
}

/**
 * Parse a `mime=video/mp4` / `format=mp4` style query value into an extension.
 * Only used when the path itself has no extension.
 */
function extensionFromQueryValue(value: string): string | null {
    if (!value) return null
    const direct = extensionFromFileName(value)
    if (direct) return direct
    const slashType = value.match(/\/(?:x-)?([a-z0-9]{2,5})$/i)
    if (slashType) {
        const candidate = slashType[1].toLowerCase()
        if (candidate === "mpegurl") return "m3u8"
        if (candidate === "dash+xml") return "mpd"
        return candidate
    }
    // `format=mp4` / `format=m4a` style bare extension.
    const bare = value.match(/^[a-z0-9]{2,5}$/i)
    if (bare) {
        return bare[0].toLowerCase()
    }
    return null
}

function isEmptyHint(): UrlMediaHint {
    return {
        extension: null,
        kind: "unknown",
        manifest: null,
        segment: false,
        strong: false,
    }
}

export function getUrlMediaHint(rawUrl: string | null | undefined): UrlMediaHint {
    if (!rawUrl) return isEmptyHint()

    let parsed: URL
    try {
        parsed = new URL(rawUrl, "http://dummy.base")
    } catch (e) {
        return isEmptyHint()
    }

    const path = parsed.pathname.toLowerCase()
    const fileName = (path.split("/").pop() ?? "").toLowerCase()
    const queryHint = getQueryMediaHint(parsed)

    let extension = extensionFromFileName(fileName)
    if (!extension && queryHint.extension) {
        extension = queryHint.extension
    }

    const manifest = isManifestExtension(extension) ?? queryHint.manifest
    if (manifest && !isManifestExtension(extension)) {
        extension = manifest === "hls" ? "m3u8" : "mpd"
    }
    const segment = isSegmentPath(path, fileName, extension)

    let kind: MediaKind = "unknown"
    let strong = false

    if (manifest) {
        kind = "manifest"
        strong = true
    } else if (segment) {
        kind = "segment"
    } else if (extension && VIDEO_EXTENSIONS.has(extension)) {
        kind = "video"
        strong = true
    } else if (extension && AUDIO_EXTENSIONS.has(extension)) {
        kind = "audio"
        strong = true
    }

    if (!segment) {
        if (kind === "unknown") {
            if (queryHint.kind === "video" || VIDEO_PATH_PATTERN.test(path)) {
                kind = "video"
                strong = true
            } else if (queryHint.kind === "audio" || AUDIO_PATH_PATTERN.test(path)) {
                kind = "audio"
                strong = true
            }
        }
        // An explicit mime/type query value wins over an ambiguous path.
        if (queryHint.kind === "video" && !manifest) {
            kind = "video"
            strong = true
        }
        if (queryHint.kind === "audio" && !manifest) {
            kind = "audio"
            strong = true
        }
    }

    // `.webm` is used for both audio and video; the response Content-Type
    // decides later. Treat it as video for the popup until then.
    if (AMBIGUOUS_EXTENSIONS.has(extension ?? "") && kind === "unknown") {
        kind = "video"
    }

    return {extension, kind, manifest, segment, strong}
}

function isSegmentPath(path: string, fileName: string, extension: string | null): boolean {
    if (!extension) return false

    if (SEGMENT_EXTENSIONS.has(extension)) {
        return true
    }

    // `.ts` is a complete MPEG-TS file in many sites, but also the default
    // HLS segment format. Only reject it when the name/path looks segmented.
    if (extension === "ts" || extension === "m2ts" || extension === "mts") {
        return SEGMENT_DIRECTORY_PATTERN.test(path)
            || SEGMENT_NAME_PATTERN.test(fileName)
            || SEGMENT_SUFFIX_PATTERN.test(fileName)
            || NUMERIC_MEDIA_PATTERN.test(fileName)
    }

    if (extension === "mp4" || extension === "m4a" || extension === "m4v" || extension === "aac") {
        return SEGMENT_NAME_PATTERN.test(fileName)
            || SEGMENT_SUFFIX_PATTERN.test(fileName)
            || SEGMENT_DIRECTORY_PATTERN.test(path)
    }

    return false
}

/**
 * True when the URL points at a file that is very likely a standalone media
 * file (not a manifest and not a segment).
 */
export function isStandaloneMediaUrl(rawUrl: string): boolean {
    const hint = getUrlMediaHint(rawUrl)
    return !hint.segment && (hint.kind === "video" || hint.kind === "audio")
}

export {HLS_CONTENT_TYPES, DASH_CONTENT_TYPES}
