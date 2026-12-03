import {getLinksFromSelection} from "~/utils/LinkExtractor";
import * as selectionPopup from "~/popup/selection/SelectionPopup";
import * as MediaPopup from "~/popup/media/MediaSelectionPopup";
import {debounce} from "~/utils/Debaunce";
import * as mousePosition from "~/utils/MouseUtil"
import * as HoldingKeyTracker from "~/utils/HoldingKeyTracker"
import * as Configs from "~/configs/Config"
import {run} from "~/utils/ScopeFunctions";
import {onMessage} from "webext-bridge/content-script"
import browser from "webextension-polyfill";
import {createAlertStringForMyExtension} from "~/utils/AlertMessageCreator";
import {addDownloads, addYtDlpPageDownload} from "~/contentscripts/AddDownloads";
import {sendMessage} from "webext-bridge/content-script";
import {DefinedCommands} from "~/message/Commands";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import ContentScriptEntryType from "~/utils/EntryPointTypes/ContentScript/ContentScriptEntryType";
import type {DownloadableMedia} from "~/media/MediaOnTab";
import {bootYtDlpPageDetection, YtDlpPageEntry} from "~/contentscripts/YtDlpPageDetector";
import type {DetectedMediaMessage} from "~/message/DetectedMedia";
import {bootDomMediaDetection} from "~/contentscripts/DomMediaDetector";

const showPopupDelayed = debounce(500)

async function checkAndReportLinks() {
    const selection = window.getSelection();
    if (selection == null) {
        alert(createAlertStringForMyExtension(browser.i18n.getMessage("popup_alert_nothing_selected")))
        return
    }
    let downloadItems = getLinksFromSelection(selection)
    if (downloadItems.length == 0) {
        alert(createAlertStringForMyExtension(browser.i18n.getMessage("popup_alert_no_link_detected")))
        return
    }
    await addDownloads(downloadItems)
}

let lastSelectionConsumed = true

function shouldCreatePopup() {
    return lastSelectionConsumed && Configs.getLatestConfig().popupEnabled
}

