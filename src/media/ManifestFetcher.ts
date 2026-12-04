import {classifyManifestText} from "~/media/ManifestClassifier";
import {getNormalizedContentType} from "~/utils/HeaderUtils";
import {getUrlMediaHint} from "~/media/MediaUrlHints";

const TIMEOUT_MS = 4_000
const MAX_BODY_BYTES = 128 * 1024
const MAX_RANGE_BYTES = 64 * 1024
const CACHE_TTL_MS = 5 * 60 * 1_000
const FAILURE_TTL_MS = 30 * 1_000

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
    "range",
])

export type FetchedManifest = {
    url: string
    /** Final URL after redirects. */
    finalUrl: string
    contentType: string
    text: string
    classification: ReturnType<typeof classifyManifestText>
}

type CacheEntry = {
    result: FetchedManifest | null
    at: number
    ttl: number
}

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<FetchedManifest | null>>()

function cacheKey(url: string): string {
    try {
        const parsed = new URL(url, "http://dummy.base")
        parsed.hash = ""
        return parsed.toString()
    } catch (e) {
        return url
    }
}

async function readLimitedText(response: Response): Promise<string> {
    const body = response.body
    if (!body) return ""
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let received = 0
    let text = ""
    try {
        while (received < MAX_BODY_BYTES) {
            const {done, value} = await reader.read()
            if (done) break
            received += value.byteLength
            text += decoder.decode(value, {stream: true})
        }
    } finally {
        try {
            await reader.cancel()
        } catch (e) {
            // already done
        }
    }
    return text + decoder.decode()
}

/**
 * Fetch only the first few KB of a manifest and classify it by content.
 * Results (including failures) are cached so the same URL is never fetched
 * twice while the page is open.
 */
export function fetchManifestClassification(
    url: string,
    requestHeaders?: Record<string, string> | null,
): Promise<FetchedManifest | null> {
    const key = cacheKey(url)
    const cached = cache.get(key)
    if (cached && Date.now() - cached.at < cached.ttl) {
        return Promise.resolve(cached.result)
    }
    const existing = inFlight.get(key)
    if (existing) {
        return existing
    }
    const task = runFetch(url, requestHeaders, key)
    inFlight.set(key, task)
    return task.finally(() => {
        if (inFlight.get(key) === task) {
            inFlight.delete(key)
        }
    })
}

async function runFetch(
    url: string,
    requestHeaders: Record<string, string> | null | undefined,
    key: string,
): Promise<FetchedManifest | null> {
    const headers = new Headers()
    Object.entries(requestHeaders ?? {}).forEach(([name, value]) => {
        if (value && !FORBIDDEN_REQUEST_HEADERS.has(name.toLowerCase())) {
            headers.set(name, value)
        }
    })
    headers.set("Range", `bytes=0-${MAX_RANGE_BYTES - 1}`)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
        const response = await fetch(url, {
            headers,
            signal: controller.signal,
            credentials: "include",
            redirect: "follow",
            cache: "no-store",
        })
        if (response.status < 200 || response.status >= 300) {
            cache.set(key, {result: null, at: Date.now(), ttl: FAILURE_TTL_MS})
            return null
        }
        const contentType = getNormalizedContentType(response.headers)
        const text = await readLimitedText(response)
        const hint = getUrlMediaHint(url)
        const dashHint = hint.manifest === "dash"
            || contentType.includes("dash+xml")
            || contentType.includes("xml")
        const classification = classifyManifestText(text, {dashHint})
        const result: FetchedManifest = {
            url,
            finalUrl: response.url || url,
            contentType,
            text,
            classification,
        }
        cache.set(key, {result, at: Date.now(), ttl: CACHE_TTL_MS})
        return result
    } catch (e) {
        cache.set(key, {result: null, at: Date.now(), ttl: FAILURE_TTL_MS})
        return null
    } finally {
        clearTimeout(timer)
        controller.abort()
    }
}

/** Used by the dev debug log and tests; clears per-page cache state. */
export function clearManifestCache(): void {
    cache.clear()
    inFlight.clear()
}
