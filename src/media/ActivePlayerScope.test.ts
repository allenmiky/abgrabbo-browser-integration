import {describe, expect, test} from "vitest";
import {
    extractUrlAssetIds,
    filterJunkLinksForPopup,
    normalizeTokenUrl,
    scopeMediaToActivePlayer,
    type PlayerMediaInput,
} from "~/media/ActivePlayerScope";
import type {DownloadableMedia} from "~/media/MediaOnTab";

function fakePlayer(urls: string[], ids: string[] = []): PlayerMediaInput {
    const idSet = new Set(ids.map(s => s.toLowerCase()))
    const urlSet = new Set<string>()
    for (const u of urls) {
        const norm = normalizeTokenUrl(u)
        if (norm) urlSet.add(norm)
        for (const seg of extractUrlAssetIds(u)) {
            idSet.add(seg)
        }
    }
    return {
        element: {} as Element,
        identity: {urls: urlSet, ids: idSet},
    }
}

describe("ActivePlayerScope", () => {
    test("keeps only active post streams and strips scrolled-past Reddit posts", () => {
        const activeUrl = "https://packaged-media.redd.it/activevid123/pb/m2-res_720p.mp4?m=1"
        const activeLowPreview = "https://v.redd.it/activevid123/CMAF_96.mp4"
        const oldItems: DownloadableMedia[] = Array.from({length: 9}, (_, idx) => ({
            type: "http",
            uri: `https://v.redd.it/oldpost00${idx}/CMAF_96.mp4`,
            extension: "mp4",
            fileName: "CMAF_96",
            mediaKind: "video",
            detectedAt: 1000 + idx * 1000,
        }))
        const items: DownloadableMedia[] = [
            {
                type: "http",
                uri: activeUrl,
                extension: "mp4",
                fileName: "m2-res_720p",
                mediaKind: "video",
                detectedAt: 15000,
            },
            {
                type: "http",
                uri: activeLowPreview,
                extension: "mp4",
                fileName: "CMAF_96",
                mediaKind: "video",
                detectedAt: 15100,
            },
            ...oldItems,
        ]

        const active = fakePlayer([activeUrl, "https://v.redd.it/activevid123/HLSPlaylist.m3u8"])
        const others = oldItems.map(i => fakePlayer([i.uri]))

        const scoped = scopeMediaToActivePlayer(items, active, others, 14900)
        expect(scoped).toHaveLength(1)
        expect(scoped[0].uri).toBe(activeUrl)
    })

    test("excludes items owned by other feed players even before active player loads", () => {
        const items: DownloadableMedia[] = [
            {
                type: "http",
                uri: "https://v.redd.it/scrolledpost1/CMAF_720.mp4",
                extension: "mp4",
                mediaKind: "video",
                detectedAt: 1000,
            },
        ]
        const active = fakePlayer(["https://v.redd.it/newpost9999/HLSPlaylist.m3u8"])
        const others = [fakePlayer(["https://v.redd.it/scrolledpost1/HLSPlaylist.m3u8"])]

        const scoped = scopeMediaToActivePlayer(items, active, others, 5000)
        expect(scoped).toHaveLength(0)
    })

    test("scopes opaque blob/MSE feed items by activation recency when multiple players exist", () => {
        const items: DownloadableMedia[] = [
            {type: "hls", uri: "https://cdn.example.com/a/master.m3u8", extension: "m3u8", mediaKind: "video", detectedAt: 1000},
            {type: "hls", uri: "https://cdn.example.com/b/master.m3u8", extension: "m3u8", mediaKind: "video", detectedAt: 2000},
            {type: "hls", uri: "https://cdn.example.com/c/master.m3u8", extension: "m3u8", mediaKind: "video", detectedAt: 12000},
        ]
        const active = fakePlayer([])
        const others = [fakePlayer([]), fakePlayer([])]

        const scoped = scopeMediaToActivePlayer(items, active, others, 11500)
        expect(scoped).toHaveLength(1)
        expect(scoped[0].uri).toBe("https://cdn.example.com/c/master.m3u8")
    })

    test("preserves items on single-video pages regardless of age", () => {
        const items: DownloadableMedia[] = [
            {type: "hls", uri: "https://cdn.example.com/video/master.m3u8", extension: "m3u8", mediaKind: "video", detectedAt: 1000},
        ]
        const active = fakePlayer([])
        const scoped = scopeMediaToActivePlayer(items, active, [], 600_000)
        expect(scoped).toHaveLength(1)
    })
})

describe("filterJunkLinksForPopup", () => {
    test("YouTube: drops unverified googlevideo playback URLs and leaves main yt-dlp page link", () => {
        const ytPage: DownloadableMedia = {
            type: "http",
            uri: "https://www.youtube.com/watch?v=xzYAkx_yHOk",
            extension: "yt-dlp",
            displayName: "Hone Wali Biwi",
        }
        const playbackJunk: DownloadableMedia[] = Array.from({length: 7}, (_, idx) => ({
            type: "http",
            uri: `https://rr3---sn-25ge7nsd.googlevideo.com/videoplayback?itag=${137 + idx}&range=0-65535`,
            extension: "mp4",
            verification: "unverified",
            mediaKind: "video",
        }))

        const result = filterJunkLinksForPopup([ytPage, ...playbackJunk], true)
        expect(result).toHaveLength(1)
        expect(result[0].uri).toBe(ytPage.uri)
    })

    test("Kick: drops tiny 699.76 KB preview MP4 when main HLS stream is present", () => {
        const kickHls: DownloadableMedia = {
            type: "hls",
            uri: "https://stream.kick.com/master.m3u8",
            extension: "mp4",
            requiresYtDlp: true,
            manifestKind: "hls",
        }
        const tinyMp4: DownloadableMedia = {
            type: "http",
            uri: "https://cdn.kick.com/preview-clip.mp4",
            extension: "mp4",
            size: "699.76 KB",
            verification: "verified",
            mediaKind: "video",
        }

        const result = filterJunkLinksForPopup([kickHls, tinyMp4], false)
        expect(result).toHaveLength(1)
        expect(result[0].uri).toBe(kickHls.uri)
    })

    test("Reddit / direct HD MP4: preserves >= 2 MB verified MP4 alongside HLS", () => {
        const hls: DownloadableMedia = {
            type: "hls",
            uri: "https://v.redd.it/abc/HLSPlaylist.m3u8",
            extension: "mp4",
            requiresYtDlp: true,
        }
        const fullMp4: DownloadableMedia = {
            type: "http",
            uri: "https://packaged-media.redd.it/abc/pb/m2-res_720p.mp4",
            extension: "mp4",
            size: "7.35 MB",
            verification: "verified",
            mediaKind: "video",
        }

        const result = filterJunkLinksForPopup([hls, fullMp4], false)
        expect(result).toHaveLength(2)
    })

    test("keeps solo small MP4 when no other primary stream exists", () => {
        const soloShortClip: DownloadableMedia = {
            type: "http",
            uri: "https://example.com/short-meme.mp4",
            extension: "mp4",
            size: "699.76 KB",
            verification: "verified",
            mediaKind: "video",
        }

        const result = filterJunkLinksForPopup([soloShortClip], false)
        expect(result).toHaveLength(1)
    })
})
