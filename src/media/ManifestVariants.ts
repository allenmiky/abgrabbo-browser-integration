import {ManifestClassification} from "~/media/ManifestClassifier";
import type {DownloadableMedia} from "~/media/MediaOnTab";
import {ProbedQualityModel} from "~/backend/IAppApi";

const HEIGHT_NAMES: Record<number, string> = {
    2160: "4K",
    1440: "2K",
    1080: "Full HD",
    720: "HD",
    480: "SD",
}

export function formatHeightLabel(height: number): string {
    const tag = HEIGHT_NAMES[height]
    return tag ? `${height}p (${tag})` : `${height}p`
}

function formatBandwidth(bps: number): string | undefined {
    if (!Number.isFinite(bps) || bps <= 0) return undefined
    return `${Math.round(bps / 1000)}kbps`
}

export function formatBytes(bytes: number | null | undefined): string | undefined {
    if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return undefined
    const units = ["KB", "MB", "GB", "TB"]
    let size = bytes
    let idx = -1
    do {
        size /= 1024
        idx++
    } while (size >= 1024 && idx < units.length - 1)
    return `${size.toFixed(2)} ${units[idx]}`
}

type RawVideoTrack = {
    height: number
    bandwidth: number
}

function parseXmlAttr(tag: string, attr: string): string | null {
    const m = tag.match(new RegExp(`\\b${attr}\\s*=\\s*["']([^"']*)["']`, "i"))
    return m ? m[1] : null
}

function parseHlsAttr(line: string, attr: string): string | null {
    const quoted = line.match(new RegExp(`${attr}\\s*=\\s*"([^"]*)"`, "i"))
    if (quoted) return quoted[1]
    const bare = line.match(new RegExp(`(?:^|[:,])\\s*${attr}\\s*=\\s*([^",\\s]+)`, "i"))
    return bare ? bare[1] : null
}

function extractHlsTracks(text: string): { videos: RawVideoTrack[], hasAudio: boolean } {
    const videos: RawVideoTrack[] = []
    let hasAudio = false
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (line.startsWith("#EXT-X-MEDIA:")) {
            const type = (parseHlsAttr(line, "TYPE") ?? "").toUpperCase()
            if (type === "AUDIO") hasAudio = true
            continue
        }
        if (!line.startsWith("#EXT-X-STREAM-INF:")) continue
        const res = parseHlsAttr(line, "RESOLUTION")
        const bwStr = parseHlsAttr(line, "BANDWIDTH") ?? parseHlsAttr(line, "AVERAGE-BANDWIDTH")
        const codecs = (parseHlsAttr(line, "CODECS") ?? "").toLowerCase()
        if (codecs && !res && /(mp4a|aac|opus|vorbis|ec-3|ac-3|mp3|flac)/i.test(codecs)
            && !/(avc|hvc|hev|vp8|vp9|av01)/i.test(codecs)) {
            hasAudio = true
            continue
        }
        if (!res) continue
        const heightMatch = res.match(/^\d+x(\d+)$/i)
        const height = heightMatch ? Number(heightMatch[1]) : 0
        if (!height || height <= 0) continue
        const bandwidth = bwStr ? Number(bwStr) : 0
        videos.push({height, bandwidth: Number.isFinite(bandwidth) ? bandwidth : 0})
    }
    return {videos, hasAudio}
}

function extractDashTracks(text: string): { videos: RawVideoTrack[], hasAudio: boolean } {
    const videos: RawVideoTrack[] = []
    let hasAudio = false
    const adaptationRegex = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi
    let match: RegExpExecArray | null
    while ((match = adaptationRegex.exec(text)) !== null) {
        const setAttrs = match[1]
        const body = match[2]
        const setMime = (parseXmlAttr(setAttrs, "mimeType") ?? "").toLowerCase()
        const setType = (parseXmlAttr(setAttrs, "contentType") ?? "").toLowerCase()
        const setHeight = Number(parseXmlAttr(setAttrs, "height") ?? 0)
        if (setType === "audio" || setMime.startsWith("audio/")) {
            hasAudio = true
        }

        const repRegex = /<Representation\b([^>]*)\/?>/gi
        let repMatch: RegExpExecArray | null
        while ((repMatch = repRegex.exec(body)) !== null) {
            const repAttrs = repMatch[1]
            const repMime = (parseXmlAttr(repAttrs, "mimeType") ?? setMime).toLowerCase()
            const repHeight = Number(parseXmlAttr(repAttrs, "height") ?? setHeight)
            const repBw = Number(parseXmlAttr(repAttrs, "bandwidth") ?? 0)
            if (repMime.startsWith("audio/")) {
                hasAudio = true
                continue
            }
            if ((repMime.startsWith("video/") || setType === "video" || repHeight > 0) && repHeight > 0) {
                videos.push({
                    height: repHeight,
                    bandwidth: Number.isFinite(repBw) ? repBw : 0,
                })
            }
        }
    }
    return {videos, hasAudio}
}

