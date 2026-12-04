import browser from "webextension-polyfill";
import {InterceptedMediaResult, InterceptedMediaType} from "~/linkgrabber/LinkGrabberResponse";
import {run} from "~/utils/ScopeFunctions";
import {Resolution, Variant} from "hls-parser/types";
import * as HLSUtils from "~/media/HLSUtils";
import * as MultiMediaUtils from "~/media/MultiMediaUtils"
import _ from "lodash";
import HLS from "hls-parser"
import {getContentDisposition, getContentLength, getContentType} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromUrl, getFileNameWithoutExtension} from "~/utils/URLUtils";
import {getFileNameFromHeader} from "~/utils/ExtractFileNameFromHeader";
import {isMediaCandidateByHeaders} from "~/media/MediaHeaderDetector";
import {
    getUrlMediaHint,
    isAudioExtension,
    isManifestExtension,
    isVideoExtension,
    mediaKindFromContentType,
} from "~/media/MediaUrlHints";
import {ManifestClassification} from "~/media/ManifestClassifier";
import {fetchManifestClassification} from "~/media/ManifestFetcher";
import {extractManifestVariantMedia} from "~/media/ManifestVariants";
import {
    findMasterCandidates,
    MediaRequestLogEntry,
} from "~/media/MediaRequestLog";
import {getLatestConfig} from "~/configs/Config";

type MediaLinkToProcess = {
    pageIndex: number, // if this is not the same as current page index then we don't process it
    link: string,
    requestHeaders?: Record<string, string>,
    resolution?: Resolution,
    framerate?: number,
    bandwidth?: number,
    name?: string,
    /** True when `name` came from an explicit Content-Disposition header. */
    hasExplicitFileName?: boolean,
    fileExtension?: string,
    type?: InterceptedMediaType,
    detectedAt?: number,
    isEncrypted?: boolean,
    duration?: number,
    size?: number,
    myVariant?: Variant,
    isProcessed: boolean, // when it is processed
    /** Video vs audio, inferred from Content-Type, URL hints and manifest contents. */
    mediaKind?: "video" | "audio",
    /** All variants of one HLS/DASH master playlist collapse into one row. */
    groupKey?: string,
    /** DASH manifest or DRM-protected stream: hand off to yt-dlp, never fake a direct download. */
    requiresYtDlp?: boolean,
    /** A variant that was superseded by a content-verified master playlist. */
    hidden?: boolean,
    /** Content-based classification, kept for labels and the debug log. */
    classification?: ManifestClassification,
    /** Raw manifest snippet used to expose resolution + audio options in popup. */
    manifestText?: string,
}

export interface OnMedialListUpdated {
    onListUpdated(list: DownloadableMedia[]): void;
}

function applyHeadersToProcessingItem(mediaToProcess: MediaLinkToProcess, requestHeaders: Headers) {
    const headersRecord: Record<string, string> = {}
    requestHeaders.forEach((value, key) => {
        headersRecord[key] = value
    })
    mediaToProcess.requestHeaders = headersRecord
    return headersRecord
}

function debugLog(...args: unknown[]) {
    // Dev-mode diagnostics: explains why a URL was accepted, downgraded or
    // rejected. Kept on console.debug so it stays out of normal consoles.
    try {
        const config = getLatestConfig()
        if (!config.devMode) return
        console.debug("grabbo:media", ...args)
    } catch (e) {
        // ignored
    }
}

export class MediaOnTab {
    private currentMediaToProcess: Record<string, MediaLinkToProcess> = {}
    /** Normalized URL -> first-seen URL. Merges signed/tracking-param duplicates. */
    private canonicalByKey: Record<string, string> = {}
    /** Variant URLs that belong to a content-verified master playlist. */
    private variantUrls = new Set<string>()
    private isClosed = false
    private pageIndex = 0

    public constructor(
        public tabId: number,
        private onMediaListUpdated: OnMedialListUpdated,
        private requestLog: () => readonly MediaRequestLogEntry[] = () => [],
    ) {
    }

    close(): void {
        this.reset()
        this.isClosed = true;
    }

