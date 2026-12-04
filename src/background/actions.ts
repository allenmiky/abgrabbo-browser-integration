import {DownloadRequestHeaders, DownloadRequestItem} from "~/interfaces/DownloadRequestItem";
import * as backend from "~/backend/Backend";
import {AppApiError, NetworkError} from "~/backend/BackendError";
import * as DialogUtils from "~/utils/DialogUtil";
import browser from "webextension-polyfill";
import {defaultDownloadRequestOptions, DownloadRequestOptions} from "~/interfaces/DownloadRequestOptions";
import {getLatestConfig} from "~/configs/Config";
import {run} from "~/utils/ScopeFunctions";
import {getBrowserProxy} from "~/utils/BrowserProxy";
import {registerBrowserFallback} from "~/background/BrowserDownloadFallback";
import {collectCookiesNetscape} from "~/utils/CookiesUtil";
import type {ProbeQualitiesResponse} from "~/backend/IAppApi";

const PROBE_CACHE_TTL_MS = 5 * 60 * 1_000
const probeCache = new Map<string, { at: number, response: ProbeQualitiesResponse }>()
const probeInFlight = new Map<string, Promise<ProbeQualitiesResponse>>()

function mergeProbeHeaders(
    baseHeaders: DownloadRequestHeaders | null,
    extraHeaders: DownloadRequestHeaders | null | undefined,
    downloadPage?: string | null,
): DownloadRequestHeaders | null {
    const merged: DownloadRequestHeaders = {...(baseHeaders ?? {})}
    if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) {
            if (v) merged[k] = v
        }
    }
    const hasReferer = Object.keys(merged).some(k => k.toLowerCase() === "referer")
    if (!hasReferer && downloadPage && /^https?:/i.test(downloadPage)) {
        merged["Referer"] = downloadPage
    }
    return Object.keys(merged).length > 0 ? merged : null
}

export async function probePageQualities(
    link: string,
    downloadPage?: string | null,
    extraHeaders?: DownloadRequestHeaders | null,
): Promise<ProbeQualitiesResponse> {
    const trimmed = link?.trim()
    if (!trimmed) return {qualities: []}
    const cached = probeCache.get(trimmed)
    if (cached && Date.now() - cached.at < PROBE_CACHE_TTL_MS) {
        return cached.response
    }
    const existing = probeInFlight.get(trimmed)
    if (existing) {
        return existing
    }
    const task = (async (): Promise<ProbeQualitiesResponse> => {
        try {
            const config = getLatestConfig()
            const [ytCookies, baseHeaders, browserProxy] = await Promise.all([
                collectCookiesNetscape(downloadPage || trimmed),
                config.sendHeaders ? getHeadersForUrl(trimmed) : Promise.resolve(null),
                getBrowserProxy(),
            ])
            const headers = config.sendHeaders
                ? mergeProbeHeaders(baseHeaders, extraHeaders, downloadPage)
                : (extraHeaders ?? null)
            const response = await backend.probeQualities({
                link: trimmed,
                headers,
                ytCookies,
                browserProxy,
            })
            if (response.qualities.length > 0) {
                probeCache.set(trimmed, {at: Date.now(), response})
            }
            return response
        } catch {
            return {qualities: []}
        } finally {
            probeInFlight.delete(trimmed)
        }
    })()
    probeInFlight.set(trimmed, task)
    return task
}

export async function addDownload(
    data: DownloadRequestItem[],
) {
    const config = getLatestConfig()
    const options: DownloadRequestOptions = {...defaultDownloadRequestOptions}
    if (config.silentAddDownload) {
        options.silentAdd = true
        options.silentStart = config.silentStartDownload
    }
    // Use the browser's own proxy for this download when we can read it, so
    // IP-bound signed URLs keep matching the browser's egress IP.
    const browserProxy = await getBrowserProxy()
    const items = browserProxy
        ? data.map(item => ({...item, browserProxy: item.browserProxy ?? browserProxy}))
        : data
    options.clientToken = registerBrowserFallback(items)
    const response = !!await usingBackend(async () => {
        return await backend.addDownload(items, options)
    });
    if (response && config.silentAddDownload && items.length == 1) {
        run(() => {
            try {
                browser.notifications?.create({
                    type: "basic",
                    iconUrl: browser.runtime.getURL("icons/icon-128.png"),
                    title: browser.i18n.getMessage("abdm_notification_title"),
                    message: browser.i18n.getMessage("abdm_notification_download_captured_silently")
                })
            } catch (e) {
                console.log("can't send notifications")
            }
        })
    }
    return response
}

export async function getHeadersForUrls(urls: string[]) {
    return Promise.all(urls.map(async url => {
        return await getHeadersForUrl(url)
    }));
}

export async function getHeadersForUrl(
    url: string,
): Promise<DownloadRequestHeaders | null> {
    try {
        let headers: DownloadRequestHeaders = {}
        const cookie = (await browser.cookies.getAll({
            url: url,
        })).map((cookie) => {
            return `${cookie.name}=${cookie.value}`
        }).join("; ")
        headers["Cookie"] = cookie
        headers["Host"] = new URL(url).host
        headers["User-Agent"] = navigator.userAgent
        return headers
    } catch (e) {
        console.log(e)
        return null
    }
}

async function usingBackend<T>(block: () => T) {
    try {
        return await block()
    } catch (e) {
        if (e instanceof AppApiError) {
            const friendlyNote = browser.i18n.getMessage("connection_error_api_error")
            const loggableReason = e.toLoggableString()
            await DialogUtils.showAlertInCurrentTab(
                `${friendlyNote}\n${loggableReason}`
            )
        } else if (e instanceof NetworkError) {
            await DialogUtils.showAlertInCurrentTab(
                browser.i18n.getMessage("connection_error_network_error")
            )
        }
        console.log("Error when using backend api", e)
    }
}

