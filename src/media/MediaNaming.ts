import type {DownloadableMedia} from "~/media/MediaOnTab";
import {findAncestorComposed, querySelectorAllDeep} from "~/utils/DomQuery";

const INVALID_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g
const MAX_NAME_LENGTH = 120

const GENERIC_SITE_SUFFIXES = new Set([
    "youtube", "youtube.com", "facebook", "twitter", "x", "instagram", "tiktok",
    "vimeo", "dailymotion", "twitch", "netflix", "prime video", "disney+",
    "kick", "kick.com", "reddit", "bilibili", "rumble", "odysee",
    "soundcloud", "bandcamp", "nicovideo", "peertube", "streamable",
])

/**
 * Player accessibility labels and placeholder strings that frequently live on
 * `<video aria-label="...">` or wrapper containers and would otherwise shadow
 * the actual video title.
 */
const GENERIC_MEDIA_TITLES = new Set([
    "video", "audio", "media", "player", "video player", "audio player",
    "media player", "html5 video player", "html5 audio player", "html5 player",
    "embedded video", "embed", "playback", "advertisement", "ad",
    "loading", "loading...", "untitled", "untitled video", "play",
    "play video", "stream", "livestream", "live stream", "live", "clip",
    "unknown", "unnamed media", "detected media", "watch", "download",
])

const LEADING_NOTIFICATION_PREFIX = /^\(\d+\)\s+/
const OPAQUE_ID_TITLE = /^[a-f0-9_-]{16,}$/i

/** Generic site-wide feed taglines that carry no title for an individual post/video. */
const GENERIC_FEED_TITLES = new Set([
    "reddit - the heart of the internet",
    "reddit - dive into anything",
    "home / x",
    "home / twitter",
    "explore / x",
    "tiktok - make your day",
    "instagram",
    "youtube",
    "facebook",
])

export type NamingCandidates = {
    /** Player/video title: <video title/aria-label>, or a visible player heading. */
    videoTitle?: string | null
    /** Title of the feed post/card enclosing the active video (e.g. Reddit shreddit-post, tweet, Shorts card). */
    postTitle?: string | null
    /** og:title / twitter:title. */
    ogTitle?: string | null
    /** <meta name="title">. */
    metaTitle?: string | null
    /** JSON-LD VideoObject.name. */
    jsonLdTitle?: string | null
    /** document.title. */
    documentTitle?: string | null
    /** Visible page/player heading (<h1> / site title element). */
    headingTitle?: string | null
    /** Top-level tab title provided by the background script (crucial inside iframes). */
    pageTitle?: string | null
    /** Host of the top-level tab URL (when running inside an iframe). */
    pageHost?: string | null
    /** True when the script is running inside an embedded subframe. */
    isSubframe?: boolean
    /** Last-resort filename from the URL / Content-Disposition. */
    fileName?: string | null
    url?: string | null
    host?: string | null
}

/** Remove characters that are invalid on Windows, collapse whitespace and bound the length. */
export function sanitizeFileName(name: string, maxLength = MAX_NAME_LENGTH): string {
    const cleaned = (name ?? "")
        .replace(INVALID_FILENAME_CHARS, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[.\s]+|[.\s]+$/g, "")
    if (!cleaned) return ""
    return cleaned.slice(0, maxLength).trim()
}