export function extractManifestVariantMedia(
    masterUrl: string,
    manifestText: string | null | undefined,
    classification: ManifestClassification | undefined,
    base: Pick<
        DownloadableMedia,
        "type" | "requestHeaders" | "pageTitle" | "pageUrl" | "fileName" | "hasExplicitFileName" | "protected"
    >,
): DownloadableMedia[] | undefined {
    if (!manifestText) return undefined
    const isDash = classification?.container === "dash" || /<MPD[\s>]/i.test(manifestText.slice(0, 4096))
    const parsed = isDash ? extractDashTracks(manifestText) : extractHlsTracks(manifestText)

    const bestByHeight = new Map<number, number>()
    for (const v of parsed.videos) {
        const prev = bestByHeight.get(v.height) ?? -1
        if (v.bandwidth >= prev) {
            bestByHeight.set(v.height, v.bandwidth)
        }
    }
    const sortedHeights = Array.from(bestByHeight.entries())
        .sort((a, b) => b[0] - a[0])

    const includeAudio = !classification?.videoOnly && (parsed.hasAudio || sortedHeights.length > 0)
    const variants: DownloadableMedia[] = sortedHeights.map(([height, bw]) => ({
        uri: masterUrl,
        requestHeaders: base.requestHeaders,
        type: base.type,
        extension: "mp4",
        resolution: `${height}p`,
        qualityLabel: formatHeightLabel(height),
        bandwidth: formatBandwidth(bw),
        mediaKind: "video",
        requiresYtDlp: true,
        protected: base.protected,
        pageTitle: base.pageTitle,
        pageUrl: base.pageUrl,
        fileName: base.fileName,
        hasExplicitFileName: base.hasExplicitFileName,
        selectedQualityId: `${height}p`,
        selectedFormatId: `bv*[height<=${height}]+ba/b[height<=${height}]/best[height<=${height}]/best`,
    }))

    if (includeAudio && (sortedHeights.length > 0 || parsed.hasAudio)) {
        variants.push({
            uri: masterUrl,
            requestHeaders: base.requestHeaders,
            type: base.type,
            extension: "m4a",
            qualityLabel: "Audio Only",
            mediaKind: "audio",
            isAudioOnly: true,
            requiresYtDlp: true,
            protected: base.protected,
            pageTitle: base.pageTitle,
            pageUrl: base.pageUrl,
            fileName: base.fileName,
            hasExplicitFileName: base.hasExplicitFileName,
            selectedQualityId: "audio",
            selectedFormatId: "ba/b",
        })
    }

    // Avoid redundant sub-list when only one track exists with no choice.
    if (variants.length <= 1 && !variants[0]?.isAudioOnly) {
        return undefined
    }
    return variants.length > 0 ? variants : undefined
}

export function buildVariantsFromProbedQualities(
    pageUrl: string,
    qualities: ProbedQualityModel[],
    base?: Partial<Pick<
        DownloadableMedia,
        "type" | "requestHeaders" | "pageTitle" | "pageUrl" | "fileName" | "hasExplicitFileName" | "protected"
    >>,
): DownloadableMedia[] | undefined {
    // Filter out alternative codecs and the generic "best" row (the parent row is already "best").
    const primary = qualities.filter(q => q.id !== "best" && !q.isAlternative)
    const list = primary.length > 0 ? primary : qualities.filter(q => q.id !== "best")
    if (list.length === 0) return undefined
    if (list.length === 1 && !list[0].isAudioOnly) return undefined

    return list.map(q => ({
        type: base?.type ?? "http",
        uri: pageUrl,
        requestHeaders: base?.requestHeaders,
        pageTitle: base?.pageTitle,
        pageUrl: base?.pageUrl,
        fileName: base?.fileName,
        hasExplicitFileName: base?.hasExplicitFileName,
        protected: base?.protected,
        extension: q.extension ?? (q.isAudioOnly ? "m4a" : "mp4"),
        resolution: q.resolution ?? undefined,
        qualityLabel: q.label,
        size: formatBytes(q.fileSizeBytes),
        mediaKind: q.isAudioOnly ? "audio" : "video",
        isAudioOnly: q.isAudioOnly || undefined,
        requiresYtDlp: true,
        selectedQualityId: q.id,
        selectedFormatId: q.formatSelector ?? undefined,
    }))
}
