import {getUrlMediaHint} from "~/media/MediaUrlHints";

export type MediaRequestLogEntry = {
    url: string
    /** The frame that initiated the request (same-origin pages share this). */
    initiator: string | null
    referer: string | null
    documentUrl: string | null
    resourceType: string
    timestamp: number
}

const MAX_ENTRIES_PER_TAB = 100

/**
 * Small per-tab ring buffer of media-related requests. It lets the resolver find
 * the master playlist that a player fetched just before the variant it is
 * currently using, without guessing (and without trusting file names).
 */
class MediaRequestLog {
    private readonly entriesByTab = new Map<number, MediaRequestLogEntry[]>()

    add(tabId: number, entry: Omit<MediaRequestLogEntry, "timestamp"> & { timestamp?: number }): void {
        if (tabId < 0) return
        const list = this.entriesByTab.get(tabId) ?? []
        list.push({...entry, timestamp: entry.timestamp ?? Date.now()})
        if (list.length > MAX_ENTRIES_PER_TAB) {
            list.splice(0, list.length - MAX_ENTRIES_PER_TAB)
        }
        this.entriesByTab.set(tabId, list)
    }

    get(tabId: number): readonly MediaRequestLogEntry[] {
        return this.entriesByTab.get(tabId) ?? []
    }

    clear(tabId: number): void {
        this.entriesByTab.delete(tabId)
    }
}

export const mediaRequestLog = new MediaRequestLog()

/** Common entry-point names, checked only when the request log has no candidate. */
export const COMMON_MASTER_NAMES = [
    "playlist.m3u8",
    "master.m3u8",
    "index.m3u8",
    "manifest.m3u8",
]

export type MasterCandidate = {
    url: string
    source: "request-log" | "guess"
}

function normalizeUrl(raw: string): string {
    try {
        const parsed = new URL(raw, "http://dummy.base")
        parsed.hash = ""
        return parsed.toString()
    } catch (e) {
        return raw
    }
}

function directoryOf(raw: string): string {
    try {
        const parsed = new URL(raw, "http://dummy.base")
        const path = parsed.pathname
        return path.slice(0, path.lastIndexOf("/") + 1)
    } catch (e) {
        return "/"
    }
}

function originOf(raw: string): string | null {
    try {
        return new URL(raw, "http://dummy.base").origin
    } catch (e) {
        return null
    }
}

function parentDirectory(directory: string): string | null {
    if (!directory || directory === "/") return null
    const trimmed = directory.endsWith("/") ? directory.slice(0, -1) : directory
    const parent = trimmed.slice(0, trimmed.lastIndexOf("/") + 1)
    return parent && parent !== directory ? parent : null
}

function joinUrl(origin: string, directory: string, name: string): string | null {
    try {
        return new URL(directory + name, origin).toString()
    } catch (e) {
        return null
    }
}

/**
 * Build a bounded, de-duplicated candidate list for the master playlist of a
 * captured variant. Request-log entries seen earlier in the same player/frame
 * win over guessed names.
 */
export function findMasterCandidates(
    variantUrl: string,
    requestLog: readonly MediaRequestLogEntry[],
): MasterCandidate[] {
    const origin = originOf(variantUrl)
    if (!origin) return []
    const variantKey = normalizeUrl(variantUrl)
    const variantDirectory = directoryOf(variantUrl)
    const seen = new Set<string>([variantKey])
    const candidates: MasterCandidate[] = []

    const addCandidate = (raw: string | null, source: MasterCandidate["source"]) => {
        if (!raw) return
        if (originOf(raw) !== origin) return
        const key = normalizeUrl(raw)
        if (seen.has(key)) return
        seen.add(key)
        candidates.push({url: raw, source})
    }

    // 1. Earlier requests from the same player/frame, closest first.
    const earlier = requestLog
        .filter(entry => normalizeUrl(entry.url) !== variantKey)
        .filter(entry => !getUrlMediaHint(entry.url).segment)
        .filter(entry => {
            const hint = getUrlMediaHint(entry.url)
            // Never treat a DASH manifest/segment as an HLS master.
            return hint.manifest !== "dash"
        })
        .sort((a, b) => b.timestamp - a.timestamp)
    for (const entry of earlier) {
        const entryOrigin = originOf(entry.url)
        if (entryOrigin !== origin) continue
        const sameDirectory = directoryOf(entry.url) === variantDirectory
        const hint = getUrlMediaHint(entry.url)
        const looksLikeManifest = hint.manifest === "hls"
            || hint.extension === null
            || COMMON_MASTER_NAMES.some(name =>
                entry.url.split(/[?#]/)[0].toLowerCase().endsWith(name),
            )
        if (!sameDirectory && !looksLikeManifest) {
            continue
        }
        addCandidate(entry.url, "request-log")
        if (candidates.length >= 8) break
    }

    // 2. Known entry-point names in the same directory, then one level up.
    const directories = [variantDirectory]
    const parent = parentDirectory(variantDirectory)
    if (parent) directories.push(parent)
    for (const directory of directories) {
        for (const name of COMMON_MASTER_NAMES) {
            addCandidate(joinUrl(origin, directory, name), "guess")
        }
    }

    return candidates.slice(0, 12)
}
