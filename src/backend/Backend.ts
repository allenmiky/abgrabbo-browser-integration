import {createHttpApiClient, HttpApi} from "~/backend/HttpApi";
import {run} from "~/utils/ScopeFunctions";
import * as Configs from "~/configs/Config"
import {DownloadRequestItem} from "~/interfaces/DownloadRequestItem";
import {DownloadRequestOptions} from "~/interfaces/DownloadRequestOptions";
import Constants from "~/utils/Constants";
import {IAppApi, ProbeQualitiesRequest, ProbeQualitiesResponse} from "~/backend/IAppApi";
import {NativeMessagingApi} from "~/backend/NativeMessagingApi";
import {
    NativeMessagingEventListener,
    NativeMessagingTransport,
} from "~/backend/nativemessaging/NativeMessagingTransport";
import {CompositeAppApi} from "~/backend/CompositeAppApi";

const nativeMessagingTransport = new NativeMessagingTransport(Constants.packageName)

let _isNativeMessagingSupported = false
const NATIVE_SUPPORT_RECHECK_MS = 30_000
let lastNativeSupportCheck = 0
let nativeSupportCheck: Promise<boolean> | null = null

// lazy init
let httpApi: HttpApi | null = null
// lazy init
let nativeMessaging: NativeMessagingApi | null = null

function getHttpApi() {
    if (httpApi == null) {
        const config = Configs.getLatestConfig()
        httpApi = createHttpApiClient(config.port)
    }
    return httpApi
}

function getOrInitNativeMessagingApi() {
    if (nativeMessaging == null) {
        nativeMessaging = new NativeMessagingApi(nativeMessagingTransport)
    }
    return nativeMessaging
}

/**
 * The boot-time native messaging test can fail while the app is still starting.
 * Re-check lazily (throttled) so installing/starting the app later takes effect
 * without a browser restart.
 */
export async function refreshNativeMessagingSupport(force = false): Promise<boolean> {
    if (!force) {
        if (_isNativeMessagingSupported) {
            return true
        }
        if (Date.now() - lastNativeSupportCheck < NATIVE_SUPPORT_RECHECK_MS) {
            return false
        }
    }
    if (nativeSupportCheck !== null) {
        return nativeSupportCheck
    }
    lastNativeSupportCheck = Date.now()
    nativeSupportCheck = (async () => {
        _isNativeMessagingSupported = await getOrInitNativeMessagingApi().test()
        return _isNativeMessagingSupported
    })()
    try {
        return await nativeSupportCheck
    } finally {
        nativeSupportCheck = null
    }
}

export async function boot() {
    await refreshNativeMessagingSupport(true)
    if (isNativeMessagingSupported()) {
        // Keep a long-lived port open so the app can push download failure
        // events back to us. One-shot messages can't deliver those.
        try {
            getOrInitNativeMessagingApi().connect()
        } catch (e) {
            console.warn("grabbo: can't open native messaging port", e)
        }
        console.log("Native messaging is available")
    } else {
        console.log("Native messaging is not available!")
    }

    Configs.onChanged.addEventListener((event) => {
        run(async () => {
            const port = (event.port)
            httpApi = createHttpApiClient(port)
        })
    })
}

export function isNativeMessagingSupported(): boolean {
    return _isNativeMessagingSupported
}

export function onNativeMessagingEvent(listener: NativeMessagingEventListener) {
    return nativeMessagingTransport.addEventListener(listener)
}


function getApi(): IAppApi {
    const nativeMessagingApi = getOrInitNativeMessagingApi();
    if (nativeMessagingApi.isConnected()) {
        return nativeMessagingApi
    }
    const httpApi = getHttpApi();

    const priority: IAppApi[] = []
    // first try http which does not require initiating native messaging
    priority.push(httpApi)
    // otherwise try native messaging which can also open the app
    priority.push(nativeMessagingApi)

    let reportErrorFrom: IAppApi
    if (isNativeMessagingSupported()) {
        // we are interested on native messaging api error in case its supported
        reportErrorFrom = nativeMessagingApi
    } else {
        reportErrorFrom = httpApi
    }

    return new CompositeAppApi(
        priority,
        reportErrorFrom,
    )
}


export async function addDownload(
    downloadRequestItems: DownloadRequestItem[],
    downloadRequestOptions: DownloadRequestOptions,
) {
    await refreshNativeMessagingSupport()
    const api = getApi();
    return await api.addDownload({
        items: downloadRequestItems,
        options: downloadRequestOptions,
    })
}

export async function probeQualities(
    request: ProbeQualitiesRequest,
): Promise<ProbeQualitiesResponse> {
    await refreshNativeMessagingSupport()
    const api = getApi();
    if (!api.probeQualities) {
        return {qualities: []}
    }
    return await api.probeQualities(request)
}

export async function isAppReachable() {
    await refreshNativeMessagingSupport()
    const api = getApi();
    try {
        return await api.ping()
    } catch (e) {
        return false
    }
}

export async function httpPing(port: number | null = null) {
    let api: HttpApi
    if (port !== null) {
        api = createHttpApiClient(port)
    } else {
        api = getHttpApi()
    }
    try {
        await api.ping()
        return true
    } catch (e) {
        return false
    }
}

export async function nativeMessagingPing() {
    let api = getOrInitNativeMessagingApi()
    try {
        await api.ping()
        return true
    } catch (e) {
        return false
    }
}


