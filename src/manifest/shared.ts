import pkg from "../../package.json";
import ManifestPermissions = chrome.runtime.ManifestPermissions;

export function getBaseManifest() {
    const icon48="icons/icon-48.png"
    const icon96="icons/icon-96.png"
    const icon128="icons/icon-128.png"
    const baseManifest: any = {
        name: pkg.displayName,
        description: pkg.description,
        version: pkg.version,
        author: pkg.author,
        default_locale: "en",
        icons: {
            48: icon48,
            96: icon96,
            128: icon128,
        },
        content_scripts: [{
            matches: ["*://*/*"],
            js: ["src/entrypoint/ContentScript.ts"],
            // Run in embedded video iframes too, just like MDM.
            all_frames: true,
            match_about_blank: true,
            // Be listening before media responses arrive during a (re)load.
            run_at: "document_start",
        }],
        options_ui: {
            page: "src/entrypoint/OptionUi/index.html",
            open_in_tab: true,
        },
    }
    if (pkg.homepage && pkg.homepage.trim().length > 0) {
        baseManifest.homepage_url = pkg.homepage
    }
    return baseManifest
}


export function getBrowserActionInfo(){
    return  {
        default_title: "Grabbo",
        default_popup: "src/entrypoint/BrowserAction/index.html",
    }
}
export function getBackgroundScript(){
    return "src/entrypoint/Background.ts"
}
export function getHostPermissions(){
    return [
        "*://*/*",
    ]
}
export function getCommonPermissions():ManifestPermissions[]{
    return [
        "contextMenus",
        "webRequest",
        "cookies",
        "storage",
        "tabs",
        "downloads",
        "notifications",
        "nativeMessaging",
        // Read the browser's current proxy so downloads use the same egress IP
        // (needed for IP-bound signed CDN links). We never change these settings.
        "proxy",
    ]
}
