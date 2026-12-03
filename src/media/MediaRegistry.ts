import browser from "webextension-polyfill";
import {InterceptedMediaResult} from "~/linkgrabber/LinkGrabberResponse";
import {OnMediaInterceptedFromRequestListener} from "~/media/OnMediaInterceptedFromRequestListener";
import {DownloadableMedia, MediaOnTab, MediaVerification} from "~/media/MediaOnTab";
import {probeMedia} from "~/media/MediaProbe";
import {sendMessage} from "webext-bridge/background";
import * as HLSUtils from "~/media/HLSUtils"
import {DefinedCommands} from "~/message/Commands";
import {DetectedMediaMessage} from "~/message/DetectedMedia";
import {mediaRequestLog} from "~/media/MediaRequestLog";
import {clearManifestCache} from "~/media/ManifestFetcher";

type TabMediaState = {
    mediaOnTab: MediaOnTab
    list: DownloadableMedia[]
    generation: number
    navigationGeneration: number
    verificationByUrl: Record<string, MediaVerification>
    lastNavigationUrl: string | null
}

export class MediaRegistry implements OnMediaInterceptedFromRequestListener {
    private readonly tabsMap: Record<number, TabMediaState | undefined> = {}

    constructor() {
        HLSUtils.parseHLSSilently()
    }

    private getOrCreateState(tabId: number): TabMediaState {
        let state = this.tabsMap[tabId]
        if (!state) {
            state = {
                mediaOnTab: new MediaOnTab(
                    tabId,
                    {
                        onListUpdated: (list) => this.onListUpdated(tabId, list),
                    },
                    () => mediaRequestLog.get(tabId),
                ),
                list: [],
                generation: 0,
                navigationGeneration: 0,
                verificationByUrl: {},
                lastNavigationUrl: null,
            }
            this.tabsMap[tabId] = state
        }
        return state
    }

    /** Last known snapshot, replayed when a content script boots (e.g. after reload). */
    getDetectedMediaForTab(tabId: number): DetectedMediaMessage | null {
        const state = this.tabsMap[tabId]
        if (!state) {
            return null
        }
        return {
            generation: state.generation,
            items: state.list,
        }
    }

    /**
     * Reset before new response headers arrive. tabs.onUpdated fires too late,
     * which let fast/cached media responses leak into the previous page's list.
     */
    private resetTab(tabId: number, navigationUrl: string | null) {
        const state = this.tabsMap[tabId]
        if (!state) {
            return
        }
        if (navigationUrl !== null && state.lastNavigationUrl === navigationUrl) {
            return
        }
        state.lastNavigationUrl = navigationUrl
        state.generation++
        state.navigationGeneration++
        state.verificationByUrl = {}
        state.list = []
        state.mediaOnTab.reset()
        mediaRequestLog.clear(tabId)
        clearManifestCache()
    }

    boot() {
        browser.webRequest.onBeforeRequest.addListener(
            (details) => {
                if (details.tabId >= 0 && details.type === "main_frame") {
                    this.resetTab(details.tabId, details.url)
                }
            },
            {urls: ["*://*/*"], types: ["main_frame"]},
        )
        browser.tabs.onRemoved.addListener(
            (tabId, _) => {
                const state = this.tabsMap[tabId]
                if (!state) {
                    return
                }
                state.mediaOnTab.close()
                delete this.tabsMap[tabId]
                mediaRequestLog.clear(tabId)
                clearManifestCache()
            }
        )
        // SPA / same-document navigation has no main_frame request.
        browser.tabs.onUpdated.addListener(
            (tabId, changeInfo, _) => {
                if (!changeInfo.url) {
                    return
                }
                this.resetTab(tabId, changeInfo.url)
            }
        )
    }

    async onMediaDetected(tabId: number, mediaResult: InterceptedMediaResult) {
        if (tabId < 0) {
            return
        }
        await this.getOrCreateState(tabId).mediaOnTab.process(mediaResult)
    }

    private onListUpdated(tabId: number, list: DownloadableMedia[]) {
        const state = this.tabsMap[tabId]
        if (!state) {
            return
        }
        state.list = list.map(item => ({
            ...item,
            verification: state.verificationByUrl[item.uri],
        }))
        state.generation++
        sendMessage(
            DefinedCommands.DOWNLOADABLE_MEDIA_DETECTED,
            {
                generation: state.generation,
                items: state.list,
            } satisfies DetectedMediaMessage,
            {
                tabId: tabId,
                context: "content-script"
            }
        )
        // Push the list first; verification arrives in a follow-up snapshot.
        void this.probePending(tabId, state.navigationGeneration)
    }

    private async probePending(tabId: number, navigationGeneration: number) {
        const state = this.tabsMap[tabId]
        if (!state || state.navigationGeneration !== navigationGeneration) {
            return
        }
        const pending = state.list.filter(
            item => item.type === "http"
                && !item.protected
                && !item.requiresYtDlp
                && !state.verificationByUrl[item.uri]
        )
        for (const item of pending) {
            const result = await probeMedia(tabId, item)
            const current = this.tabsMap[tabId]
            if (!current || current.navigationGeneration !== navigationGeneration) {
                // The page navigated while the probe was in flight.
                return
            }
            current.verificationByUrl[item.uri] = result
            this.onListUpdated(
                tabId,
                current.list.map(({verification, ...item}) => item),
            )
        }
    }
}

export const mediaRegistry = new MediaRegistry()
