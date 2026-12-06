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
import {bootDomMediaDetection, DomMediaScan} from "~/contentscripts/DomMediaDetector";
import {applyMediaNaming, readNamingCandidates} from "~/media/MediaNaming";
import {collectPlayerIdentity, filterJunkLinksForPopup, scopeMediaToActivePlayer} from "~/media/ActivePlayerScope";
import {findAncestorComposed} from "~/utils/DomQuery";
import {buildVariantsFromProbedQualities} from "~/media/ManifestVariants";
import type {ProbeQualitiesResponse} from "~/backend/IAppApi";

const VIDEO_EXTENSIONS = new Set([
    "mp4", "m4v", "webm", "mkv", "avi", "mov", "flv", "ogv", "mpeg", "mpg",
    "3gp", "3g2", "ts", "m2ts", "wmv", "m3u8", "mpd",
])
const AUDIO_EXTENSIONS = new Set([
    "mp3", "m4a", "aac", "flac", "ogg", "oga", "opus", "wav", "weba", "wma",
    "ac3", "eac3", "aiff", "aif",
])

function mediaExtension(item: DownloadableMedia): string {
    return (item.extension ?? "").toLowerCase()
}

function isAudioMedia(item: DownloadableMedia): boolean {
    if (item.pageFallback) return false
    if (item.mediaKind === "audio" || item.isAudioOnly) return true
    if (item.mediaKind === "video") return false
    return AUDIO_EXTENSIONS.has(mediaExtension(item))
}

