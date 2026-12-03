import type {DownloadableMedia} from "~/media/MediaOnTab";
import {getExtensionFromContentType} from "~/media/MultiMediaUtils";
import {getUrlMediaHint} from "~/media/MediaUrlHints";
import {querySelectorAllDeep} from "~/utils/DomQuery";

const SCAN_DEBOUNCE_MS = 250

function fileNameWithoutExtFromUrl(url: string): string | null {
    const clean = url.split(/[?#]/)[0]
    const file = clean.split("/").pop() ?? ""
    if (!file) return null
    try {
        const decoded = decodeURIComponent(file)
        const dot = decoded.lastIndexOf(".")
        return (dot > 0 ? decoded.slice(0, dot) : decoded).trim() || null
    } catch {
        const dot = file.lastIndexOf(".")
        return (dot > 0 ? file.slice(0, dot) : file).trim() || null
    }
}

function extensionFromUrl(url: string): string | null {
    const clean = url.split(/[?#]/)[0]
    const file = clean.split("/").pop() ?? ""
    const match = file.match(/\.([a-z0-9]{1,5})$/i)
    return match ? match[1].toLowerCase() : null
}

function shortHash(url: string, length = 6): string {
    let hash = 0
    for (let i = 0; i < url.length; i++) {
        hash = (hash * 31 + url.charCodeAt(i)) >>> 0
    }
    let out = ""
    for (let i = 0; i < length; i++) {
        out = String.fromCharCode(97 + (hash % 26)) + out
        hash = Math.floor(hash / 26)
    }
    return out
}

export type DomMediaScan = {
    items: DownloadableMedia[]
    /** The page contains a <video> element. */
    hasVideoElement: boolean
    /**
     * That video is fed by a blob:/data:/MediaSource stream (MSE). Its bytes are
     * fetched as HLS/DASH segments, so there is no single download URL. This is
     * the signal that the page needs the page-level yt-dlp fallback.
     */
    hasInlineVideo: boolean
}

function isInlineStreamUrl(url: string | null | undefined): boolean {
    return !!url && /^(blob:|data:|mediasource:)/i.test(url)
}

function videoUsesInlineStream(el: HTMLVideoElement): boolean {
    try {
        if (el.srcObject) {
            // A live camera/screen-capture stream is not a downloadable video.
            // MediaSource/Blob providers are the MSE-based ones we care about.
            if (typeof MediaStream !== "undefined" && el.srcObject instanceof MediaStream) {
                return false
            }
            return true
        }
    } catch (e) {
        // srcObject can throw in some sandboxed frames
    }
    return isInlineStreamUrl(el.getAttribute("src")) || isInlineStreamUrl(el.currentSrc)
}

/**
 * Read media URLs that never show up as a webRequest (e.g. src assigned via
 * JavaScript, or a <source> the player picked without fetching in the tab).
 * Only feeds the popup list — never auto-sends anything to the app.
 */
export function scanDomMedia(): DomMediaScan {
    const results: DownloadableMedia[] = []
    const seen = new Set<string>()
    let hasVideoElement = false
    let hasInlineVideo = false

    const add = (raw: string, typeHint: string | null, nameHint: string | null, tagKind: "video" | "audio") => {
        if (!raw) return
        let uri: string
        try {
            uri = new URL(raw, document.baseURI).href
        } catch (e) {
            return
        }
        // blob:/data: URLs are in-memory player streams, not downloadable files.
        if (!/^https?:\/\//i.test(uri) || seen.has(uri)) {
            return
        }
        const urlHint = getUrlMediaHint(uri)
        if (urlHint.segment) {
            return
        }
        let extension = extensionFromUrl(uri) ?? getExtensionFromContentType(typeHint ?? "")
        if (!extension && urlHint.extension) {
            extension = urlHint.extension
        }
        const kindFromType = typeHint?.toLowerCase().startsWith("video/") ? "video"
            : typeHint?.toLowerCase().startsWith("audio/") ? "audio"
                : null
        if (!extension) {
            // Signed/extension-less DOM source: trust the element or the URL shape.
            const kind = kindFromType ?? (urlHint.kind === "video" || urlHint.kind === "audio" ? urlHint.kind : null)
            if (urlHint.manifest === "hls") extension = "m3u8"
            else if (urlHint.manifest === "dash") extension = "mpd"
            else extension = kind === "audio" || tagKind === "audio" ? "m4a" : "mp4"
        }
        seen.add(uri)

        const name = nameHint?.trim() || document.title?.trim() || "Media"
        const isManifest = extension === "m3u8" || extension === "mpd"
        // Trust an explicit type first, then the URL, then the element that referenced it.
        const mediaKind = kindFromType
            ?? (urlHint.kind === "video" || urlHint.kind === "audio" ? urlHint.kind : null)
            ?? (isManifest ? undefined : tagKind)
        results.push({
            type: extension === "m3u8" ? "hls" : "http",
            uri,
            extension,
            fileName: fileNameWithoutExtFromUrl(uri) ?? undefined,
            displayName: name,
            suggestedFullName: `${name}-${shortHash(uri)}.${extension}`,
            mediaKind,
            isAudioOnly: mediaKind === "audio" || undefined,
            // A bare DASH manifest is not a video file.
            requiresYtDlp: extension === "mpd" || undefined,
        })
    }

    const mediaElements = querySelectorAllDeep<HTMLMediaElement>("video, audio")
    for (const el of mediaElements) {
        const tagKind: "video" | "audio" = el.tagName.toLowerCase() === "video" ? "video" : "audio"
        if (tagKind === "video") {
            hasVideoElement = true
            if (videoUsesInlineStream(el as HTMLVideoElement)) {
                hasInlineVideo = true
            }
        }
        const nameHint = el.getAttribute("title") || el.getAttribute("aria-label")
        const src = el.getAttribute("src")
        if (src) {
            add(src, el.getAttribute("type"), nameHint, tagKind)
        }
        for (const source of Array.from(el.querySelectorAll<HTMLSourceElement>("source"))) {
            const sourceSrc = source.getAttribute("src")
            if (sourceSrc) {
                add(sourceSrc, source.getAttribute("type"), nameHint, tagKind)
            }
        }
    }

    // Players often set currentSrc via JS without an src attribute in markup.
    for (const el of mediaElements) {
        const currentSrc = (el as HTMLMediaElement & {currentSrc?: string}).currentSrc
        if (currentSrc) {
            const tagKind: "video" | "audio" = el.tagName.toLowerCase() === "video" ? "video" : "audio"
            add(currentSrc, null, el.getAttribute("title") || el.getAttribute("aria-label"), tagKind)
        }
    }

    return {items: results, hasVideoElement, hasInlineVideo}
}

export function bootDomMediaDetection(
    onChange: (scan: DomMediaScan) => void,
): () => void {
    let previous = ""
    let disposed = false
    let timer: number | undefined

    const evaluate = () => {
        if (disposed) return
        const scan = scanDomMedia()
        const signature = `${scan.hasVideoElement}|${scan.hasInlineVideo}\n`
            + scan.items.map(i => `${i.uri}|${i.extension}`).join("\n")
        if (signature === previous) return
        previous = signature
        onChange(scan)
    }

    const schedule = () => {
        if (disposed || timer !== undefined) return
        timer = window.setTimeout(() => {
            timer = undefined
            evaluate()
        }, SCAN_DEBOUNCE_MS)
    }

    const onNavigation = () => {
        // Force a fresh callback even if the same URLs reappear on a new page.
        previous = ""
        schedule()
    }

    const observer = new MutationObserver(schedule)
    observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src", "type"],
    })

    window.addEventListener("popstate", onNavigation)
    window.addEventListener("hashchange", onNavigation)
    evaluate() // document_start may still have an empty DOM; observer handles it

    return () => {
        disposed = true
        observer.disconnect()
        if (timer !== undefined) {
            window.clearTimeout(timer)
        }
        window.removeEventListener("popstate", onNavigation)
        window.removeEventListener("hashchange", onNavigation)
    }
}