export default defineExtensionEntry()
    .withType(ContentScriptEntryType)
    .withInit(async () => {
        try {
            const isTopFrame = window === window.top
            mousePosition.boot()
            HoldingKeyTracker.boot()
            if (isTopFrame) {
                selectionPopup.setOnPopupClicked(async () => {
                    checkAndReportLinks()
                })
            }
            const ytdlpPageUris = new Set<string>()
            let sniffedMedia: DownloadableMedia[] = []
            let domMedia: DownloadableMedia[] = []
            let ytdlpPageMedia: DownloadableMedia | null = null

            const renderMediaPopup = () => {
                // Network-detected entries win: they carry headers + verification.
                const seen = new Set<string>()
                const merged: DownloadableMedia[] = []
                for (const item of [...sniffedMedia, ...domMedia]) {
                    if (seen.has(item.uri)) continue
                    seen.add(item.uri)
                    merged.push(item)
                }
                if (ytdlpPageMedia && !seen.has(ytdlpPageMedia.uri)) {
                    merged.unshift(ytdlpPageMedia)
                }
                MediaPopup.updatePopup(merged)
            }

            const applyYtDlpPageEntry = (entry: YtDlpPageEntry | null) => {
                ytdlpPageUris.clear()
                if (!entry) {
                    ytdlpPageMedia = null
                    renderMediaPopup()
                    return
                }
                const title = entry.title || entry.url
                ytdlpPageUris.add(entry.url)
                ytdlpPageMedia = {
                    type: "http",
                    uri: entry.url,
                    displayName: title,
                    suggestedFullName: title,
                    requestHeaders: undefined,
                    extension: "yt-dlp",
                }
                renderMediaPopup()
            }

            MediaPopup.setItemClickListener(async (media) => {
                try {
                    if (ytdlpPageUris.has(media.uri) || media.protected || media.requiresYtDlp) {
                        // Encrypted HLS and DASH manifests are not real direct
                        // downloads: let yt-dlp resolve keys/quality instead.
                        await addYtDlpPageDownload(
                            media.uri,
                            media.displayName ?? null,
                            location.href,
                            media.requestHeaders ?? null,
                        )
                        MediaPopup.toggleList(false)
                        return
                    }
                    const addDownloadType = media.type
                    await addDownloads([
                        {
                            link: media.uri,
                            suggestedName: media.suggestedFullName ?? "",
                            type: addDownloadType,
                            downloadPage: location.href,
                            headers: media.requestHeaders ?? null,
                            description: null
                        }
                    ])
                    MediaPopup.toggleList(false)
                } catch (e) {
                    console.error("grabbo: failed to add media download", e)
                }
            })

            if (Configs.getLatestConfig().popupEnabled) {
                bootYtDlpPageDetection(applyYtDlpPageEntry)
                bootDomMediaDetection((items) => {
                    domMedia = items
                    renderMediaPopup()
                })
            }

            let lastDetectedGeneration = -1
            const applyDetectedMedia = (data: DetectedMediaMessage | DownloadableMedia[]) => {
                const message: DetectedMediaMessage = Array.isArray(data)
                    ? {generation: Number.MAX_SAFE_INTEGER, items: data}
                    : data
                if (message.generation < lastDetectedGeneration) {
                    return
                }
                lastDetectedGeneration = message.generation
                sniffedMedia = message.items ?? []
                renderMediaPopup()
            }

            // SPA / back-forward navigation reuses this document instance.
            window.addEventListener("popstate", () => {
                sniffedMedia = []
                lastDetectedGeneration = -1
                applyYtDlpPageEntry(null)
                MediaPopup.resetForNavigation()
            })

            if (isTopFrame) {
                document.addEventListener("selectionchange", () => {
                    lastSelectionConsumed = true
                    const selection = window.getSelection();
                    if (!selection || selection.type !== "Range") {
                        selectionPopup.closeAddDownloadPopupUi();
                    }
                })

                document.addEventListener("mousedown", () => {
                    showPopupDelayed.cancel()
                })

                document.addEventListener("mouseup", () => {
                    showPopupDelayed(() => {
                        const mousePositionInPage = mousePosition.getMousePositionInPage();
                        if (!shouldCreatePopup() || mousePositionInPage === null) {
                            return;
                        }
                        const selection = window.getSelection();
                        if (selection == null) {
                            return;
                        }
                        if (selection.type !== "Range") {
                            return;
                        }
                        const linksFromSelection = getLinksFromSelection(selection);
                        if (linksFromSelection.length == 0) {
                            return
                        }
                        lastSelectionConsumed = false
                        selectionPopup.showAddDownloadPopupUi(mousePositionInPage)
                    })
                    run(async () => {
                        try {
                            await sendMessage(
                                DefinedCommands.SET_HOLDING_KEY,
                                HoldingKeyTracker.getHoldingKey(),
                                "background"
                            )
                        } catch (e) {
                            // ignored
                        } finally {
                            HoldingKeyTracker.clear()
                        }
                    })
                })

                onMessage(DefinedCommands.SHOW_LOG, (msg) => {
                    console.log(...msg.data)
                })
                onMessage(DefinedCommands.SHOW_ALERT, (msg) => {
                    alert(createAlertStringForMyExtension(msg.data))
                })
                onMessage(DefinedCommands.CHECK_SELECTED_TEXT_FOR_LINKS, (msg) => {
                    checkAndReportLinks()
                })
            }
            onMessage(DefinedCommands.DOWNLOADABLE_MEDIA_DETECTED, (msg) => {
                applyDetectedMedia(msg.data as DetectedMediaMessage | DownloadableMedia[])
            })

            // After a reload the background may have detected media before this
            // listener existed. Ask for the last snapshot instead of losing it.
            run(async () => {
                try {
                    const replay = await sendMessage(
                        DefinedCommands.GET_DETECTED_MEDIA,
                        undefined,
                        "background",
                    ) as DetectedMediaMessage | null
                    if (replay) {
                        applyDetectedMedia(replay)
                    }
                } catch (e) {
                    // ignored: older background without replay support
                }
            })

        } catch (e) {
            console.log("failed to load ab-dm-extension", e)
            throw e
        }
    })