function isGenericOrOpaqueTitle(value: string | null | undefined): boolean {
    const trimmed = value?.trim()
    if (!trimmed) return true
    if (/^https?:\/\//i.test(trimmed)) return true
    const lower = trimmed.toLowerCase()
    if (GENERIC_MEDIA_TITLES.has(lower)) return true
    if (GENERIC_FEED_TITLES.has(lower)) return true
    if (looksLikePlaylistOrSegment(trimmed)) return true
    const strippedExt = lower.replace(/\.[a-z0-9]{1,5}$/i, "").trim()
    if (GENERIC_MEDIA_TITLES.has(strippedExt)) return true
    if (/^\d+$/.test(strippedExt)) return true
    if (OPAQUE_ID_TITLE.test(strippedExt)) return true
    return false
}

function meaningful(value: string | null | undefined): string | null {
    const trimmed = value?.trim()
    if (!trimmed) return null
    const sanitized = sanitizeFileName(trimmed)
    if (!sanitized || isGenericOrOpaqueTitle(sanitized)) return null
    return sanitized
}

function meaningfulRaw(value: string | null | undefined): string | null {
    const trimmed = value?.trim()
    if (!trimmed) return null
    const sanitized = sanitizeFileName(trimmed)
    return sanitized.length > 0 ? sanitized : null
}

function hostBrand(host: string | null | undefined): string | null {
    if (!host) return null
    const label = host
        .toLowerCase()
        .replace(/^www\./, "")
        .split(".")[0]
        .replace(/[^a-z0-9]/g, "")
    return label.length >= 3 ? label : null
}

/**
 * Strip only a clearly meaningless trailing site name, e.g.
 * "Some Video - YouTube". A meaningful title that happens to contain the brand
 * (National Geographic Kids) is preserved.
 */
export function cleanDocumentTitle(
    title: string | null | undefined,
    host: string | null | undefined,
): string | null {
    const strippedBadge = title?.trim().replace(LEADING_NOTIFICATION_PREFIX, "")
    const base = meaningfulRaw(strippedBadge)
    if (!base || isGenericOrOpaqueTitle(base)) return null
    const parts = base.split(/\s+[|\-–—•·:]\s+/).map(p => p.trim()).filter(Boolean)
    if (parts.length < 2) return base
    const last = parts[parts.length - 1]
    const lastLower = last.toLowerCase()
    const brand = hostBrand(host)
    const isGeneric = GENERIC_SITE_SUFFIXES.has(lastLower)
    const isShortBrand = brand !== null
        && lastLower.replace(/[^a-z0-9]/g, "").includes(brand)
        && last.length <= 16
    if (isGeneric || isShortBrand) {
        const remainder = parts.slice(0, -1).join(" - ").trim()
        if (remainder.length >= 3 && !isGenericOrOpaqueTitle(remainder)) {
            return meaningfulRaw(remainder)
        }
    }
    return base
}

function cleanFileNameBase(fileName: string | null | undefined): string | null {
    const raw = meaningfulRaw(fileName)
    if (!raw || looksLikePlaylistOrSegment(raw)) return null
    const withoutExt = raw.replace(/\.[a-z0-9]{1,5}$/i, "").trim()
    if (!withoutExt || isGenericOrOpaqueTitle(withoutExt)) return null
    return meaningfulRaw(withoutExt)
}

/** The best available human title, in strict priority order. */
export function deriveBaseTitle(candidates: NamingCandidates): string {
    const fromTabTitle = cleanDocumentTitle(
        candidates.pageTitle,
        candidates.pageHost ?? candidates.host,
    )

    // Embedded players in iframes rarely own a useful document.title or meta tag;
    // prefer the parent browser tab title over the iframe's generic/CDN identity.
    if (candidates.isSubframe && fromTabTitle) {
        const iframeSpecific = meaningful(candidates.ogTitle)
            ?? meaningful(candidates.jsonLdTitle)
        if (iframeSpecific && !GENERIC_SITE_SUFFIXES.has(iframeSpecific.toLowerCase())) {
            return iframeSpecific
        }
        return fromTabTitle
    }

    const direct = meaningful(candidates.videoTitle)
        ?? meaningful(candidates.postTitle)
        ?? meaningful(candidates.ogTitle)
        ?? meaningful(candidates.metaTitle)
        ?? meaningful(candidates.jsonLdTitle)
    if (direct) return direct

    const fromDocument = cleanDocumentTitle(candidates.documentTitle, candidates.host)
    if (fromDocument) return fromDocument

    const fromHeading = meaningful(candidates.headingTitle)
    if (fromHeading) return fromHeading

    if (fromTabTitle) return fromTabTitle

    const fromFile = cleanFileNameBase(candidates.fileName)
    if (fromFile) return fromFile

    return meaningfulRaw(candidates.pageHost ?? candidates.host) ?? "Video"
}

export function looksLikePlaylistOrSegment(name: string): boolean {
    const lower = name.toLowerCase()
    if (/\.(m3u8|mpd|m4s|m4i|ts)$/.test(lower)) return true
    const base = lower.replace(/\.[a-z0-9]{1,5}$/i, "")
    return /^(index|playlist|master|manifest|init|seg|segment|chunk|frag|fragment|video|audio)[-_.]?\d*$/.test(base)
        || /^m2-res[_-]?\d+p?$/.test(base)
        || /^(?:cmaf|dash|hls)[_-]?(?:audio|video|playlist)?[_-]?\d*$/.test(base)
        || /^(?:hlsplaylist|dashplaylist)$/.test(base)
        || /^\d{3,4}p$/.test(base)
}

export function extensionForMedia(item: DownloadableMedia): string {
    const audio = item.mediaKind === "audio" || item.isAudioOnly
    const current = (item.extension ?? "").toLowerCase()
    if (!current
        || current === "m3u8"
        || current === "mpd"
        || current === "yt-dlp"
        || current === "protected") {
        return audio ? "m4a" : "mp4"
    }
    return current
}

export function buildSuggestedFullName(base: string, extension: string): string {
    const clean = sanitizeFileName(base) || "Video"
    const ext = extension.replace(/^\./, "").toLowerCase() || "mp4"
    const withExtension = `${clean}.${ext}`
    // Keep the extension even if the title itself was very long.
    if (withExtension.length <= MAX_NAME_LENGTH + 8) {
        return withExtension
    }
    return `${clean.slice(0, MAX_NAME_LENGTH - ext.length - 1)}.${ext}`
}

function hostFromUrl(url: string | null | undefined): string | null {
    if (!url) return null
    try {
        return new URL(url).hostname || null
    } catch (e) {
        return null
    }
}

function pageIdentityKey(rawUrl: string | null | undefined): string | null {
    if (!rawUrl) return null
    try {
        const parsed = new URL(rawUrl, typeof location !== "undefined" ? location.href : "http://dummy.base")
        const path = parsed.pathname.replace(/\/+$/, "") || "/"
        const idParams = ["v", "id", "video", "watch", "clip"]
            .map(k => {
                const v = parsed.searchParams.get(k)
                return v ? `${k}=${v}` : null
            })
            .filter(Boolean)
            .join("&")
        return `${parsed.origin}${path}${idParams ? `?${idParams}` : ""}`
    } catch (e) {
        return null
    }
}

/**
 * Give every popup row a stable, user-facing name and a filename that the app
 * will use as-is. Runs in the content script so it can read the page title and
 * player metadata; the names are carried in the click payload.
 */
export function applyMediaNaming(
    items: DownloadableMedia[],
    candidates: NamingCandidates,
): DownloadableMedia[] {
    if (items.length === 0) return items

    const distinctFileNames = new Set(
        items
            .map(i => cleanFileNameBase(i.fileName))
            .filter((name): name is string => Boolean(name)),
    )
    const used = new Map<string, number>()
    const named: DownloadableMedia[] = []

    for (const item of items) {
        const itemCandidates: NamingCandidates = {
            ...candidates,
            pageTitle: item.pageTitle ?? candidates.pageTitle,
            pageHost: hostFromUrl(item.pageUrl) ?? candidates.pageHost,
            fileName: item.fileName ?? candidates.fileName,
        }
        const pageBase = deriveBaseTitle(itemCandidates)
        const itemFileBase = cleanFileNameBase(item.fileName)
        const hostFallback = meaningfulRaw(itemCandidates.pageHost ?? itemCandidates.host)
        const isWeakPageBase = pageBase === "Video" || (hostFallback !== null && pageBase === hostFallback)

        let itemBase = pageBase
        if (itemFileBase && (
            (items.length > 1 && distinctFileNames.size > 1)
            || (item.hasExplicitFileName && distinctFileNames.size > 1)
            || isWeakPageBase
        )) {
            itemBase = itemFileBase
        }

        const extension = extensionForMedia(item)
        const count = (used.get(itemBase) ?? 0) + 1
        used.set(itemBase, count)
        if (items.length > 1 && count > 1) {
            itemBase = `${itemBase} (${count})`
        }
        named.push({
            ...item,
            extension,
            displayName: itemBase,
            suggestedFullName: buildSuggestedFullName(itemBase, extension),
            variants: item.variants?.map(variant => {
                const variantExtension = extensionForMedia(variant)
                const labelPart = variant.isAudioOnly
                    ? "Audio Only"
                    : (variant.resolution ?? (variant.bandwidth ? variant.bandwidth : null))
                const variantBase = labelPart ? `${itemBase} - ${labelPart}` : itemBase
                const fallbackQualityLabel = variant.qualityLabel
                    ?? variant.resolution
                    ?? (variant.isAudioOnly ? "Audio Only" : undefined)
                return {
                    ...variant,
                    extension: variantExtension,
                    qualityLabel: fallbackQualityLabel,
                    displayName: variantBase,
                    suggestedFullName: buildSuggestedFullName(variantBase, variantExtension),
                }
            }),
        })
    }
    return named
}

let bootPageKey: string | null = null
let bootOgTitle: string | null = null
let bootMetaTitle: string | null = null
let bootJsonLdTitle: string | null = null

function pickPrimaryVideoTitle(): string | null {
    let best: HTMLVideoElement | null = null
    let bestArea = -1
    const allVideos = querySelectorAllDeep<HTMLVideoElement>("video")
    for (const el of allVideos) {
        try {
            const rect = el.getBoundingClientRect()
            const area = rect.width * rect.height
            if (area > bestArea) {
                bestArea = area
                best = el
            }
        } catch (e) {
            if (!best) best = el
        }
    }
    const target = best ?? allVideos[0] ?? null
    if (!target) return null
    const raw = target.getAttribute("title") || target.getAttribute("aria-label") || null
    return meaningful(raw)
}

function readHeadingTitle(): string | null {
    const selectors = [
        "h1.ytd-watch-metadata yt-formatted-string",
        "h1.ytd-watch-metadata",
        "#title h1 yt-formatted-string",
        '[data-testid="video-title"]',
        "main h1",
        "article h1",
        "h1",
    ]
    for (const selector of selectors) {
        try {
            for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
                const text = el.textContent?.trim()
                if (!text || text.length > 180) continue
                const clean = meaningful(text)
                if (clean) return clean
            }
        } catch (e) {
            // ignore invalid selector in weird DOMs
        }
    }
    return null
}

