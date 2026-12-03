/**
 * Content-based manifest classification.
 *
 * The extension must never decide "this is video" or "this is the master
 * playlist" from a file name. Signed CDN URLs are often extension-less and a
 * playlist may be called `index-f1-a1.m3u8` while the real entry point is
 * `playlist.m3u8`. Everything here works on the manifest text itself.
 *
 * This module is intentionally free of browser APIs so it can be unit tested
 * without a DOM or a network.
 */

export type ManifestContentKind = "master" | "media" | "unknown"
export type TrackKind = "video" | "audio" | "unknown"

export interface ManifestClassification {
    kind: ManifestContentKind
    /** The manifest (or a variant of it) is DRM protected. */
    encrypted: boolean
    /** True when the manifest only carries audio tracks. */
    audioOnly: boolean
    /** True when the manifest only carries video tracks (no audio rendition). */
    videoOnly: boolean
    trackKind: TrackKind
    /** Human readable reason, also used by the dev debug log. */
    reason: string
}

const VIDEO_CODEC_PREFIXES = [
    "avc", "hvc", "hev", "vp8", "vp9", "vp09", "av01", "dvh", "dvi", "mp4v",
    "mpeg4", "theora", "mpeg2",
]

const AUDIO_CODEC_PREFIXES = [
    "mp4a", "aac", "ac-3", "ac3", "ec-3", "ec3", "opus", "vorbis", "flac",
    "alac", "dts", "mp3", "pcm",
]

const DRM_KEYFORMATS = [
    "com.apple.streamingkeydelivery",
    "urn:uuid:",
    "urn:mpeg:dash:mp4protection",
    "widevine",
    "playready",
    "fairplay",
    "clearkey",
    "com.microsoft.playready",
    "com.widevine.alpha",
    "com.adobe.primetime",
]

const DASH_DRM_SCHEMES = [
    "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed", // Widevine
    "urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95", // PlayReady
    "urn:uuid:ad820e10-6d22-4216-9c41-bb244d25f1d5", // ClearKey
]

function linesOf(text: string): string[] {
    return text.split(/\r?\n/)
}

function isMasterLine(line: string): boolean {
    const trimmed = line.trim()
    if (!trimmed.startsWith("#")) return false
    // `#EXT-X-MEDIA:` is a rendition; `#EXT-X-MEDIA-SEQUENCE` is not.
    return trimmed.startsWith("#EXT-X-STREAM-INF")
        || trimmed.startsWith("#EXT-X-MEDIA:")
        || trimmed.startsWith("#EXT-X-I-FRAME-STREAM-INF:")
}

function isMediaLine(line: string): boolean {
    const trimmed = line.trim()
    return trimmed.startsWith("#EXTINF")
        || trimmed.startsWith("#EXT-X-TARGETDURATION")
        || trimmed.startsWith("#EXT-X-MEDIA-SEQUENCE")
        || trimmed.startsWith("#EXT-X-PLAYLIST-TYPE")
        || trimmed.startsWith("#EXT-X-ENDLIST")
}

function parseAttribute(line: string, name: string): string | null {
    const match = line.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"))
    if (match) return match[1]
    const bare = line.match(new RegExp(`(?:^|[:,])\\s*${name}\\s*=\\s*([^",\\s]+)`, "i"))
    return bare ? bare[1] : null
}

function codecTrackKind(codecs: string): TrackKind {
    const normalized = codecs.toLowerCase()
    let hasVideo = false
    let hasAudio = false
    for (const part of normalized.split(",")) {
        const codec = part.trim()
        if (!codec) continue
        if (VIDEO_CODEC_PREFIXES.some(prefix => codec.startsWith(prefix))) {
            hasVideo = true
        } else if (AUDIO_CODEC_PREFIXES.some(prefix => codec.startsWith(prefix))) {
            hasAudio = true
        }
    }
    if (hasVideo && !hasAudio) return "video"
    if (hasAudio && !hasVideo) return "audio"
    if (hasVideo) return "video"
    return "unknown"
}

