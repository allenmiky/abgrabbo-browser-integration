import browser from "webextension-polyfill";

type BrowserCookie = {
    domain: string
    path: string
    secure: boolean
    expirationDate?: number
    name: string
    value: string
}

/**
 * Collect cookies for the page (and the YouTube/Google CDN family) from the
 * browser's own cookie store and format them as a Netscape HTTP Cookie File
 * string that yt-dlp understands via --cookies.
 */
export async function collectCookiesNetscape(pageUrl: string): Promise<string | null> {
    const byKey = new Map<string, BrowserCookie>()
    const remember = (cookies: BrowserCookie[]) => {
        for (const c of cookies) {
            byKey.set(`${c.domain}\t${c.path}\t${c.name}`, c)
        }
    }
    try {
        remember(await browser.cookies.getAll({url: pageUrl}) as BrowserCookie[])
    } catch {
        // The page URL can be exotic (blob:, about:); ignore and use domains.
    }
    try {
        const domains = [".youtube.com", ".google.com", ".googlevideo.com", ".ggpht.com"]
        const lists = await Promise.all(domains.map(d => browser.cookies.getAll({domain: d})))
        remember(lists.flat() as BrowserCookie[])
    } catch {
        // ignored
    }

    if (byKey.size === 0) return null

    const lines: string[] = ["# Netscape HTTP Cookie File"]
    for (const c of byKey.values()) {
        const domain = c.domain.startsWith(".") ? c.domain : "." + c.domain
        const flag = domain.startsWith(".") ? "TRUE" : "FALSE"
        const secure = c.secure ? "TRUE" : "FALSE"
        const expiry = c.expirationDate ? Math.round(c.expirationDate) : 0
        lines.push(`${domain}\t${flag}\t${c.path}\t${secure}\t${expiry}\t${c.name}\t${c.value}`)
    }
    return lines.join("\n")
}
