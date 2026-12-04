import type {DownloadableMedia} from "~/media/MediaOnTab";
import {findAncestorComposed} from "~/utils/DomQuery";

const PLAYER_HOST_SELECTOR = [
    "shreddit-player",
    "shreddit-player-2",
    "shreddit-post",
    "[data-video-id]",
    "[data-media-id]",
].join(", ")

const GENERIC_ID_SEGMENTS = new Set([
    "video", "videos", "audio", "media", "watch", "embed", "player", "stream",
    "streams", "playlist", "playlists", "manifest", "manifests", "master",
    "hls", "dash", "cmaf", "pb", "fallback", "source", "assets", "public",
    "static", "uploads", "download", "downloads", "file", "files", "v1", "v2", "v3",
])

export type PlayerIdentity = {
    urls: Set<string>
    ids: Set<string>
}

export function normalizeTokenUrl(rawUrl: string): string | null {
    try {
        const parsed = new URL(rawUrl, typeof location !== "undefined" ? location.href : "http://dummy.base")
        if (!/^https?:$/i.test(parsed.protocol)) return null
        return `${parsed.origin}${parsed.pathname}`.toLowerCase()
    } catch {
        return null
    }
}

/**
 * Extract path-level video/media IDs from a CDN/manifest URL (e.g. `v.redd.it/<id>/...`
 * or `packaged-media.redd.it/<id>/...`). Only accepts longer or mixed-alphanumeric tokens
 * so generic route words don't create false collisions.
 */
export function extractUrlAssetIds(rawUrl: string): string[] {
    try {
        const parsed = new URL(rawUrl, typeof location !== "undefined" ? location.href : "http://dummy.base")
        if (!/^https?:$/i.test(parsed.protocol)) return []
        const segments = parsed.pathname.split("/").filter(Boolean)
        const ids: string[] = []
        for (const rawSeg of segments) {
            const seg = rawSeg.replace(/\.[a-z0-9]{1,5}$/i, "")
            const lower = seg.toLowerCase()
            if (GENERIC_ID_SEGMENTS.has(lower)) continue
            if (/^m2-res[_-]?\d+p?$/i.test(lower)) continue
            if (/^(?:cmaf|dash|hls)[_-]?[a-z0-9_]*$/i.test(lower)) continue
            // Asset IDs on CDNs are typically >= 8 chars (alphanumeric / base64url / hex / uuid).
            if (seg.length >= 8 && /^[a-z0-9_-]+$/i.test(seg)) {
                ids.push(lower)
            }
        }
        return ids
    } catch {
        return []
    }
}

