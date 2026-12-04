import {DownloadRequestHeaders, DownloadRequestItem} from "~/interfaces/DownloadRequestItem";
import {sendMessage} from "webext-bridge/content-script";
import * as Configs from "~/configs/Config"
import {DefinedCommands} from "~/message/Commands";
import {collectCookiesNetscape} from "~/utils/CookiesUtil";

export async function addDownloads(downloadItems: Array<DownloadRequestItem>) {
    if (Configs.getLatestConfig().sendHeaders) {
        // Only fetch headers for items that don't already have them
        const needHeaders = downloadItems.some(i => !i.headers)
        let headersOfLinks: (DownloadRequestHeaders | null)[] = []
        if (needHeaders) {
            try {
                headersOfLinks = await sendMessage(DefinedCommands.GET_HEADERS, downloadItems.map(i => i.link), "background")
            } catch (e) {
                console.warn("grabbo: failed to get headers from background", e)
            }
        }
        downloadItems = downloadItems.map((value, index) => {
            // some download items might have headers so we use them instead
            return {
                ...value,
                headers: value.headers ?? headersOfLinks[index] ?? null,
            } as DownloadRequestItem
        })
    } else {
        downloadItems = downloadItems.map((value) => {
            return {
                ...value,
                headers: null, // remove headers if user don't want to send headers
            } as DownloadRequestItem
        })
    }
    await sendMessage(DefinedCommands.ADD_DOWNLOAD, downloadItems, "background")
}

export async function addYtDlpPageDownload(
    link: string,
    suggestedName: string | null,
    downloadPage: string,
    requestHeaders: DownloadRequestHeaders | null = null,
    selectedFormatId: string | null = null,
    selectedQualityId: string | null = null,
) {
    const ytCookies = await collectCookiesNetscape(downloadPage)
    let resolvedHeaders = requestHeaders
    if (!resolvedHeaders && Configs.getLatestConfig().sendHeaders) {
        try {
            const fetched = await sendMessage(DefinedCommands.GET_HEADERS, [link], "background")
            resolvedHeaders = fetched?.[0] ?? null
        } catch {
            // ignored
        }
    }
    await sendMessage(
        DefinedCommands.ADD_DOWNLOAD,
        [
            {
                link,
                downloadPage,
                headers: Configs.getLatestConfig().sendHeaders ? resolvedHeaders : null,
                description: null,
                suggestedName,
                type: "yt-dlp",
                ytCookies: ytCookies,
                selectedFormatId,
                selectedQualityId,
            } as DownloadRequestItem
        ],
        "background"
    )
}
