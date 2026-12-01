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

/** HLS/DASH segments are parts of a stream, never a standalone download entry. */
function isSegmentUrl(url: string): boolean {
    try {
        const path = new URL(url).pathname.toLowerCase()
        return /\.(ts|m4s|m4i|cmfv|cmfa|seg\d*)$/.test(path)
    } catch (e) {
        return false
    }
}

export function isMediaCandidateByHeaders(headers: Headers): boolean {
    const contentType = getNormalizedContentType(headers)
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
    if (!isMediaCandidateByHeaders(responseHeaders) || isSegmentUrl(url)) {
        return false
    }
    const contentType = getNormalizedContentType(responseHeaders)
    return {
        type: "media",
        mediaType: HLS_CONTENT_TYPES.has(contentType) ? "hls" : "http",
        url,
        requestHeaders,
        responseHeaders,
    }
}