function readPostTitle(activePlayer: Element | null): string | null {
    if (!activePlayer) return null

    // Reddit feed / post card (<shreddit-post post-title="..."> or slot="title")
    const redditPost = findAncestorComposed(activePlayer, "shreddit-post")
    if (redditPost) {
        const attrTitle = meaningful(redditPost.getAttribute("post-title"))
        if (attrTitle) return attrTitle
        const slotEl = redditPost.querySelector<HTMLElement>('[slot="title"], a[id^="post-title-"], h1')
        const slotText = meaningful(slotEl?.textContent)
        if (slotText) return slotText
    }

    // YouTube Shorts / inline feed card / Twitter article / generic post card
    const cardSelectors = [
        "ytd-reel-video-renderer",
        "ytd-rich-item-renderer",
        "ytd-video-renderer",
        'article[data-testid="tweet"]',
        "article",
        '[role="article"]',
        "figure",
    ]
    const titleSelectorsByCard = [
        ".ytShortsVideoTitleViewModelShortsVideoTitle",
        "h2.title",
        "#video-title",
        '[data-testid="tweetText"]',
        '[data-testid*="title" i]',
        "h1",
        "h2",
        "h3",
        "figcaption",
    ]
    for (const cardSel of cardSelectors) {
        const card = findAncestorComposed(activePlayer, cardSel)
        if (!card) continue
        for (const tSel of titleSelectorsByCard) {
            try {
                const el = card.querySelector<HTMLElement>(tSel)
                const raw = el?.textContent?.trim()
                if (!raw || raw.length > 180) continue
                const clean = meaningful(raw)
                if (clean) return clean
            } catch {
                // ignore
            }
        }
    }
    return null
}

