import type {InfoTipProps} from "~/optionsui/InfoTip";

export type OptionsTabId = "capture" | "popups" | "downloads" | "connection";

export const OPTIONS_INFO: Record<string, InfoTipProps> = {
    autoCaptureLinks: {
        title: "Auto Capture Links",
        description: "Automatically intercepts file download clicks matching your extension rules and hands them off to Grabbo instead of the browser's built-in downloader.",
        example: "Click any .zip, .exe, or .pdf link to open it directly in Grabbo.",
        defaultLabel: "Default: ON",
    },
    registeredFileTypes: {
        title: "Captured File Extensions",
        description: "Space-separated list of file extensions that Grabbo watches for automatic link interception.",
        example: "zip rar 7z exe msi iso mp3 pdf (separate each extension with a space).",
        defaultLabel: "Preset list",
    },
    blacklistedUrls: {
        title: "Ignored URL Patterns",
        description: "Websites or URL patterns (one per line) that Grabbo will skip during auto-capture. Supports * wildcards.",
        example: "https://drive.google.com/* or *://localhost:*/*",
        defaultLabel: "Empty",
    },
    captureFileSizeMinimumKb: {
        title: "Minimum File Size",
        description: "Skips auto-capture for files smaller than this size (in KB) so tiny files download quickly inside the browser.",
        example: "Set 102400 KB (100 MB) to send only large archives/installers to Grabbo.",
        defaultLabel: "0 KB (All)",
    },
    bypassShortcut: {
        title: "Bypass Shortcut",
        description: "Hold this key while clicking a download link to temporarily bypass Grabbo and use the browser's own downloader.",
        example: "Hold Delete (or Backspace on Mac) + Left-click a link for a one-time browser download.",
        defaultLabel: "Delete / Backspace",
    },
    popupEnabled: {
        title: "Show Floating Popups",
        description: "Displays the compact Grabbo download button over video/audio players and multi-link selections.",
        example: "Turn OFF if you prefer triggering Grabbo only via right-click menu or auto-capture.",
        defaultLabel: "Default: ON",
    },
    showTechnicalDetails: {
        title: "Technical Badges & Engine Labels",
        description: "Shows internal downloader & protocol tags (via yt-dlp, HLS, DASH, DRM, PAGE, Verified) inside the floating media popup.",
        example: "Keep OFF for a clean IDM-style list (1080p, MP4, size). Turn ON when inspecting stream engines.",
        defaultLabel: "Default: OFF",
    },
    silentAddDownload: {
        title: "Add Downloads Silently",
        description: "Sends captured downloads straight into Grabbo's download list without popping up the Add Download confirmation window.",
        example: "Great when queuing many links in a row without modal interruptions.",
        defaultLabel: "Default: OFF",
    },
    silentStartDownload: {
        title: "Start Downloads Silently",
        description: "Immediately begins downloading silent-added items instead of leaving them queued/paused. Requires Add Downloads Silently.",
        example: "Turn OFF if you want links silently queued first so you can start them later.",
        defaultLabel: "Default: OFF",
    },
    sendHeaders: {
        title: "Send Cookies & Headers",
        description: "Forwards browser session cookies and request headers to Grabbo so login-protected files and streams succeed.",
        example: "Keep ON for private portals or authenticated video CDNs. Turn OFF on untrusted devices.",
        defaultLabel: "Default: ON",
    },
    nativeMessaging: {
        title: "Native Messaging Host",
        description: "Lets the browser wake up and launch the Grabbo desktop app automatically whenever a download is intercepted while closed.",
        example: "Shows Reachable once Grabbo is installed with browser native messaging registered.",
        defaultLabel: "Auto check",
    },
    port: {
        title: "Desktop App HTTP Port",
        description: "Local port used by the extension to send downloads and status checks to Grabbo. Must match Grabbo Settings → Browser Integration.",
        example: "15151 (use Test Connection after editing to verify connectivity).",
        defaultLabel: "15151",
    },
    apiKey: {
        title: "API Key",
        description: "Optional authentication token sent in X-Api-Key headers when API authentication is turned on inside Grabbo.",
        example: "Paste the key copied from Grabbo Settings → Browser Integration → API Key.",
        defaultLabel: "Empty",
    },
};