    private isCanceled(
        mediaLinkToProcess: MediaLinkToProcess,
    ) {
        if (this.isClosed) {
            return true
        }
        return this.pageIndex !== mediaLinkToProcess.pageIndex;
    }

    reset() {
        this.pageIndex++
        this.currentMediaToProcess = {}
        this.canonicalByKey = {}
        this.variantUrls = new Set()
    }

    getOrCreateProcessingMedia(uri: string) {
        const key = normalizeMediaUrl(uri)
        const canonical = this.canonicalByKey[key]
        if (canonical && this.currentMediaToProcess[canonical]) {
            return this.currentMediaToProcess[canonical]
        }
        const current = this.currentMediaToProcess[uri]
        if (typeof current === "object") {
            return current;
        }

        const newObject: MediaLinkToProcess = {
            link: uri,
            pageIndex: this.pageIndex,
            isProcessed: false,
            detectedAt: Date.now(),
        };
        this.currentMediaToProcess[uri] = newObject;
        this.canonicalByKey[key] = uri;
        return newObject
    }

    async process(
        mediaResult: InterceptedMediaResult
    ) {
        if (this.isAlreadyProcessed(mediaResult.url)) {
            return
        }

        switch (mediaResult.mediaType) {
            case "hls":
                await this.processHLS(
                    mediaResult.url,
                    mediaResult.requestHeaders,
                    mediaResult.responseHeaders,
                )
                break
            case "http":
                await this.processHttp(
                    mediaResult.url,
                    mediaResult.requestHeaders,
                    mediaResult.responseHeaders,
                )
                break;
        }
    }

    private async processHttp(
        url: string, requestHeaders: Headers, responseHeaders: Headers,
    ) {
        const mediaToProcess = this.getOrCreateProcessingMedia(url);
        if (mediaToProcess.isProcessed) {
            return
        }
        mediaToProcess.isProcessed = true;
        mediaToProcess.type = "http"
        applyHeadersToProcessingItem(mediaToProcess, requestHeaders)
        const urlHint = getUrlMediaHint(url)
        let filenameWithExtension: string | null = null;
        let extension: string | null = null;
        const manifestKind = urlHint.manifest
        const contentDisposition = getContentDisposition(responseHeaders);
        let fromHeader = false
        if (contentDisposition) {
            filenameWithExtension = getFileNameFromHeader(contentDisposition)
            fromHeader = Boolean(filenameWithExtension)
        }
        if (!filenameWithExtension) {
            filenameWithExtension = getFileFromUrl(url)
        }
        if (filenameWithExtension) {
            const nameExtension = getFileExtension(filenameWithExtension).toLowerCase()
            if (isVideoExtension(nameExtension)
                || isAudioExtension(nameExtension)
                || isManifestExtension(nameExtension)) {
                extension = nameExtension
            }
        }
        // The URL is often the only reliable signal: signed CDN URLs may have
        // no extension, and Content-Disposition may carry a generic name.
        if (!extension && urlHint.extension
            && (isVideoExtension(urlHint.extension)
                || isAudioExtension(urlHint.extension)
                || isManifestExtension(urlHint.extension))) {
            extension = urlHint.extension
        }
        if (manifestKind === "dash") {
            extension = "mpd"
        } else if (manifestKind === "hls") {
            extension = "m3u8"
        }
        if (!extension) {
            const contentType = getContentType(responseHeaders)
            if (contentType) {
                extension = MultiMediaUtils.getExtensionFromContentType(contentType)
            }
        }
        if (!extension && isMediaCandidateByHeaders(responseHeaders, url)) {
            // Signed/extension-less CDN URLs still need a usable filename.
            extension = urlHint.kind === "audio" ? "m4a" : "mp4"
        }
        if (!extension) {
            debugLog("drop http", url, "no usable extension/content type")
            return
        }
        mediaToProcess.fileExtension = extension
        if (filenameWithExtension) {
            mediaToProcess.name = getFileNameWithoutExtension(filenameWithExtension)
            mediaToProcess.hasExplicitFileName = fromHeader || undefined
        }
        mediaToProcess.size = getContentLength(responseHeaders) ?? undefined
        const contentType = getContentType(responseHeaders)?.toLowerCase() ?? ""
        const kindFromHeaders = mediaKindFromContentType(contentType)
        if (kindFromHeaders) {
            mediaToProcess.mediaKind = kindFromHeaders
        } else if (urlHint.kind === "video" || urlHint.kind === "audio") {
            mediaToProcess.mediaKind = urlHint.kind
        }
        // A bare .mpd is only a manifest, not playable media. Route it via yt-dlp.
        if (manifestKind === "dash" || contentType.includes("dash+xml") || extension === "mpd") {
            mediaToProcess.requiresYtDlp = true
            // The manifest lists its own audio/video adaptation sets, so we can
            // classify it by content instead of guessing from the URL.
            const fetched = await fetchManifestClassification(
                url,
                headersToRecord(requestHeaders),
            )
            if (fetched) {
                this.applyClassification(mediaToProcess, fetched.classification)
                mediaToProcess.manifestText = fetched.text
                debugLog("DASH manifest", url, fetched.classification.reason, "kind:", fetched.classification.trackKind, fetched.classification.encrypted ? "DRM" : "clear")
            } else {
                debugLog("DASH manifest fetch failed, will use yt-dlp fallback", url)
            }
        } else if (manifestKind === "hls" || contentType.includes("mpegurl") || extension === "m3u8") {
            // This is an HLS manifest that wasn't caught by the HLS webRequest filter
            // (e.g. different resourceType). Delegate to processHLS for proper classification.
            mediaToProcess.requiresYtDlp = true
            await this.processHLS(url, requestHeaders, responseHeaders)
            return
        }
        debugLog("direct http media", url, "extension:", extension, "mediaKind:", mediaToProcess.mediaKind)
        this.onMediaProcessed(mediaToProcess)
    }

