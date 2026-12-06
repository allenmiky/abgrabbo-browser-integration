import type {DownloadableMedia} from "~/media/MediaOnTab";

export type SubtitleBadge = {
    text: string
    tone: "verified" | "unverified"
}

export type MediaSubtitleInfo = {
    details: string
    badge: SubtitleBadge | null
}

function cleanDisplayExtension(ext: string | undefined): string | undefined {
    const upper = ext?.trim().toUpperCase()
    if (!upper) return undefined
    if (upper === "YT-DLP") return "MP4"
    return upper
}

export function getBestChipText(
    items: DownloadableMedia[],
    showTechnicalDetails = false,
): string {
    if (items.length === 0) return ""
    if (items.length === 1) {
        const first = items[0]
        if (showTechnicalDetails) {
            if (first.pageFallback) return "PAGE"
            if (first.protected) return "DRM"
            if (first.manifestKind === "hls") return "HLS"
            if (first.manifestKind === "dash") return "DASH"
        }
        if (first.isAudioOnly) return "AUDIO"
        if (first.isVideoOnly) return "VIDEO"
        if (first.resolution) return first.resolution
        const ext = cleanDisplayExtension(first.extension)
        if (ext) return ext
        return "VIDEO"
    }
    return String(items.length)
}

export function getBadgeText(
    item: DownloadableMedia,
    index: number,
    showTechnicalDetails = false,
): string {
    if (item.isAudioOnly) return "AUDIO"
    if (showTechnicalDetails) {
        if (item.pageFallback && !item.selectedQualityId) return "PAGE"
        if (item.protected && !item.selectedQualityId) return "DRM"
    }
    if (item.resolution) return item.resolution
    if (showTechnicalDetails && !item.selectedQualityId) {
        if (item.manifestKind === "hls") return "HLS"
        if (item.manifestKind === "dash") return "DASH"
    }
    if (item.isVideoOnly) return "VIDEO"
    const ext = cleanDisplayExtension(item.extension)
    if (ext) return ext
    if (item.pageFallback) return "VIDEO"
    return `#${index + 1}`
}

export function buildMediaSubtitleInfo(
    item: DownloadableMedia,
    showTechnicalDetails = false,
): MediaSubtitleInfo {
    const details = [
        item.duration,
        item.size,
        item.bandwidth,
    ].filter(Boolean).join(" · ")

    let badge: SubtitleBadge | null = null
    if (showTechnicalDetails) {
        if (item.protected) {
            badge = {text: "protected · via yt-dlp", tone: "unverified"}
        } else if (item.requiresYtDlp) {
            badge = {
                text: item.pageFallback ? "via yt-dlp (full page)" : "via yt-dlp",
                tone: "unverified",
            }
        } else if (item.isAudioOnly) {
            badge = {text: "audio only", tone: "unverified"}
        } else if (item.isVideoOnly) {
            badge = {text: "video only (no sound)", tone: "unverified"}
        } else if (item.verification) {
            badge = {
                text: item.verification === "verified" ? "Verified" : "Unverified",
                tone: item.verification,
            }
        }
    } else {
        if (item.isAudioOnly) {
            badge = {text: "audio only", tone: "unverified"}
        } else if (item.isVideoOnly) {
            badge = {text: "video only (no sound)", tone: "unverified"}
        }
    }

    return {details, badge}
}
