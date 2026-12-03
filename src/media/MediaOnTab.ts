import browser from "webextension-polyfill";
import {InterceptedMediaResult, InterceptedMediaType} from "~/linkgrabber/LinkGrabberResponse";
import {inRange} from "~/utils/NumberUtils";
import {run} from "~/utils/ScopeFunctions";
import {Resolution, Variant} from "hls-parser/types";
import * as HLSUtils from "~/media/HLSUtils";
import * as MultiMediaUtils from "~/media/MultiMediaUtils"
import _ from "lodash";
import HLS from "hls-parser"
import {getContentDisposition, getContentLength, getContentType} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromUrl, getFileNameWithoutExtension} from "~/utils/URLUtils";
import {getFileNameFromHeader} from "~/utils/ExtractFileNameFromHeader";
import {MAX_HLS_PLAYLIST_SIZE} from "~/media/HLSUtils";
import {isManifestUrl, isMediaCandidateByHeaders} from "~/media/MediaHeaderDetector";

type MediaLinkToProcess = {
    pageIndex: number, // if this is not the same as current page index then we don't process it
    link: string,
    requestHeaders?: Record<string, string>,
    resolution?: Resolution,
    framerate?: number,
    bandwidth?: number,
    name?: string,
    fileExtension?: string,
    type?: InterceptedMediaType,
    isEncrypted?: boolean,
    duration?: number,
    size?: number,
    myVariant?: Variant,
    isProcessed: boolean, // when it is processed
    /** All variants of one HLS/DASH master playlist collapse into one row. */
    groupKey?: string,
    /** DASH manifest or DRM-protected stream: hand off to yt-dlp, never fake a direct download. */
    requiresYtDlp?: boolean,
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

export class MediaOnTab {
    private currentMediaToProcess: Record<string, MediaLinkToProcess> = {}
    /** Normalized URL -> first-seen URL. Merges signed/tracking-param duplicates. */
    private canonicalByKey: Record<string, string> = {}
    private isClosed = false
    private pageIndex = 0

    public constructor(
        public tabId: number,
        private onMediaListUpdated: OnMedialListUpdated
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
                    mediaResult.requestHeaders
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
        let filenameWithExtension: string | null = null;
        let extension: string | null = null;
        const manifestKind = isManifestUrl(url)
        const contentDisposition = getContentDisposition(responseHeaders);
        if (contentDisposition) {
            filenameWithExtension = getFileNameFromHeader(contentDisposition)
        }
        if (!filenameWithExtension) {
            filenameWithExtension = getFileFromUrl(url)
        }
        if (filenameWithExtension) {
            extension = getFileExtension(filenameWithExtension)
        }
        // The URL is the authoritative signal for a DASH manifest. A CDN may
        // label it application/xml or send a generic Content-Disposition name.
        if (manifestKind === "dash") {
            extension = "mpd"
        }
        if (!extension) {
            const contentType = getContentType(responseHeaders)
            if (contentType) {
                extension = MultiMediaUtils.getExtensionFromContentType(contentType)
            }
        }
        if (!extension && isMediaCandidateByHeaders(responseHeaders)) {
            // Signed/extension-less CDN URLs still need a usable filename.
            extension = "mp4"
        }
        if (!extension) {
            // no extension ignore it
            return
        }
        mediaToProcess.fileExtension = extension
        if (filenameWithExtension) {
            mediaToProcess.name = getFileNameWithoutExtension(filenameWithExtension)
        }
        mediaToProcess.size = getContentLength(responseHeaders) ?? undefined
        // A bare .mpd is only a manifest, not playable media. Route it via yt-dlp.
        const contentType = getContentType(responseHeaders)?.toLowerCase() ?? ""
        if (manifestKind === "dash" || contentType.includes("dash+xml") || extension === "mpd") {
            mediaToProcess.requiresYtDlp = true
        }
        this.onMediaProcessed(mediaToProcess)
    }

    private async processHLS(url: string, requestHeaders: Headers) {
        const mediaToProcess = this.getOrCreateProcessingMedia(url);
        if (mediaToProcess.isProcessed) {
            return
        }
        mediaToProcess.isProcessed = true // even if it fails!
        const request = new Request(url, {
            headers: requestHeaders
        });
        const content = await fetchHSLText(request)
        if (content == null) {
            this.publishHlsFallback(mediaToProcess, url, requestHeaders)
            return
        }
        const playlist = this.parseHLS(content)
        if (playlist == null) {
            this.publishHlsFallback(mediaToProcess, url, requestHeaders)
            return
        }
        if (playlist.isMasterPlaylist) {
            const playListEncrypted = HLSUtils.isPlayListEncrypted(playlist)
            if (playListEncrypted) {
                // Never present decrypted variants as real downloads: one
                // "Protected" row that the popup routes through yt-dlp.
                mediaToProcess.type = "hls"
                mediaToProcess.fileExtension = "protected"
                mediaToProcess.isEncrypted = true
                this.onMediaProcessed(mediaToProcess)
                return
            }
            const groupKey = normalizeMediaUrl(url)
            for (const variant of playlist.variants) {
                // Use the resolved URL for both metadata and fetching. Previously
                // these were two different keys, so quality info was lost.
                const newRequest = run(() => resolveVariantUrl(request, variant.uri))
                const processingMedia = this.getOrCreateProcessingMedia(newRequest.url)
                processingMedia.groupKey = groupKey
                processingMedia.myVariant = variant
            }
            for (const variant of playlist.variants) {
                const newRequest = run(() => resolveVariantUrl(request, variant.uri))
                void this.processHLS(newRequest.url, newRequest.headers)
            }
            if (playlist.variants.length === 0) {
                this.publishHlsFallback(mediaToProcess, url, requestHeaders)
            }
        } else {
            if (playlist.segments.length == 0) {
                this.publishHlsFallback(mediaToProcess, url, requestHeaders)
                return
            }
            const filename = getFileFromUrl(playlist.segments[0].uri)
            const extension = filename && getFileExtension(filename)
            if (extension !== "ts") {
                // Keep the manifest visible and let yt-dlp/ffmpeg handle fMP4
                // (.m4s), extensionless, and other segment layouts.
                this.publishHlsFallback(mediaToProcess, url, requestHeaders)
                return
            }
            mediaToProcess.fileExtension = extension
            mediaToProcess.type = "hls"
            mediaToProcess.link = request.url
            mediaToProcess.duration = _.sumBy(
                playlist.segments, value => value.duration
            )
            mediaToProcess.bandwidth = mediaToProcess.myVariant?.bandwidth
            mediaToProcess.resolution = mediaToProcess.myVariant?.resolution
            mediaToProcess.framerate = mediaToProcess.myVariant?.frameRate
            mediaToProcess.isEncrypted = mediaToProcess.isEncrypted || HLSUtils.isMediaPlayListEncrypted(playlist)
            // it only needed for media playlist
            applyHeadersToProcessingItem(mediaToProcess, requestHeaders)
            this.onMediaProcessed(mediaToProcess)
        }
    }

    private publishHlsFallback(
        media: MediaLinkToProcess,
        url: string,
        requestHeaders: Headers,
    ) {
        media.link = url
        media.type = "hls"
        media.fileExtension = "m3u8"
        media.requiresYtDlp = true
        applyHeadersToProcessingItem(media, requestHeaders)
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
        const tabTitle = tab.title
        const tabUrl = tab.url
        if (!tabTitle || !tabUrl) {
            return
            // tab title is not defined
        }

        const pageInfo = {
            pageTitle: tabTitle,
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
    /** HLS/DASH qualities behind one row. Clicking a child downloads that quality. */
    variants?: DownloadableMedia[],
    variantCount?: number,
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
        pageUrlHash: string
    },
): DownloadableMedia | null {
    const mediaProps = []
    let name: string
    if (mediaLinkToProcess.name) {
        name = mediaLinkToProcess.name
        mediaProps.push(name)
    } else {
        name = pageInfo.pageTitle
        mediaProps.push(pageInfo.pageTitle)
        mediaProps.push(pageInfo.pageUrlHash)
    }

    if (mediaLinkToProcess.isEncrypted) {
        // Show it as Protected instead of silently dropping it. The popup sends
        // this through yt-dlp, which can handle keys/cookies.
        return {
            uri: mediaLinkToProcess.link,
            requestHeaders: mediaLinkToProcess.requestHeaders,
            displayName: name,
            suggestedFullName: `${name}-protected`,
            type: mediaLinkToProcess.type ?? "hls",
            extension: "protected",
            protected: true,
            requiresYtDlp: true,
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

    let durationString: string | undefined = undefined
    if (typeof mediaLinkToProcess.duration == "number") {
        durationString = createDurationString(mediaLinkToProcess.duration)
    }
    let bandwidthString: string | undefined = undefined
    if (typeof mediaLinkToProcess.bandwidth == "number") {
        bandwidthString = createBandwidthString(mediaLinkToProcess.bandwidth)
    }
    let sizeString: string | undefined = undefined
    if (typeof mediaLinkToProcess.size == "number") {
        sizeString = createSizeString(mediaLinkToProcess.size)
    }
    return {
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
        requiresYtDlp: mediaLinkToProcess.requiresYtDlp || undefined,
    }
}

function createResolutionString(resolution: Resolution) {
    return `${resolution.width}p`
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


async function fetchHSLText(
    request: Request
) {
    const acceptedContentTypes = HLSUtils.HLS_CONTENT_TYPES
    const maxHLSPlaylistSize = HLSUtils.MAX_HLS_PLAYLIST_SIZE

    const response = await run(async () => {
        try {
            return await fetch(request);
        } catch (e) {
            return null
        }
    })
    if (!response) {
        return null
    }
    if (!inRange(response.status, 200, 299)) {
        return null;
    }
    const contentType = response
        .headers
        .get("Content-Type")
        ?.toLowerCase()
    if (!contentType) {
        return null
    }
    const contentTypeMatch = acceptedContentTypes.some(
        item => contentType.startsWith(item)
    )
    const length = getContentLength(response.headers)
    let largeOrUnknownSize = true
    if (length !== null && length < maxHLSPlaylistSize) {
        largeOrUnknownSize = false
    }
    // some servers don't send proper content-type (@see HLSUtils.HLS_CONTENT_TYPES)
    // however we parse the data as the request contains m3u8 in its url (we've already filtered the requests that matching m3u8 in [browder.webRequest])
    // which probably contains playlist
    // we first check content type if its valid we don't care about the size
    // if the content type is not available we only proceed
    // if the content-length exists and is smaller than max allowed size
    if (contentTypeMatch || !largeOrUnknownSize) {
        return await response.text();
    }
    return null
}


function resolveVariantUrl(
    request: Request, // manifest request
    variantUrl: string,
) {
    try {
        const parsed = new URL(variantUrl, request.url);
        const o: Request = new Request(parsed.toString())
        request.headers.forEach((value, key, _) => {
            o.headers.set(key, value);
        })
        return o
    } catch (e) {
        return new Request(variantUrl)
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
