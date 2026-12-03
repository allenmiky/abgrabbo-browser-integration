import {InterceptedMediaResult} from "~/linkgrabber/LinkGrabberResponse";
import {
    getAcceptRanges,
    getContentDisposition,
    getContentLength,
    getNormalizedContentType,
} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromHeaders} from "~/utils/URLUtils";

const MIN_MEDIA_SIZE_BYTES = 500 * 1024

const HLS_CONTENT_TYPES = new Set([
    "application/vnd.apple.mpegurl",
    "application/x-mpegurl",
    "application/mpegurl",
])

const DASH_CONTENT_TYPES = new Set([
    "application/dash+xml",
])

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
    try {
        const path = new URL(url).pathname.toLowerCase()
        if (/\.(ts|m4s|m4i|cmfv|cmfa|seg\d*)$/.test(path)) {
            return true
        }
        const file = path.split("/").pop() ?? ""
        // fMP4 init & numbered segment files (e.g. init-f6-v1.mp4, seg-1-f6-v1-x3.mp4, segment-0.mp4)
        if (/^(?:init|seg|segment|chunk|frag)[-_.]/.test(file) || /[-_]init\.(?:mp4|m4a|m4v|webm)$/i.test(file)) {
            return true
        }
        return false
    } catch (e) {
        return false
    }
}

export function isManifestUrl(url: string): "hls" | "dash" | null {
    try {
        const path = new URL(url).pathname.toLowerCase()
        if (path.endsWith(".m3u8")) return "hls"
        if (path.endsWith(".mpd")) return "dash"
        return null
    } catch (e) {
        return null
    }
}

export function isSegmentContentType(contentType: string): boolean {
    const normalized = contentType.toLowerCase().split(";")[0].trim()
    return normalized === "video/iso.segment"
        || normalized === "audio/iso.segment"
        || normalized === "video/mp2t"
        || normalized === "audio/mp2t"
}

export function isMediaCandidateByHeaders(headers: Headers): boolean {
    const contentType = getNormalizedContentType(headers)
    if (isSegmentContentType(contentType)) {
        return false
    }
    if (HLS_CONTENT_TYPES.has(contentType) || DASH_CONTENT_TYPES.has(contentType)) {
        return true
    }
    if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
        return true
    }
    if (NOISE_CONTENT_TYPE_PREFIXES.some(prefix => contentType.startsWith(prefix))) {
        return false
    }

    // Extension-less CDNs often use octet-stream (or no type at all). Require a
    // real media filename, or a large file that supports byte ranges / attachment.
    if (contentType === "application/octet-stream" || contentType === "") {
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
    if (isSegmentUrl(url)) {
        return false
    }
    const contentType = getNormalizedContentType(responseHeaders)
    if (contentType === "text/html" || contentType === "application/xhtml+xml") {
        return false
    }
    const manifestKind = isManifestUrl(url)
    if (manifestKind === "hls" || HLS_CONTENT_TYPES.has(contentType)) {
        return {
            type: "media",
            mediaType: "hls",
            url,
            requestHeaders,
            responseHeaders,
        }
    }
    if (manifestKind === "dash" || DASH_CONTENT_TYPES.has(contentType)) {
        return {
            type: "media",
            mediaType: "http",
            url,
            requestHeaders,
            responseHeaders,
        }
    }
    if (!isMediaCandidateByHeaders(responseHeaders)) {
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
