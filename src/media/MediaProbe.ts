import type {DownloadableMedia, MediaVerification} from "~/media/MediaOnTab";

const TIMEOUT_MS = 1_500
const MAX_CONCURRENT_PER_TAB = 3
const CACHE_TTL_MS = 5 * 60 * 1_000

const cache = new Map<string, { result: MediaVerification, at: number }>()
const inFlight = new Map<string, Promise<MediaVerification>>()
const activeByTab = new Map<number, number>()
const waitingByTab = new Map<number, Array<() => void>>()

// Browsers refuse to let extensions set these on fetch().
const FORBIDDEN_REQUEST_HEADERS = new Set([
    "host",
    "cookie",
    "cookie2",
    "origin",
    "referer",
    "content-length",
    "connection",
    "proxy-authorization",
    "upgrade",
    "range", // we set our own
])

async function acquire(tabId: number) {
    const active = activeByTab.get(tabId) ?? 0
    if (active < MAX_CONCURRENT_PER_TAB) {
        activeByTab.set(tabId, active + 1)
        return
    }
    await new Promise<void>(resolve => {
        const queue = waitingByTab.get(tabId) ?? []
        queue.push(resolve)
        waitingByTab.set(tabId, queue)
    })
}

function release(tabId: number) {
    const next = waitingByTab.get(tabId)?.shift()
    if (next) {
        // Hand the occupied slot straight to the next waiter (no race window).
        next()
        return
    }
    activeByTab.set(tabId, Math.max(0, (activeByTab.get(tabId) ?? 1) - 1))
}

async function runProbe(tabId: number, media: DownloadableMedia): Promise<MediaVerification> {
    await acquire(tabId)
    try {
        // Another probe may have filled the cache while we waited for a slot.
        const raced = cache.get(media.uri)
        if (raced && Date.now() - raced.at < CACHE_TTL_MS) {
            return raced.result
        }

        const headers = new Headers()
        Object.entries(media.requestHeaders ?? {}).forEach(([name, value]) => {
            if (value && !FORBIDDEN_REQUEST_HEADERS.has(name.toLowerCase())) {
                headers.set(name, value)
            }
        })
        headers.set("Range", "bytes=0-0")

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
        let result: MediaVerification = "unverified"
        try {
            // Runs in the background with host permissions, so cross-origin CDNs
            // are not blocked by CORS (unlike a fetch from a content script).
            const response = await fetch(media.uri, {
                headers,
                signal: controller.signal,
                credentials: "include",
                redirect: "follow",
                cache: "no-store",
            })
            result = response.status === 206 ? "verified" : "unverified"
        } catch (e) {
            // Timeout, CORS, network failure, non-206 status ... all unverified.
            result = "unverified"
        } finally {
            // We only needed the status line; never download the body.
            controller.abort()
            clearTimeout(timer)
        }

        cache.set(media.uri, {result, at: Date.now()})
        return result
    } finally {
        release(tabId)
    }
}

/**
 * Ask for a single byte. 206 is the only real signal that the URL serves media
 * ranges. Failures stay visible as "unverified" — entries are never hidden.
 */
export function probeMedia(tabId: number, media: DownloadableMedia): Promise<MediaVerification> {
    const cached = cache.get(media.uri)
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        return Promise.resolve(cached.result)
    }
    const existing = inFlight.get(media.uri)
    if (existing) {
        return existing
    }
    const task = runProbe(tabId, media)
    inFlight.set(media.uri, task)
    return task.finally(() => {
        if (inFlight.get(media.uri) === task) {
            inFlight.delete(media.uri)
        }
    })
}