function isVideoMedia(item: DownloadableMedia): boolean {
    if (item.pageFallback) return false
    if (item.mediaKind === "audio") return false
    if (item.mediaKind === "video") return true
    return VIDEO_EXTENSIONS.has(mediaExtension(item)) && !AUDIO_EXTENSIONS.has(mediaExtension(item))
}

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
            let domScan: DomMediaScan = {items: [], hasVideoElement: false, hasInlineVideo: false}
            let ytdlpPageMedia: DownloadableMedia | null = null

            const createPageFallbackMedia = (): DownloadableMedia => {
                const title = document.title?.trim() || location.hostname || "Video"
                return {
                    type: "http",
                    uri: location.href,
                    displayName: title,
                    suggestedFullName: title,
                    extension: "mp4",
                    pageFallback: true,
                    requiresYtDlp: true,
                }
            }

            const probedQualitiesByUrl = new Map<string, ProbeQualitiesResponse>()
            const probedVariantChildUrls = new Set<string>()
            const probeRequestedUrls = new Set<string>()
            let sniffedProbeCount = 0
            const playerActivatedAt = new WeakMap<Element, number>()
            let lastActivePlayerEl: Element | null = null

            const shouldProbeMediaQualities = (media: DownloadableMedia): boolean => {
                if (media.variants?.length) return false
                if (media.isAudioOnly || media.mediaKind === "audio") return false
                if (probedVariantChildUrls.has(media.uri)) return false
                const ext = mediaExtension(media)
                return ytdlpPageUris.has(media.uri)
                    || Boolean(media.requiresYtDlp)
                    || media.manifestKind === "hls"
                    || media.manifestKind === "dash"
                    || ext === "m3u8"
                    || ext === "mpd"
            }

            const enrichMediaWithProbedQualities = (media: DownloadableMedia): DownloadableMedia => {
                if (media.variants?.length) return media
                const response = probedQualitiesByUrl.get(media.uri)
                if (!response?.qualities?.length) return media
                const variants = buildVariantsFromProbedQualities(media.uri, response.qualities, media)
                const singleResolution = media.resolution
                    ?? response.qualities.find(q => !q.isAudioOnly && q.id !== "best" && q.resolution)?.resolution
                    ?? undefined
                if (!variants?.length && singleResolution === media.resolution) {
                    return media
                }
                return {
                    ...media,
                    resolution: singleResolution,
                    variants: variants ?? media.variants,
                    variantCount: variants ? variants.length + 1 : media.variantCount,
                }
            }

            const requestYtDlpQualities = (media: DownloadableMedia) => {
                const targetUrl = media.uri
                if (probeRequestedUrls.has(targetUrl) || probedQualitiesByUrl.has(targetUrl)) {
                    return
                }
                const isPageEntry = ytdlpPageUris.has(targetUrl)
                if (!isPageEntry && sniffedProbeCount >= 4) {
                    return
                }
                probeRequestedUrls.add(targetUrl)
                if (!isPageEntry) {
                    sniffedProbeCount++
                }
                void (async () => {
                    try {
                        const downloadPage = !isTopFrame && media.pageUrl ? media.pageUrl : location.href
                        const response = await sendMessage(
                            DefinedCommands.PROBE_QUALITIES,
                            {
                                link: targetUrl,
                                downloadPage,
                                headers: media.requestHeaders ?? null,
                            },
                            "background",
                        ) as ProbeQualitiesResponse | null
                        if (!response?.qualities?.length) return
                        probedQualitiesByUrl.set(targetUrl, response)
                        for (const childUrl of response.variantUrls ?? []) {
                            if (childUrl && childUrl !== targetUrl) {
                                probedVariantChildUrls.add(childUrl)
                            }
                        }
                        renderMediaPopup()
                    } catch {
                        // silent fallback: app might not have yt-dlp binary ready yet
                    }
                })()
            }

            const renderMediaPopup = () => {
                // Network-detected entries win: they carry headers + verification.
                const seen = new Set<string>()
                const merged: DownloadableMedia[] = []
                for (const rawItem of [...sniffedMedia, ...domMedia]) {
                    if (probedVariantChildUrls.has(rawItem.uri)) continue
                    const item = enrichMediaWithProbedQualities(rawItem)
                    if (seen.has(item.uri)) continue
                    seen.add(item.uri)
                    merged.push(item)
                }
                if (ytdlpPageMedia && !seen.has(ytdlpPageMedia.uri)) {
                    merged.unshift(enrichMediaWithProbedQualities(ytdlpPageMedia))
                } else if (!ytdlpPageMedia) {
                    // The player is running on blob:/MSE segments (or a <video>
                    // exists while only audio surfaced). There is no direct video
                    // URL to download, so offer the page itself to yt-dlp.
                    const hasDownloadableVideo = merged.some(isVideoMedia)
                    const onlyAudio = merged.length > 0 && merged.every(isAudioMedia)
                    const wantsPageFallback = !seen.has(location.href)
                        && !hasDownloadableVideo
                        && (domScan.hasInlineVideo || (domScan.hasVideoElement && onlyAudio))
                    if (wantsPageFallback) {
                        merged.unshift(createPageFallbackMedia())
                    }
                }

                const activePlayer = MediaPopup.getBiggestMediaPlayer()
                if (activePlayer !== lastActivePlayerEl) {
                    lastActivePlayerEl = activePlayer
                    if (activePlayer) {
                        playerActivatedAt.set(activePlayer, Date.now())
                    }
                }
                const activatedAt = activePlayer ? playerActivatedAt.get(activePlayer) : undefined
                const activeHost = activePlayer
                    ? findAncestorComposed(activePlayer, "shreddit-player, shreddit-player-2")
                    : null
                const allPlayers = MediaPopup.findAllMediaPlayers()
                const otherPlayers = allPlayers
                    .filter(p => p !== activePlayer && p !== activeHost)
                    .map(p => ({element: p, identity: collectPlayerIdentity(p)}))
                const activeInput = activePlayer
                    ? {element: activePlayer, identity: collectPlayerIdentity(activePlayer)}
                    : null

                const scoped = filterJunkLinksForPopup(
                    scopeMediaToActivePlayer(merged, activeInput, otherPlayers, activatedAt),
                    ytdlpPageMedia !== null,
                )

                // One naming pipeline for the popup label and the app payload,
                // so they can never disagree.
                MediaPopup.updatePopup(
                    applyMediaNaming(scoped, readNamingCandidates(location.href, activePlayer)),
                    Configs.getLatestConfig().showTechnicalDetails,
                )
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
                requestYtDlpQualities(ytdlpPageMedia)
            }

            MediaPopup.setItemClickListener(async (media) => {
                try {
                    const downloadPage = !isTopFrame && media.pageUrl ? media.pageUrl : location.href
                    const suggestedName = media.suggestedFullName || media.displayName || null
                    if (ytdlpPageUris.has(media.uri)
                        || media.protected
                        || media.requiresYtDlp
                        || media.selectedFormatId
                        || media.selectedQualityId) {
                        // Encrypted HLS, DASH manifests, and explicit quality/audio choices
                        // go through yt-dlp so exact format selection & audio muxing work.
                        await addYtDlpPageDownload(
                            media.uri,
                            suggestedName,
                            downloadPage,
                            media.requestHeaders ?? null,
                            media.selectedFormatId ?? null,
                            media.selectedQualityId ?? null,
                        )
                        MediaPopup.toggleList(false)
                        return
                    }
                    const addDownloadType = media.type
                    await addDownloads([
                        {
                            link: media.uri,
                            suggestedName,
                            type: addDownloadType,
                            downloadPage,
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
                bootDomMediaDetection((scan) => {
                    domScan = scan
                    domMedia = scan.items
                    renderMediaPopup()
                })
                MediaPopup.setActiveMediaChangeListener((el) => {
                    if (el) {
                        playerActivatedAt.set(el, Date.now())
                    }
                    if (sniffedMedia.length > 0 || domMedia.length > 0 || ytdlpPageMedia !== null) {
                        renderMediaPopup()
                    }
                })
                const refreshNamesOnTitleChange = debounce(150)(() => {
                    if (sniffedMedia.length > 0 || domMedia.length > 0 || ytdlpPageMedia !== null) {
                        renderMediaPopup()
                    }
                })
                const titleTarget = document.querySelector("title") ?? document.head
                if (titleTarget) {
                    const titleObserver = new MutationObserver(() => {
                        refreshNamesOnTitleChange()
                    })
                    titleObserver.observe(titleTarget, {
                        childList: true,
                        characterData: true,
                        subtree: true,
                    })
                }
                let lastShowTechnicalDetails = Configs.getLatestConfig().showTechnicalDetails
                Configs.onChanged.addEventListener((config) => {
                    if (config.showTechnicalDetails === lastShowTechnicalDetails) return
                    lastShowTechnicalDetails = config.showTechnicalDetails
                    if (sniffedMedia.length > 0 || domMedia.length > 0 || ytdlpPageMedia !== null) {
                        renderMediaPopup()
                    }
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
                for (const item of sniffedMedia) {
                    if (shouldProbeMediaQualities(item)) {
                        requestYtDlpQualities(item)
                    }
                }
            }

            // SPA / back-forward navigation reuses this document instance.
            window.addEventListener("popstate", () => {
                sniffedMedia = []
                lastDetectedGeneration = -1
                probedQualitiesByUrl.clear()
                probedVariantChildUrls.clear()
                probeRequestedUrls.clear()
                sniffedProbeCount = 0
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