    private async processHLS(
        url: string,
        requestHeaders: Headers,
        responseHeaders?: Headers,
    ) {
        const mediaToProcess = this.getOrCreateProcessingMedia(url);
        if (mediaToProcess.isProcessed) {
            return
        }
        if (this.variantUrls.has(normalizeMediaUrl(url))) {
            // This URL is one of the child renditions of a master we already
            // surfaced. Never show it as a separate "video".
            mediaToProcess.isProcessed = true
            mediaToProcess.hidden = true
            debugLog("hide variant", url, "already part of a verified master")
            return
        }
        mediaToProcess.isProcessed = true // even if it fails!

        const fetched = await fetchManifestClassification(
            url,
            headersToRecord(requestHeaders),
        )
        if (!fetched) {
            debugLog("HLS fetch failed, fallback via yt-dlp", url, "reason: fetch returned null (network error, CORS, timeout, or non-2xx)")
            this.publishHlsFallback(mediaToProcess, url, requestHeaders)
            return
        }
        const classification = fetched.classification
        mediaToProcess.classification = classification
        const urlHint = getUrlMediaHint(url)
        const headerKind = responseHeaders
            ? mediaKindFromContentType(getContentType(responseHeaders) ?? "")
            : null
        const hintedKind = headerKind
            ?? (urlHint.kind === "video" || urlHint.kind === "audio" ? urlHint.kind : null)

        if (classification.container === "dash") {
            mediaToProcess.manifestText = fetched.text
            this.publishDashManifest(mediaToProcess, url, requestHeaders, classification)
            return
        }

        if (classification.kind === "master") {
            mediaToProcess.manifestText = fetched.text
            this.publishHlsMaster(
                mediaToProcess,
                url,
                requestHeaders,
                classification,
                fetched.text,
            )
            return
        }

        const playlist = this.parseHLS(fetched.text)
        if (playlist == null) {
            debugLog("HLS parse failed, fallback via yt-dlp", url, "reason: hls-parser could not parse manifest text")
            this.publishHlsFallback(mediaToProcess, url, requestHeaders)
            return
        }

        // A standalone media playlist may still be the audio (or video) rendition
        // of a master that another request already announced. Look for it before
        // presenting a single-track row.
        const looksLikeVariant = hintedKind === "audio"
            || (hintedKind == null && urlHint.extension == null)
        const master = await this.findMasterForVariant(
            url,
            requestHeaders,
            looksLikeVariant,
        )
        if (master) {
            debugLog("resolved master for variant", url, "->", master.url, "reason: found and content-verified master in request log or guessed names")
            this.variantUrls.add(normalizeMediaUrl(url))
            mediaToProcess.hidden = true
            await this.processHLS(master.url, requestHeaders, responseHeaders)
            return
        }

        debugLog("publishing standalone media playlist", url, "kind:", classification.kind, "trackKind:", classification.trackKind, "reason: no master found, treating as single-track variant")
        this.publishHlsMedia(
            mediaToProcess,
            url,
            requestHeaders,
            playlist,
            hintedKind ?? classification.trackKind,
        )
    }