function addCandidateUrl(target: PlayerIdentity, raw: string | null | undefined) {
    if (!raw || !/^https?:\/\//i.test(raw)) return
    const norm = normalizeTokenUrl(raw)
    if (norm) target.urls.add(norm)
    for (const id of extractUrlAssetIds(raw)) {
        target.ids.add(id)
    }
}

function scanJsonForUrls(target: PlayerIdentity, rawJson: string) {
    // Fast regex scan works even on escaped JSON blobs inside attributes (packaged-media-json).
    const matches = rawJson.match(/https?:\/\/[^\s"'<>\\]+/g)
    if (!matches) return
    for (const url of matches) {
        addCandidateUrl(target, url.replace(/\\u0026/gi, "&"))
    }
}

/** Collect URLs and media asset IDs that explicitly identify a DOM media element or its player host. */
export function collectPlayerIdentity(el: Element | null): PlayerIdentity {
    const id: PlayerIdentity = {urls: new Set(), ids: new Set()}
    if (!el) return id

    const inspectElement = (node: Element) => {
        const directAttrs = [
            "src", "poster", "hls-url", "dash-url", "data-src", "data-url",
            "data-hls", "data-hls-url", "data-dash-url", "content-href",
        ]
        for (const attr of directAttrs) {
            const val = node.getAttribute(attr)
            if (val) addCandidateUrl(id, val)
        }
        for (const idAttr of ["data-video-id", "data-media-id", "id"]) {
            const val = node.getAttribute(idAttr)?.trim()
            if (val && val.length >= 8 && /^[a-z0-9_-]+$/i.test(val) && !GENERIC_ID_SEGMENTS.has(val.toLowerCase())) {
                id.ids.add(val.toLowerCase())
            }
        }
        const pkgJson = node.getAttribute("packaged-media-json")
        if (pkgJson) {
            scanJsonForUrls(id, pkgJson)
        }
        if (node instanceof HTMLMediaElement) {
            if (node.currentSrc) addCandidateUrl(id, node.currentSrc)
            for (const source of Array.from(node.querySelectorAll<HTMLSourceElement>("source"))) {
                addCandidateUrl(id, source.getAttribute("src"))
            }
        }
    }

    inspectElement(el)
    const host = findAncestorComposed(el, "shreddit-player, shreddit-player-2")
    if (host && host !== el) inspectElement(host)
    const post = findAncestorComposed(el, PLAYER_HOST_SELECTOR)
    if (post && post !== el && post !== host) inspectElement(post)

    return id
}

export function itemMatchesIdentity(item: DownloadableMedia, identity: PlayerIdentity): boolean {
    if (identity.urls.size === 0 && identity.ids.size === 0) return false
    const norm = normalizeTokenUrl(item.uri)
    if (norm && identity.urls.has(norm)) return true
    for (const seg of extractUrlAssetIds(item.uri)) {
        if (identity.ids.has(seg)) return true
    }
    return false
}

export type PlayerMediaInput = {
    element: Element
    identity: PlayerIdentity
}

const LOW_QUALITY_REDDIT_CMAF = /\/CMAF_(?:96|180)\.mp4(?:$|[?#])/i

/**
 * Filter detected media items down to those belonging to `activePlayer` on multi-video feeds
 * (such as Reddit, X, TikTok, Instagram) so scrolled-past videos do not accumulate in the popup.
 */
export function scopeMediaToActivePlayer(
    items: DownloadableMedia[],
    activePlayer: PlayerMediaInput | null,
    otherPlayers: PlayerMediaInput[] = [],
    activeSinceMs?: number,
): DownloadableMedia[] {
    if (items.length <= 1 && (!activePlayer || items.length === 0)) {
        return items
    }

    const nonFallback = items.filter(i => !i.pageFallback)
    const fallbacks = items.filter(i => i.pageFallback)

    let scoped = nonFallback

    if (activePlayer) {
        const directMatches = nonFallback.filter(item =>
            itemMatchesIdentity(item, activePlayer.identity),
        )
        if (directMatches.length > 0) {
            scoped = directMatches
        } else {
            // Always remove items explicitly owned by OTHER video players currently in the feed.
            if (otherPlayers.length > 0) {
                scoped = nonFallback.filter(item =>
                    !otherPlayers.some(other => itemMatchesIdentity(item, other.identity)),
                )
            }

            // For opaque blob/MSE feed players with no DOM URL hints, avoid piling up
            // items detected much earlier while earlier posts were visible.
            const isMultiVideoFeed = otherPlayers.length > 0
            if (isMultiVideoFeed && typeof activeSinceMs === "number" && scoped.length > 1) {
                const RECENCY_GRACE_MS = 2500
                const recent = scoped.filter(
                    item => item.detectedAt === undefined || item.detectedAt >= activeSinceMs - RECENCY_GRACE_MS,
                )
                if (recent.length > 0) {
                    scoped = recent
                } else {
                    // Keep only the latest burst (within 2.5s of the newest item) rather than 10+ stale posts.
                    const newestTs = Math.max(...scoped.map(i => i.detectedAt ?? 0))
                    if (newestTs > 0) {
                        scoped = scoped.filter(i => (i.detectedAt ?? 0) >= newestTs - RECENCY_GRACE_MS)
                    }
                }
            }
        }
    }

    // Drop Reddit tiny preview tracks (`CMAF_96.mp4` / `CMAF_180.mp4`) whenever a higher stream exists.
    if (scoped.length > 1) {
        const withoutLowPreview = scoped.filter(item => !LOW_QUALITY_REDDIT_CMAF.test(item.uri))
        if (withoutLowPreview.length > 0) {
            scoped = withoutLowPreview
        }
    }

    return [...scoped, ...fallbacks]
}

const MIN_SECONDARY_HTTP_VIDEO_BYTES = 2 * 1024 * 1024 // 2 MB
const GOOGLEVIDEO_PLAYBACK_PATTERN = /^https?:\/\/[^/]*\.googlevideo\.com\/videoplayback(?:[/?#]|$)/i
const STREAM_RANGE_QUERY_PATTERN = /[?&](?:range=\d+-\d+|bytestart=\d+|byteend=\d+)(?:&|$)/i

export function parseSizeToBytes(size: string | undefined): number | null {
    if (!size) return null
    const m = size.trim().match(/^([\d.]+)\s*(B|KB|MB|GB|TB)$/i)
    if (!m) return null
    const val = Number(m[1])
    if (!Number.isFinite(val)) return null
    const multipliers: Record<string, number> = {
        b: 1,
        kb: 1024,
        mb: 1024 ** 2,
        gb: 1024 ** 3,
        tb: 1024 ** 4,
    }
    return val * (multipliers[m[2].toLowerCase()] ?? 1)
}

function isPrimaryStream(item: DownloadableMedia, allItems: DownloadableMedia[], ytDlpPagePresent: boolean): boolean {
    if (ytDlpPagePresent && item.extension === "yt-dlp") return true
    if (item.pageFallback || item.protected || item.requiresYtDlp) return true
    if (item.type === "hls" || item.manifestKind === "hls" || item.manifestKind === "dash") return true
    if (item.type === "http") {
        const bytes = parseSizeToBytes(item.size)
        if (bytes !== null && bytes >= MIN_SECONDARY_HTTP_VIDEO_BYTES) return true
        // If there are only direct http items without yt-dlp/manifests, verified or larger items stay primary.
        if (item.verification === "verified" && bytes === null) return true
    }
    return allItems.length === 1
}

/**
 * Safely hide obvious playback chunk / tiny preview noise in the popup when the page
 * already has a real primary stream (such as yt-dlp page handling on YouTube, or an HLS master on Kick),
 * without altering background media interception or download logic.
 */
export function filterJunkLinksForPopup(
    items: DownloadableMedia[],
    hasYtDlpPage: boolean,
): DownloadableMedia[] {
    if (items.length === 0) return items

    const nonChunk = items.filter((item) => {
        if (item.extension === "yt-dlp" || item.pageFallback) return true
        if (GOOGLEVIDEO_PLAYBACK_PATTERN.test(item.uri)) {
            if (hasYtDlpPage
                || item.verification === "unverified"
                || STREAM_RANGE_QUERY_PATTERN.test(item.uri)) {
                return false
            }
        }
        return true
    })

    const base = nonChunk.length > 0 ? nonChunk : items
    const hasMainStream = hasYtDlpPage || base.some(item => isPrimaryStream(item, base, hasYtDlpPage))
    if (!hasMainStream || base.length <= 1) {
        return base
    }

    const filtered = base.filter((item) => {
        if (item.extension === "yt-dlp" || item.pageFallback || item.protected || item.requiresYtDlp) {
            return true
        }
        if (item.type === "hls" || item.manifestKind === "hls" || item.manifestKind === "dash") {
            return true
        }
        // Drop URL query byte-range chunk URLs when a real main stream is already available.
        if (STREAM_RANGE_QUERY_PATTERN.test(item.uri)) {
            return false
        }
        // Drop failed-probe unverified HTTP playback URLs when a primary stream exists.
        if (item.type === "http" && item.verification === "unverified") {
            return false
        }
        // Drop tiny (< 2 MB) HTTP video previews/bumpers when an HLS/yt-dlp/main video already exists.
        const bytes = parseSizeToBytes(item.size)
        if (item.type === "http"
            && !item.isAudioOnly
            && item.mediaKind !== "audio"
            && bytes !== null
            && bytes < MIN_SECONDARY_HTTP_VIDEO_BYTES) {
            return false
        }
        return true
    })

    return filtered.length > 0 ? filtered : base
}
