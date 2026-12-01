import browser from "webextension-polyfill"
import {BrowserProxyInfo} from "~/interfaces/BrowserProxy"

/**
 * Reads the proxy that the browser is currently using for its own requests.
 * When the browser is behind a browser-level VPN/proxy, signed CDN URLs are
 * bound to that egress IP. Forwarding this proxy to the app lets its downloads
 * leave from the same IP instead of getting a 474.
 *
 * PAC-script and auto-detect modes cannot be expressed as a simple host/port,
 * so we return null for them; the app keeps its normal system-proxy behaviour.
 */
export async function getBrowserProxy(): Promise<BrowserProxyInfo | null> {
    try {
        // Chrome and Firefox expose different shapes here, and the polyfill
        // types only describe the Firefox one, so read it structurally.
        const {value} = await browser.proxy.settings.get({}) as { value: any }
        if (!value) return null

        // Chrome: mode "fixed_servers" with rules.singleProxy / proxyForHttps etc.
        if (value.mode === "fixed_servers") {
            const rule = value.rules?.singleProxy
                ?? value.rules?.proxyForHttps
                ?? value.rules?.proxyForHttp
                ?? value.rules?.fallbackProxy
            if (rule?.host) {
                const scheme = String(rule.scheme ?? "http").toLowerCase()
                return {
                    type: scheme.startsWith("socks") ? "socks" : "http",
                    host: String(rule.host),
                    port: Number(rule.port) || (scheme.startsWith("socks") ? 1080 : 8080),
                }
            }
            return null
        }

        // Firefox: proxyType "manual" with http/ssl/socks strings like "host:port".
        if (value.proxyType === "manual") {
            const isSocks = !!value.socks
            const raw = value.socks || value.ssl || value.http
            const parsed = parseHostPort(raw)
            if (parsed) {
                return {
                    type: isSocks ? "socks" : "http",
                    ...parsed,
                }
            }
        }

        return null
    } catch (e) {
        // The permission may be unavailable or managed by policy. Never fail a
        // download just because we could not inspect the proxy.
        console.warn("grabbo: failed to read browser proxy settings", e)
        return null
    }
}

function parseHostPort(value: unknown): { host: string, port: number } | null {
    if (typeof value !== "string" || !value) return null
    const clean = value.replace(/^[a-z]+:\/\//i, "")
    const [host, portText] = clean.split(":")
    if (!host) return null
    const port = Number(portText || 80)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return {host, port}
}
