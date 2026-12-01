import type {DownloadableMedia} from "~/media/MediaOnTab";
import {getExtensionFromContentType} from "~/media/MultiMediaUtils";

const SCAN_DEBOUNCE_MS = 250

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

/**
 * Read media URLs that never show up as a webRequest (e.g. src assigned via
 * JavaScript, or a <source> the player picked without fetching in the tab).
 * Only feeds the popup list — never auto-sends anything to the app.
 */
export function scanDomMedia(): DownloadableMedia[] {
    const results: DownloadableMedia[] = []
    const seen = new Set<string>()

    const add = (raw: string, typeHint: string | null, nameHint: string | null) => {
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
        const extension = extensionFromUrl(uri) ?? getExtensionFromContentType(typeHint ?? "")
        if (!extension) {
            return
        }
        seen.add(uri)

        const name = nameHint?.trim() || document.title?.trim() || "Media"
        const isManifest = extension === "m3u8" || extension === "mpd"
        results.push({
            type: extension === "m3u8" ? "hls" : "http",
            uri,
            extension,
            displayName: name,
            suggestedFullName: `${name}-${shortHash(uri)}.${extension}`,
            // A bare DASH manifest is not a video file.
            requiresYtDlp: extension === "mpd" || undefined,
        })
    }

    const mediaElements = Array.from(document.querySelectorAll<HTMLMediaElement>("video, audio"))
    for (const el of mediaElements) {
        const nameHint = el.getAttribute("title") || el.getAttribute("aria-label")
        const src = el.getAttribute("src")
        if (src) {
            add(src, el.getAttribute("type"), nameHint)
        }
        for (const source of Array.from(el.querySelectorAll<HTMLSourceElement>("source"))) {
            const sourceSrc = source.getAttribute("src")
            if (sourceSrc) {
                add(sourceSrc, source.getAttribute("type"), nameHint)
            }
        }
    }

    // Players often set currentSrc via JS without an src attribute in markup.
    for (const el of mediaElements) {
        const currentSrc = (el as HTMLMediaElement & {currentSrc?: string}).currentSrc
        if (currentSrc) {
            add(currentSrc, null, el.getAttribute("title") || el.getAttribute("aria-label"))
        }
    }

    return results
}

export function bootDomMediaDetection(
    onChange: (items: DownloadableMedia[]) => void,
): () => void {
    let previous = ""
    let disposed = false
    let timer: number | undefined

    const evaluate = () => {
        if (disposed) return
        const items = scanDomMedia()
        const signature = items.map(i => `${i.uri}|${i.extension}`).join("\n")
        if (signature === previous) return
        previous = signature
        onChange(items)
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