    private publishHlsMaster(
        media: MediaLinkToProcess,
        url: string,
        requestHeaders: Headers,
        classification: ManifestClassification,
        text: string,
    ) {
        const kind = classification.audioOnly
            ? "audio"
            : classification.videoOnly
                ? "video"
                : classification.trackKind === "audio"
                    ? "audio"
                    : "video"
        media.link = url
        media.type = "hls"
        media.fileExtension = kind === "audio" ? "m4a" : "mp4"
        media.mediaKind = kind
        media.isEncrypted = classification.encrypted
        media.requiresYtDlp = true
        applyHeadersToProcessingItem(media, requestHeaders)
        // The variants of this master must never appear as separate rows. yt-dlp
        // re-resolves them from the master and merges audio+video when needed.
        const variantUris = extractVariantUris(url, text)
        const normalizedVariants = new Set(variantUris.map(normalizeMediaUrl))
        variantUris.forEach(uri => this.variantUrls.add(normalizeMediaUrl(uri)))
        // If a variant was published before its master appeared, retire it now.
        for (const value of Object.values(this.currentMediaToProcess)) {
            if (value === media) continue
            if (normalizedVariants.has(normalizeMediaUrl(value.link))) {
                value.hidden = true
                debugLog("hide variant", value.link, "reason: variant of newly-discovered master", url)
            }
        }
        debugLog(
            "master", url,
            classification.reason,
            kind,
            classification.encrypted ? "DRM" : "clear",
            "variants found:", variantUris.length,
        )
        this.onMediaProcessed(media)
    }

    private publishDashManifest(
        media: MediaLinkToProcess,
        url: string,
        requestHeaders: Headers,
        classification: ManifestClassification,
    ) {
        const kind = classification.audioOnly ? "audio" : "video"
        media.link = url
        media.type = "http"
        media.fileExtension = kind === "audio" ? "m4a" : "mp4"
        media.mediaKind = kind
        media.isEncrypted = classification.encrypted
        media.requiresYtDlp = true
        applyHeadersToProcessingItem(media, requestHeaders)
        debugLog(
            "DASH manifest", url,
            classification.reason,
            kind,
            classification.encrypted ? "DRM" : "clear",
        )
        this.onMediaProcessed(media)
    }

    private publishHlsMedia(
        media: MediaLinkToProcess,
        url: string,
        requestHeaders: Headers,
        playlist: HLS.MediaPlaylist,
        hintedKind: "video" | "audio" | "unknown" | null,
    ) {
        if (playlist.segments.length == 0) {
            debugLog("media playlist empty, fallback via yt-dlp", url, "reason: no segments in playlist")
            this.publishHlsFallback(media, url, requestHeaders)
            return
        }
        const kind = hintedKind === "audio" || hintedKind === "video"
            ? hintedKind
            : inferPlaylistKind(playlist)
        media.mediaKind = kind ?? undefined
        const filename = getFileFromUrl(playlist.segments[0].uri)
        const extension = filename && getFileExtension(filename)?.toLowerCase()
        if (extension === "m3u8" || extension === "m3u" || extension === "mpd") {
            debugLog("media playlist nested playlist segment, fallback via yt-dlp", url, "segment extension:", extension)
            this.publishHlsFallback(media, url, requestHeaders)
            return
        }
        media.fileExtension = kind === "audio"
            ? "m4a"
            : (extension === "ts" ? "ts" : "mp4")
        media.type = "hls"
        media.link = url
        media.duration = _.sumBy(playlist.segments, value => value.duration)
        media.bandwidth = media.myVariant?.bandwidth
        media.resolution = media.myVariant?.resolution
        media.framerate = media.myVariant?.frameRate
        media.isEncrypted = media.isEncrypted || HLSUtils.isMediaPlayListEncrypted(playlist)
        applyHeadersToProcessingItem(media, requestHeaders)
        debugLog("media playlist", url, kind, media.isEncrypted ? "encrypted" : "clear", "segments:", playlist.segments.length, "duration:", media.duration)
        this.onMediaProcessed(media)
    }

