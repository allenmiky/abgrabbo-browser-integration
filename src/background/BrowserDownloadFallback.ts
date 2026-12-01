import browser from "webextension-polyfill"
import {onNativeMessagingEvent} from "~/backend/Backend"
import {DownloadRequestItem} from "~/interfaces/DownloadRequestItem"

export type AppDownloadFailedEvent = {
    clientToken: string
    link: string
    name: string | null
    message: string | null
    phase: string
}

const MAX_TRACKED_REQUESTS = 50
const FAILURES_BEFORE_FALLBACK = 2

const requestsByToken = new Map<string, DownloadRequestItem[]>()
const failuresByKey = new Map<string, number>()

function makeToken(): string {
    const random = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`
    return `C_${random}`
}

/** Remember a request so app failure events can be matched back to it. */
export function registerBrowserFallback(items: DownloadRequestItem[]): string {
    const token = makeToken()
    requestsByToken.set(token, items)
    if (requestsByToken.size > MAX_TRACKED_REQUESTS) {
        const oldest = requestsByToken.keys().next().value
        if (oldest) requestsByToken.delete(oldest)
    }
    return token
}

export function bootBrowserDownloadFallback() {
    onNativeMessagingEvent((message) => {
        if (message.content.action !== "download_failed") return
        let event: AppDownloadFailedEvent
        try {
            event = JSON.parse(message.content.payload)
        } catch (e) {
            console.warn("grabbo: invalid download_failed event", e)
            return
        }
        handleAppDownloadFailed(event)
    })
}

function handleAppDownloadFailed(event: AppDownloadFailedEvent) {
    const items = requestsByToken.get(event.clientToken)
    if (!items?.length) return
    const item = items.find(i => i.link === event.link) ?? items[0]
    if (item.type !== "http") return

    const key = `${event.clientToken}|${item.link}`
    const failures = (failuresByKey.get(key) ?? 0) + 1
    failuresByKey.set(key, failures)
    if (failures < FAILURES_BEFORE_FALLBACK) return

    // One fallback per request, even if the app emits another late event.
    if (failures > FAILURES_BEFORE_FALLBACK) return
    requestsByToken.delete(event.clientToken)
    void startBrowserDownload(item)
}

function toSafeFilename(item: DownloadRequestItem): string {
    const fromUrl = (() => {
        try {
            return decodeURIComponent(new URL(item.link).pathname.split("/").pop() ?? "")
        } catch {
            return ""
        }
    })()
    const raw = (item.suggestedName || fromUrl || "download")
        .replace(/[/\\:*?"<>|]/g, "_")
        .trim()
    return raw.slice(0, 120) || "download"
}

async function startBrowserDownload(item: DownloadRequestItem) {
    try {
        // Let the browser use its own profile cookies/proxy for this retry.
        // That is exactly what the signed URL was generated for.
        await browser.downloads.download({
            url: item.link,
            filename: toSafeFilename(item),
            conflictAction: "uniquify",
        })
        notify(
            browser.i18n.getMessage("browser_fallback_title"),
            browser.i18n.getMessage("browser_fallback_started"),
        )
    } catch (e) {
        console.warn("grabbo: browser download fallback failed", e)
        notify(
            browser.i18n.getMessage("browser_fallback_title"),
            browser.i18n.getMessage("browser_fallback_failed"),
        )
    }
}

function notify(title: string, message: string) {
    try {
        browser.notifications?.create({
            type: "basic",
            iconUrl: browser.runtime.getURL("icons/icon-128.png"),
            title,
            message,
        })
    } catch (e) {
        console.warn("grabbo: can't show fallback notification", e)
    }
}