/** Read title candidates from the live page. Content-script only. */
export function readNamingCandidates(
    pageUrl: string = location.href,
    activePlayer: Element | null = null,
): NamingCandidates {
    const meta = (selector: string): string | null => {
        try {
            return document.querySelector<HTMLMetaElement>(selector)?.content ?? null
        } catch (e) {
            return null
        }
    }
    const attrHref = (selector: string): string | null => {
        try {
            return document.querySelector<HTMLLinkElement>(selector)?.href ?? null
        } catch (e) {
            return null
        }
    }

    const rawOgTitle = meaningful(meta('meta[property="og:title"]') ?? meta('meta[name="twitter:title"]'))
    const rawMetaTitle = meaningful(meta('meta[name="title"]'))
    const videoTitle = pickPrimaryVideoTitle()

    let rawJsonLdTitle: string | null = null
    try {
        for (const script of Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'))) {
            const text = script.textContent
            if (!text) continue
            const parsed = JSON.parse(text)
            const nodes = Array.isArray(parsed) ? parsed : [parsed]
            for (const node of nodes) {
                const name = node?.["@type"] === "VideoObject" ? node?.name : null
                if (typeof name === "string" && name.trim()) {
                    rawJsonLdTitle = meaningful(name)
                    if (rawJsonLdTitle) break
                }
            }
            if (rawJsonLdTitle) break
        }
    } catch (e) {
        // invalid JSON-LD is common; ignore it
    }

    const currentKey = pageIdentityKey(pageUrl)
    if (bootPageKey === null && currentKey !== null) {
        bootPageKey = currentKey
        bootOgTitle = rawOgTitle
        bootMetaTitle = rawMetaTitle
        bootJsonLdTitle = rawJsonLdTitle
    }

    const ogUrlKey = pageIdentityKey(meta('meta[property="og:url"]'))
    const canonicalKey = pageIdentityKey(attrHref('link[rel="canonical"]'))
    const metaMatchesPage = (
        (ogUrlKey === null || currentKey === null || ogUrlKey === currentKey)
        && (canonicalKey === null || currentKey === null || canonicalKey === currentKey)
    )
    const navigatedInSpa = bootPageKey !== null && currentKey !== null && bootPageKey !== currentKey

    const ogTitle = metaMatchesPage && !(navigatedInSpa && rawOgTitle === bootOgTitle)
        ? rawOgTitle
        : null
    const metaTitle = metaMatchesPage && !(navigatedInSpa && rawMetaTitle === bootMetaTitle)
        ? rawMetaTitle
        : null
    const jsonLdTitle = metaMatchesPage && !(navigatedInSpa && rawJsonLdTitle === bootJsonLdTitle)
        ? rawJsonLdTitle
        : null

    let isSubframe = false
    try {
        isSubframe = window !== window.top
    } catch (e) {
        isSubframe = true
    }

    return {
        videoTitle,
        postTitle: readPostTitle(activePlayer),
        ogTitle,
        metaTitle,
        jsonLdTitle,
        documentTitle: document.title,
        headingTitle: readHeadingTitle(),
        isSubframe,
        host: hostFromUrl(pageUrl) ?? (location.hostname || null),
        url: pageUrl,
    }
}