    private async findMasterForVariant(
        url: string,
        requestHeaders: Headers,
        looksLikeVariant: boolean,
    ): Promise<{ url: string } | null> {
        const candidates = findMasterCandidates(url, this.requestLog())
            // Never fetch the same variant back as its own master.
            .filter(candidate => normalizeMediaUrl(candidate.url) !== normalizeMediaUrl(url))
        const hasRequestLogCandidate = candidates.some(c => c.source === "request-log")
        if (!looksLikeVariant && !hasRequestLogCandidate) {
            return null
        }
        let attempts = 0
        for (const candidate of candidates) {
            if (attempts >= 10) break
            if (this.variantUrls.has(normalizeMediaUrl(candidate.url))) continue
            attempts++
            const fetched = await fetchManifestClassification(
                candidate.url,
                headersToRecord(requestHeaders),
            )
            if (!fetched) continue
            if (fetched.classification.container === "hls"
                && fetched.classification.kind === "master") {
                return {url: candidate.url}
            }
        }
        return null
    }

    private applyClassification(
        media: MediaLinkToProcess,
        classification: ManifestClassification,
    ) {
        media.classification = classification
        media.isEncrypted = classification.encrypted || media.isEncrypted
        if (classification.audioOnly) {
            media.mediaKind = "audio"
        } else if (classification.videoOnly) {
            media.mediaKind = "video"
        } else if (classification.trackKind !== "unknown") {
            media.mediaKind = classification.trackKind
        }
    }

    private publishHlsFallback(
        media: MediaLinkToProcess,
        url: string,
        requestHeaders: Headers,
    ) {
        media.link = url
        media.type = "hls"
        media.fileExtension = media.mediaKind === "audio" ? "m4a" : "mp4"
        media.requiresYtDlp = true
        applyHeadersToProcessingItem(media, requestHeaders)
        debugLog("HLS fallback (yt-dlp)", url, "mediaKind:", media.mediaKind, "reason: could not verify as direct playable HLS or master")
        this.onMediaProcessed(media)
    }


    parseHLS(
        hlsContent: string,
    ) {
        return run(() => {
            try {
                return HLS.parse(hlsContent)
            } catch (e) {
                return null
            }
        })
    }

    private isAlreadyProcessed(link: string) {
        const canonical = this.canonicalByKey[normalizeMediaUrl(link)] ?? link
        return this.currentMediaToProcess[canonical]?.isProcessed ?? false
    }

    async getTab() {
        try {
            return (await browser.tabs.get(this.tabId))
        } catch (e) {
            return null
        }
    }

    private async onMediaProcessed(
        media: MediaLinkToProcess
    ) {
        if (this.isCanceled(media)) {
            return
        }
        await this.reloadList()
    }

