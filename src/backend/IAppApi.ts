import {AddDownloadRequest} from "~/interfaces/AddDownloadRequest";
import {BrowserProxyInfo} from "~/interfaces/BrowserProxy";

export interface ProbeQualitiesRequest {
    link: string
    headers?: Record<string, string> | null
    ytCookies?: string | null
    browserProxy?: BrowserProxyInfo | null
}

export interface ProbedQualityModel {
    id: string
    label: string
    formatSelector?: string | null
    fileSizeBytes?: number | null
    isAlternative?: boolean
    isAudioOnly?: boolean
    resolution?: string | null
    extension?: string | null
}

export interface ProbeQualitiesResponse {
    title?: string | null
    qualities: ProbedQualityModel[]
    variantUrls?: string[]
}

export interface IAppApi {
    addDownload(request: AddDownloadRequest): Promise<boolean>

    ping(): Promise<boolean>

    probeQualities?(request: ProbeQualitiesRequest): Promise<ProbeQualitiesResponse>
}
