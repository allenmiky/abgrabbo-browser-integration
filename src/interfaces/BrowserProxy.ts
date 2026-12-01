export interface BrowserProxyInfo {
    type: "http" | "socks"
    host: string
    port: number
    username?: string | null
    password?: string | null
}