    private async reloadList() {
        const tab = await this.getTab()
        if (!tab) {
            return
        }
        const tabTitle = tab.title?.trim() ?? ""
        const tabUrl = tab.url
        if (!tabUrl) {
            return
        }

        const pageInfo = {
            pageTitle: tabTitle,
            pageUrl: tabUrl,
            pageUrlHash: shortSafeHash(tabUrl, 6),
        }
        type ListEntry = {
            groupKey?: string
            bandwidth: number
            width: number
            media: DownloadableMedia
        }
        const entries: ListEntry[] = _
            .entries(this.currentMediaToProcess)
            .filter(([_, value]) => !value.hidden)
            .map(([_, value]): ListEntry | null => {
                const media = createDownloadableMedia(value, pageInfo)
                if (!media) return null
                return {
                    groupKey: value.groupKey,
                    bandwidth: value.bandwidth ?? 0,
                    width: value.resolution?.width ?? 0,
                    media,
                }
            })
            .filter((e): e is ListEntry => e !== null)

        const downloadableMediaList: DownloadableMedia[] = []
        const groups = new Map<string, ListEntry[]>()
        for (const entry of entries) {
            if (!entry.groupKey) {
                downloadableMediaList.push(entry.media)
                continue
            }
            const group = groups.get(entry.groupKey) ?? []
            group.push(entry)
            groups.set(entry.groupKey, group)
        }
        for (const group of groups.values()) {
            // Best quality is the primary row; the others remain selectable.
            group.sort((a, b) => (b.bandwidth - a.bandwidth) || (b.width - a.width))
            const best = group[0]
            downloadableMediaList.push({
                ...best.media,
                variants: group.slice(1).map(e => e.media),
                variantCount: group.length,
            })
        }
        this.onMediaListUpdated.onListUpdated(downloadableMediaList)
    }


}

export type MediaVerification = "verified" | "unverified"

export type DownloadableMedia = {
    type: InterceptedMediaType,
    uri: string,
    /** Set by the 1-byte Range probe in the background; undefined while pending. */
    verification?: MediaVerification,
    requestHeaders?: Record<string, string>,
    displayName?: string
    suggestedFullName?: string,
    duration?: string,
    bandwidth?: string,
    resolution?: string,
    extension?: string,
    size?: string,
    /** Video vs audio, used for the "audio only" hint and page fallback logic. */
    mediaKind?: "video" | "audio",
    /** Epoch ms when background first detected this stream in the tab. */
    detectedAt?: number,
    /** Top-level tab title and URL for naming inside iframes. */
    pageTitle?: string,
    pageUrl?: string,
    /** Extracted filename (without path) from Content-Disposition or URL. */
    fileName?: string,
    hasExplicitFileName?: boolean,
    isAudioOnly?: boolean,
    /** A single video track that has no audio rendition. */
    isVideoOnly?: boolean,
    /** HLS or DASH container, used for the popup label. */
    manifestKind?: "hls" | "dash",
    /** Page-level yt-dlp fallback row (blob/MSE video that has no direct URL). */
    pageFallback?: boolean,
    /** HLS/DASH qualities behind one row. Clicking a child downloads that quality. */
    variants?: DownloadableMedia[],
    variantCount?: number,
    /** Short human-readable label for child quality/audio rows inside the popup. */
    qualityLabel?: string,
    /** Forwarded to yt-dlp in the desktop app so chosen resolution/audio matches in UI. */
    selectedFormatId?: string,
    selectedQualityId?: string,
    /** DRM/encrypted or manifest-only: use yt-dlp instead of a fake direct link. */
    protected?: boolean,
    requiresYtDlp?: boolean,
}

function createBandwidthString(bandwidth: number) {
    const kbps = Math.round(bandwidth / 1000); // 500 kbps
    return `${kbps}kbps`
}

