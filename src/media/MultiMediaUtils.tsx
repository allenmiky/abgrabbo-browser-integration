// Mapping of common media content types to file extensions
const CONTENT_TYPE_TO_EXTENSION: Record<string, string> = {
    // Video
    "video/mp4": "mp4",
    "video/x-m4v": "m4v",
    "video/webm": "webm",
    "video/ogg": "ogv",
    "video/quicktime": "mov",
    "video/x-msvideo": "avi",
    "video/x-flv": "flv",
    "video/mpeg": "mpeg",
    "video/mp2t": "ts",
    "video/x-matroska": "mkv",
    "video/x-ms-wmv": "wmv",
    "video/3gpp": "3gp",
    "video/3gpp2": "3g2",

    // Streaming manifests
    "application/vnd.apple.mpegurl": "m3u8",
    "application/x-mpegurl": "m3u8",
    "application/mpegurl": "m3u8",
    "audio/mpegurl": "m3u8",
    "audio/x-mpegurl": "m3u8",
    "application/dash+xml": "mpd",

    // Audio
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/webm": "webm",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/aac": "aac",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
    "audio/opus": "opus",
    "audio/vnd.wave": "wav",
    "application/ogg": "ogg"

    // Streaming / segments (ignored)
    // "audio/ts": "ts",
    // "audio/m4s": "m4s"
};

/**
 * Get file extension from content type.
 * Returns extension without dot, or null if unknown.
 */
export function getExtensionFromContentType(contentType: string): string | null {
    if (!contentType) return null;
    const type = contentType.toLowerCase().split(";")[0].trim();
    return CONTENT_TYPE_TO_EXTENSION[type] || null;
}