function classifyHls(text: string): ManifestClassification {
    const lines = linesOf(text)
    let hasStreamInf = false
    let hasRendition = false
    let hasMedia = false
    let audioRenditions = 0
    let videoRenditions = 0
    let streamVideo = false
    let streamAudioOnly = false
    let streamWithAudioCodecOnly = 0
    let streamCount = 0
    let encrypted = false
    let reason = ""

    for (const line of lines) {
        if (isMasterLine(line)) {
            if (line.startsWith("#EXT-X-STREAM-INF")) {
                hasStreamInf = true
                streamCount++
                const codecs = parseAttribute(line, "CODECS")
                if (codecs) {
                    const kind = codecTrackKind(codecs)
                    if (kind === "video") {
                        streamVideo = true
                    } else if (kind === "audio") {
                        streamWithAudioCodecOnly++
                    }
                } else if (parseAttribute(line, "RESOLUTION") || parseAttribute(line, "FRAME-RATE")) {
                    streamVideo = true
                }
            } else if (line.startsWith("#EXT-X-MEDIA:")) {
                hasRendition = true
                const type = (parseAttribute(line, "TYPE") ?? "").toLowerCase()
                if (type === "audio") audioRenditions++
                else if (type === "video") videoRenditions++
            }
        }
        if (isMediaLine(line)) {
            hasMedia = true
        }
        if (line.startsWith("#EXT-X-KEY:")) {
            const method = (parseAttribute(line, "METHOD") ?? "NONE").toUpperCase()
            if (method !== "NONE") {
                const keyformat = (parseAttribute(line, "KEYFORMAT") ?? "identity").toLowerCase()
                if (method === "SAMPLE-AES" || DRM_KEYFORMATS.some(drm => keyformat.includes(drm))) {
                    encrypted = true
                }
            }
        }
        // Also check for EXT-X-SESSION-KEY (HLS)
        if (line.startsWith("#EXT-X-SESSION-KEY:")) {
            const method = (parseAttribute(line, "METHOD") ?? "NONE").toUpperCase()
            if (method !== "NONE") {
                const keyformat = (parseAttribute(line, "KEYFORMAT") ?? "identity").toLowerCase()
                if (method === "SAMPLE-AES" || DRM_KEYFORMATS.some(drm => keyformat.includes(drm))) {
                    encrypted = true
                }
            }
        }
    }

    streamAudioOnly = streamCount > 0 && streamWithAudioCodecOnly === streamCount

    let kind: ManifestContentKind = "unknown"
    if (hasStreamInf || hasRendition) {
        kind = "master"
        reason = hasStreamInf ? "HLS master (EXT-X-STREAM-INF)" : "HLS master (EXT-X-MEDIA)"
    } else if (hasMedia) {
        kind = "media"
        reason = "HLS media playlist (EXTINF/EXT-X-TARGETDURATION)"
    } else if (text.includes("#EXTM3U")) {
        kind = "media"
        reason = "HLS playlist without master tags"
    } else {
        reason = "not an HLS manifest"
    }

    let trackKind: TrackKind = "unknown"
    let audioOnly = false
    let videoOnly = false
    if (kind === "master") {
        if (streamVideo || videoRenditions > 0) {
            trackKind = "video"
        } else if (streamAudioOnly || (audioRenditions > 0 && !streamVideo)) {
            trackKind = "audio"
            audioOnly = true
        }
        // A master that only advertises AUDIO renditions and no video stream.
        if (!streamVideo && audioRenditions > 0 && streamWithAudioCodecOnly === 0) {
            trackKind = "audio"
            audioOnly = true
        }
        if (streamVideo && audioRenditions === 0) {
            videoOnly = true
        }
    } else if (kind === "media") {
        // Media playlists do not declare codecs. The caller refines this from the
        // response content type and URL hints; content alone is unknown.
        trackKind = "unknown"
    }

    return {kind, encrypted, audioOnly, videoOnly, trackKind, reason}
}

export function looksLikeDashManifest(text: string): boolean {
    const head = text.slice(0, 4096)
    return /<MPD[\s>]/i.test(head) || /urn:mpeg:dash/i.test(head)
}

function classifyDash(text: string): ManifestClassification {
    const head = text.slice(0, 128 * 1024)
    const encrypted = /<ContentProtection[\s>]/i.test(head)
        && (DASH_DRM_SCHEMES.some(scheme => head.includes(scheme))
            || /urn:mpeg:dash:mp4protection:2011/i.test(head)
            || /<cenc:pssh[\s>]/i.test(head))
    const hasVideo = /mimeType\s*=\s*["']video\//i.test(head)
        || /contentType\s*=\s*["']video["']/i.test(head)
    const hasAudio = /mimeType\s*=\s*["']audio\//i.test(head)
        || /contentType\s*=\s*["']audio["']/i.test(head)
    const audioOnly = hasAudio && !hasVideo
    const videoOnly = hasVideo && !hasAudio
    return {
        kind: "master",
        encrypted,
        audioOnly,
        videoOnly,
        trackKind: hasVideo ? "video" : hasAudio ? "audio" : "unknown",
        reason: "DASH manifest (MPD) containing its own adaptation sets",
    }
}

/**
 * Classify a fetched playlist body. `dashHint` is set when the URL/Content-Type
 * already says DASH; otherwise the body itself decides.
 */
export function classifyManifestText(
    text: string,
    options: { dashHint?: boolean } = {},
): ManifestClassification & { container: "hls" | "dash" | "unknown" } {
    const trimmed = text.trim()
    if (options.dashHint || looksLikeDashManifest(trimmed)) {
        return {...classifyDash(trimmed), container: "dash"}
    }
    if (trimmed.includes("#EXTM3U") || trimmed.startsWith("#EXT")) {
        return {...classifyHls(trimmed), container: "hls"}
    }
    // Unknown body: still report a useful reason instead of guessing.
    return {
        kind: "unknown",
        encrypted: false,
        audioOnly: false,
        videoOnly: false,
        trackKind: "unknown",
        reason: "unrecognised manifest body",
        container: "unknown",
    }
}

export function isDrmKeyFormat(keyformat: string | null | undefined): boolean {
    if (!keyformat) return false
    const normalized = keyformat.toLowerCase()
    return DRM_KEYFORMATS.some(drm => normalized.includes(drm))
}
