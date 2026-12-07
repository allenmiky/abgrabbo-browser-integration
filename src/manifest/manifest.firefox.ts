import {
    getBackgroundScript,
    getBaseManifest,
    getBrowserActionInfo,
    getCommonPermissions,
    getHostPermissions
} from "./shared";
import ManifestV2 = chrome.runtime.ManifestV2;

export function getManifestForFirefox(): ManifestV2 {
    return {
        manifest_version: 2,
        ...getBaseManifest(),
        background: {
            scripts: [getBackgroundScript()],
        },
        browser_specific_settings: {
            gecko: {
                id: "firefox-integration@abdownloadmanager.com",
                strict_min_version: "140.0",
                data_collection_permissions: {
                    required: ["none"],
                    optional: [],
                },
            } as Record<string, unknown>,
        } as unknown as ManifestV2["browser_specific_settings"],
        browser_action: getBrowserActionInfo(),
        permissions: [
            ...getHostPermissions(),
            ...getCommonPermissions(),
            // only in firefox as it supports mv2
            "webRequestBlocking",
        ],
        web_accessible_resources: [
            "icons/*"
        ],
    }
}
