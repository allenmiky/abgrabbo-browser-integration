import {describe, expect, test} from "vitest";
import type {DownloadableMedia} from "~/media/MediaOnTab";
import {buildMediaSubtitleInfo, getBadgeText, getBestChipText} from "~/popup/media/MediaPopupFormatting";

describe("MediaPopupFormatting", () => {
    const ytQualityItem: DownloadableMedia = {
        type: "http",
        uri: "https://www.youtube.com/watch?v=abc",
        extension: "mp4",
        resolution: "1080p",
        qualityLabel: "1080p30 (Full HD) · H.264",
        size: "343.12 MB",
        mediaKind: "video",
        requiresYtDlp: true,
        selectedQualityId: "1080p30-h264",
    }

    const hlsProtectedItem: DownloadableMedia = {
        type: "hls",
        uri: "https://cdn.example.com/master.m3u8",
        extension: "mp4",
        manifestKind: "hls",
        protected: true,
        requiresYtDlp: true,
        verification: "unverified",
    }

    const audioItem: DownloadableMedia = {
        type: "http",
        uri: "https://www.youtube.com/watch?v=abc",
        extension: "m4a",
        size: "5.20 MB",
        mediaKind: "audio",
        isAudioOnly: true,
        requiresYtDlp: true,
        selectedQualityId: "audio",
    }

    test("hides engine, protocol, and verification labels when showTechnicalDetails is false (default)", () => {
        const sub = buildMediaSubtitleInfo(ytQualityItem, false)
        expect(sub.details).toBe("343.12 MB")
        expect(sub.badge).toBeNull()
        expect(getBadgeText(ytQualityItem, 0, false)).toBe("1080p")

        const drmSub = buildMediaSubtitleInfo(hlsProtectedItem, false)
        expect(drmSub.badge).toBeNull()
        expect(getBadgeText(hlsProtectedItem, 0, false)).toBe("MP4")
        expect(getBestChipText([hlsProtectedItem], false)).toBe("MP4")

        const pageFallback: DownloadableMedia = {
            type: "http",
            uri: "https://example.com/video",
            extension: "yt-dlp",
            pageFallback: true,
            requiresYtDlp: true,
        }
        expect(getBestChipText([pageFallback], false)).toBe("MP4")
        expect(getBadgeText(pageFallback, 0, false)).toBe("MP4")

        // Practical playback hint stays visible even in clean mode
        const audioSub = buildMediaSubtitleInfo(audioItem, false)
        expect(audioSub.details).toBe("5.20 MB")
        expect(audioSub.badge?.text).toBe("audio only")
        expect(getBadgeText(audioItem, 1, false)).toBe("AUDIO")
    })

    test("shows full engine, protocol, and verification labels when showTechnicalDetails is true", () => {
        const sub = buildMediaSubtitleInfo(ytQualityItem, true)
        expect(sub.details).toBe("343.12 MB")
        expect(sub.badge?.text).toBe("via yt-dlp")

        const drmSub = buildMediaSubtitleInfo(hlsProtectedItem, true)
        expect(drmSub.badge?.text).toBe("protected · via yt-dlp")
        expect(getBadgeText(hlsProtectedItem, 0, true)).toBe("DRM")
        expect(getBestChipText([hlsProtectedItem], true)).toBe("DRM")

        const hlsPlain: DownloadableMedia = {
            type: "hls",
            uri: "https://cdn.example.com/live.m3u8",
            extension: "mp4",
            manifestKind: "hls",
            verification: "verified",
        }
        expect(getBadgeText(hlsPlain, 0, true)).toBe("HLS")
        expect(getBestChipText([hlsPlain], true)).toBe("HLS")
        expect(buildMediaSubtitleInfo(hlsPlain, true).badge).toEqual({
            text: "Verified",
            tone: "verified",
        })
    })
})
