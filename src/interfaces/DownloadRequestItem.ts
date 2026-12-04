import {BrowserProxyInfo} from "~/interfaces/BrowserProxy"

export interface DownloadRequestItem {
    link: string
    downloadPage: string | null
    headers: DownloadRequestHeaders | null
    description: string | null,
    suggestedName: string | null,
    type: "hls" | "http" | "yt-dlp"
    ytCookies?: string | null
    // The browser's own proxy, so the app egress IP matches the signed URL.
    browserProxy?: BrowserProxyInfo | null
    selectedFormatId?: string | null
    selectedQualityId?: string | null
}
export type DownloadRequestHeaders = Record<string, string>
