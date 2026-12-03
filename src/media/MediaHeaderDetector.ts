import {InterceptedMediaResult} from "~/linkgrabber/LinkGrabberResponse";
import {
    getAcceptRanges,
    getContentDisposition,
    getContentLength,
    getNormalizedContentType,
} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromHeaders} from "~/utils/URLUtils";
import {
    DASH_CONTENT_TYPES,
    getUrlMediaHint,
    HLS_CONTENT_TYPES,
    ManifestKind,
} from "~/media/MediaUrlHints";

const MIN_MEDIA_SIZE_BYTES = 500 * 1024

const MEDIA_EXTENSIONS = new Set([
    "mp4", "m4v", "webm", "mkv", "avi", "mov", "flv", "ogv", "mpeg", "mpg", "3gp", "ts",
    "mp3", "m4a", "aac", "flac", "ogg", "opus", "wav",
    "m3u8", "mpd",
])

const NOISE_CONTENT_TYPE_PREFIXES = [
    "text/",
    "image/",
    "font/",
    "application/json",
    "application/javascript",
    "application/x-javascript",
    "application/xml",
    "application/xhtml+xml",
    "application/wasm",
    "application/pdf",
    "application/zip",
    "application/gzip",
    "application/x-7z-compressed",
]

/** HLS/DASH segments & fMP4 init chunks are parts of a stream, never a standalone download entry. */
export function isSegmentUrl(url: string): boolean {
    return getUrlMediaHint(url).segment
}

export function getManifestKind(url: string): ManifestKind | null {
    return getUrlMediaHint(url).manifest
}

export function isManifestUrl(url: string): ManifestKind | null {
    return getManifestKind(url)
}

export function isSegmentContentType(contentType: string, url?: string): boolean {
    const normalized = contentType.toLowerCase().split(";")[0].trim()
    if (normalized === "video/iso.segment" || normalized === "audio/iso.segment") {
        // fMP4/DASH chunks are always parts of a stream.
        return true
    }
    if (normalized === "video/mp2t" || normalized === "audio/mp2t") {
        // `.ts` is also a complete MPEG-TS file on some sites. Only treat it
        // as a segment when the URL itself looks segmented.
        return url ? isSegmentUrl(url) : true
    }
    return false
}

export function isMediaCandidateByHeaders(headers: Headers, url?: string): boolean {
    const contentType = getNormalizedContentType(headers)
    if (isSegmentContentType(contentType, url)) {
        return false
    }

    const hint = url ? getUrlMediaHint(url) : null
    if (hint?.segment) {
        return false
    }

    if (HLS_CONTENT_TYPES.has(contentType) || DASH_CONTENT_TYPES.has(contentType)) {
        return true
    }
    if (hint?.manifest) {
        return true
    }
    if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
        return true
    }
    if (NOISE_CONTENT_TYPE_PREFIXES.some(prefix => contentType.startsWith(prefix))) {
        return false
    }

    // A recognisable video/audio URL is enough. This is the main fix for CDNs
    // that label the response `application/octet-stream` (or send no type at
    // all) and use a signed, extension-less URL.
    if (hint && (hint.kind === "video" || hint.kind === "audio")) {
        return true
    }

    // Extension-less CDNs often use octet-stream (or no type at all). Require a
    // real media filename, or a large file that supports byte ranges / attachment.
    if (contentType === "application/octet-stream"
        || contentType === "binary/octet-stream"
        || contentType === "") {
        const fileName = getFileFromHeaders(headers)
        if (fileName) {
            const extension = getFileExtension(fileName).toLowerCase()
            if (MEDIA_EXTENSIONS.has(extension)) {
                return true
            }
        }
        const size = getContentLength(headers)
        const acceptsRanges = getAcceptRanges(headers)?.toLowerCase().includes("bytes") ?? false
        const isAttachment = (getContentDisposition(headers) ?? "")
            .toLowerCase()
            .startsWith("attachment")
        if (size !== null && size >= MIN_MEDIA_SIZE_BYTES && (acceptsRanges || isAttachment)) {
            return true
        }
    }
    return false
}

export function detectMediaByHeaders(
    url: string,
    requestHeaders: Headers,
    responseHeaders: Headers,
): InterceptedMediaResult | false {
    const hint = getUrlMediaHint(url)
    if (hint.segment) {
        return false
    }
    const contentType = getNormalizedContentType(responseHeaders)
    if (contentType === "text/html" || contentType === "application/xhtml+xml") {
        return false
    }
    const manifestKind = hint.manifest ?? (HLS_CONTENT_TYPES.has(contentType) ? "hls" : null)
        ?? (DASH_CONTENT_TYPES.has(contentType) ? "dash" : null)
    if (manifestKind === "hls") {
        return {
            type: "media",
            mediaType: "hls",
            url,
            requestHeaders,
            responseHeaders,
        }
    }
    if (manifestKind === "dash") {
        return {
            type: "media",
            mediaType: "http",
            url,
            requestHeaders,
            responseHeaders,
        }
    }
    if (!isMediaCandidateByHeaders(responseHeaders, url)) {
        return false
    }
    return {
        type: "media",
        mediaType: "http",
        url,
        requestHeaders,
        responseHeaders,
    }
}