function createSizeString(size: number): string {
    if (size < 1024) return `${size} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let unitIndex = -1;
    do {
        size /= 1024;
        unitIndex++;
    } while (size >= 1024 && unitIndex < units.length - 1);
    return `${size.toFixed(2)} ${units[unitIndex]}`;
}

function createDownloadableMedia(
    mediaLinkToProcess: MediaLinkToProcess,
    pageInfo: {
        pageTitle: string
        pageUrl: string
        pageUrlHash: string
    },
): DownloadableMedia | null {
    const mediaProps = []
    let name: string
    if (mediaLinkToProcess.name) {
        name = mediaLinkToProcess.name
        mediaProps.push(name)
    } else {
        name = pageInfo.pageTitle || "Video"
        mediaProps.push(name)
        mediaProps.push(pageInfo.pageUrlHash)
    }

    if (mediaLinkToProcess.isEncrypted) {
        // Show it as Protected instead of silently dropping it. The popup sends
        // this through yt-dlp, which can work with cookies.
        const encryptedType = mediaLinkToProcess.type ?? "hls"
        const encryptedBase = {
            uri: mediaLinkToProcess.link,
            requestHeaders: mediaLinkToProcess.requestHeaders,
            displayName: name,
            suggestedFullName: `${name}-protected.${mediaLinkToProcess.fileExtension ?? "mp4"}`,
            pageTitle: pageInfo.pageTitle || undefined,
            pageUrl: pageInfo.pageUrl,
            fileName: mediaLinkToProcess.name,
            hasExplicitFileName: mediaLinkToProcess.hasExplicitFileName,
            type: encryptedType,
            extension: mediaLinkToProcess.fileExtension ?? "mp4",
            mediaKind: mediaLinkToProcess.mediaKind,
            detectedAt: mediaLinkToProcess.detectedAt,
            isAudioOnly: mediaLinkToProcess.mediaKind === "audio" || undefined,
            isVideoOnly: mediaLinkToProcess.classification?.videoOnly || undefined,
            manifestKind: mediaLinkToProcess.classification?.container === "dash"
                ? "dash" as const
                : mediaLinkToProcess.classification?.container === "hls" ? "hls" as const : undefined,
            protected: true,
            requiresYtDlp: true,
        }
        const variants = mediaLinkToProcess.manifestText
            ? extractManifestVariantMedia(
                mediaLinkToProcess.link,
                mediaLinkToProcess.manifestText,
                mediaLinkToProcess.classification,
                encryptedBase,
            )
            : undefined
        return {
            ...encryptedBase,
            variants,
            variantCount: variants ? variants.length + 1 : undefined,
        }
    }
    if (!mediaLinkToProcess.type) {
        return null
    }
    if (!mediaLinkToProcess.fileExtension) {
        return null
    }

    let resolutionString: string | undefined
    if (mediaLinkToProcess.resolution) {
        resolutionString = createResolutionString(mediaLinkToProcess.resolution);
        mediaProps.push(
            resolutionString
        )
    }
    if (mediaLinkToProcess.framerate) {
        mediaProps.push(
            `${mediaLinkToProcess.framerate}fps`
        )
    }

    let durationString: string | undefined = undefined;
    if (typeof mediaLinkToProcess.duration == "number") {
        durationString = createDurationString(mediaLinkToProcess.duration)
    }
    let bandwidthString: string | undefined = undefined;
    if (typeof mediaLinkToProcess.bandwidth == "number") {
        bandwidthString = createBandwidthString(mediaLinkToProcess.bandwidth)
    }
    let sizeString: string | undefined = undefined;
    if (typeof mediaLinkToProcess.size == "number") {
        sizeString = createSizeString(mediaLinkToProcess.size)
    }
    const isAudioOnly = mediaLinkToProcess.mediaKind === "audio" || undefined
    const isVideoOnly = mediaLinkToProcess.classification?.videoOnly || undefined
    const manifestKind = mediaLinkToProcess.classification?.container === "dash"
        ? "dash"
        : mediaLinkToProcess.classification?.container === "hls"
            ? "hls"
            : undefined
    const built: DownloadableMedia = {
        uri: mediaLinkToProcess.link,
        requestHeaders: mediaLinkToProcess.requestHeaders,
        displayName: name,
        suggestedFullName: mediaProps.join("-") + "." + mediaLinkToProcess.fileExtension,
        type: mediaLinkToProcess.type,
        duration: durationString,
        extension: mediaLinkToProcess.fileExtension,
        size: sizeString,
        resolution: resolutionString,
        bandwidth: bandwidthString,
        mediaKind: mediaLinkToProcess.mediaKind,
        detectedAt: mediaLinkToProcess.detectedAt,
        pageTitle: pageInfo.pageTitle || undefined,
        pageUrl: pageInfo.pageUrl,
        fileName: mediaLinkToProcess.name,
        hasExplicitFileName: mediaLinkToProcess.hasExplicitFileName,
        isAudioOnly,
        isVideoOnly,
        manifestKind,
        requiresYtDlp: mediaLinkToProcess.requiresYtDlp || undefined,
    }
    const variants = (manifestKind === "hls" || manifestKind === "dash") && mediaLinkToProcess.manifestText
        ? extractManifestVariantMedia(
            mediaLinkToProcess.link,
            mediaLinkToProcess.manifestText,
            mediaLinkToProcess.classification,
            built,
        )
        : undefined
    if (variants) {
        built.variants = variants
        built.variantCount = variants.length + 1
    }
    return built
}

function inferPlaylistKind(playlist: HLS.MediaPlaylist): "video" | "audio" | null {
    // Media playlists do not carry CODECS. The first segment extension is the
    // only structural hint; never use the playlist's own file name.
    const first = playlist.segments[0]
    if (!first) return null
    const extension = getFileExtension(getFileFromUrl(first.uri) ?? "").toLowerCase()
    if (isAudioExtension(extension)) return "audio"
    if (isVideoExtension(extension)) return "video"
    return null
}

function extractVariantUris(
    masterUrl: string,
    text: string | null | undefined,
): string[] {
    if (!text) return []
    const uris: string[] = []
    try {
        // hls-parser is optional here: classification already told us it is a
        // master, and the raw URIs are enough to hide child renditions later.
        for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim()
            if (!trimmed) continue
            if (trimmed.startsWith("#")) {
                // EXT-X-MEDIA and I-FRAME-STREAM-INF keep their URI in an attribute.
                if (trimmed.startsWith("#EXT-X-MEDIA:")
                    || trimmed.startsWith("#EXT-X-I-FRAME-STREAM-INF:")) {
                    const match = trimmed.match(/URI\s*=\s*"([^"]+)"/i)
                    if (match) {
                        try {
                            uris.push(new URL(match[1], masterUrl).toString())
                        } catch (e) {
                            // ignore invalid rendition URI
                        }
                    }
                }
                continue
            }
            try {
                uris.push(new URL(trimmed, masterUrl).toString())
            } catch (e) {
                // ignore invalid variant line
            }
        }
    } catch (e) {
        // ignore
    }
    return uris
}

function headersToRecord(headers: Headers): Record<string, string> {
    const record: Record<string, string> = {}
    headers.forEach((value, key) => {
        record[key] = value
    })
    return record
}

function createResolutionString(resolution: Resolution) {
    return resolution.height ? `${resolution.height}p` : `${resolution.width}p`
}


function createDurationString(duration: number) {
    const seconds = Math.floor(duration % 60)
    const minutes = Math.floor((duration / 60) % 60)
    const hours = Math.floor(duration / 3600)
    const m = minutes.toString().padStart(2, "0");
    const s = seconds.toString().padStart(2, "0");
    if (hours == 0) {
        return `${m}:${s}`
    } else {
        const h = hours.toString().padStart(2, "0");
        return `${h}:${m}:${s}`
    }
}

const TRACKING_QUERY_PARAMS = new Set([
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "fbclid", "gclid", "gbraid", "wbraid", "mc_cid", "mc_eid", "_ga",
])

/**
 * Key used to merge the same media seen under slightly different URLs
 * (tracking params, fragments, host casing). Signature/token params are kept:
 * they are what distinguishes genuinely different signed URLs.
 */
function normalizeMediaUrl(url: string): string {
    try {
        const parsed = new URL(url, "http://dummy.base")
        parsed.hash = ""
        parsed.hostname = parsed.hostname.toLowerCase()
        for (const key of Array.from(parsed.searchParams.keys())) {
            if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
                parsed.searchParams.delete(key)
            }
        }
        parsed.searchParams.sort()
        if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
            parsed.pathname = parsed.pathname.slice(0, -1)
        }
        return parsed.toString()
    } catch (e) {
        return url
    }
}

/**
 * Generates a short unique string based on a URL.
 * This helps when a user downloads multiple videos from the same website,
 * as the default file names might be identical. The generated string
 * serves as a postfix to differentiate the files.
 */
function shortSafeHash(url: string, length = 6): string {
    let hash = 0;
    for (let i = 0; i < url.length; i++) {
        // mix character codes with a prime to reduce collisions
        hash = (hash * 31 + url.charCodeAt(i)) >>> 0;
    }
    let str = '';
    for (let i = 0; i < length; i++) {
        str = String.fromCharCode(97 + (hash % 26)) + str;
        hash = Math.floor(hash / 26);
    }
    return str;
}
