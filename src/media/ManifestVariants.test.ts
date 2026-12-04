import {describe, expect, test} from "vitest";
import {buildVariantsFromProbedQualities, extractManifestVariantMedia} from "~/media/ManifestVariants";
import {classifyManifestText} from "~/media/ManifestClassifier";

describe("ManifestVariants", () => {
    test("extracts sorted HLS resolutions + Audio Only from HLS master playlist", () => {
        const master = [
            "#EXTM3U",
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="Main",DEFAULT=YES,URI="audio.m3u8"',
            '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,AUDIO="aac"',
            "480p.m3u8",
            '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,AUDIO="aac"',
            "1080p.m3u8",
            '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,AUDIO="aac"',
            "720p.m3u8",
        ].join("\n")

        const classification = classifyManifestText(master)
        const variants = extractManifestVariantMedia(
            "https://stream.kick.com/master.m3u8",
            master,
            classification,
            {type: "hls", pageTitle: "Kick VOD"},
        )

        expect(variants).toBeDefined()
        expect(variants!.map(v => v.selectedQualityId)).toEqual(["1080p", "720p", "480p", "audio"])
        expect(variants![0].qualityLabel).toBe("1080p (Full HD)")
        expect(variants![0].selectedFormatId).toContain("height<=1080")
        const audio = variants!.at(-1)!
        expect(audio.isAudioOnly).toBe(true)
        expect(audio.extension).toBe("m4a")
        expect(audio.selectedFormatId).toBe("ba/b")
    })

    test("extracts sorted DASH resolutions + Audio Only from MPD manifest", () => {
        const mpd = `<?xml version="1.0"?>
<MPD>
  <Period>
    <AdaptationSet mimeType="video/mp4" contentType="video">
      <Representation id="v1" height="720" bandwidth="2500000" />
      <Representation id="v2" height="1080" bandwidth="5000000" />
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" contentType="audio">
      <Representation id="a1" bandwidth="128000" />
    </AdaptationSet>
  </Period>
</MPD>`
        const classification = classifyManifestText(mpd, {dashHint: true})
        const variants = extractManifestVariantMedia(
            "https://cdn.example.com/manifest.mpd",
            mpd,
            classification,
            {type: "http"},
        )

        expect(variants).toBeDefined()
        expect(variants!.map(v => v.selectedQualityId)).toEqual(["1080p", "720p", "audio"])
    })

    test("maps probed yt-dlp qualities including Audio Only with formatted size", () => {
        const variants = buildVariantsFromProbedQualities("https://www.youtube.com/watch?v=abc", [
            {id: "best", label: "Best Quality (Auto)", formatSelector: "315+140", fileSizeBytes: 200_000_000},
            {id: "1080p60-h264", label: "1080p60 (Full HD) · H.264", formatSelector: "299+140", fileSizeBytes: 104_857_600, resolution: "1080p", extension: "mp4"},
            {id: "1080p60-av1", label: "1080p60 (Full HD) · AV1", formatSelector: "399+140", fileSizeBytes: 60_000_000, isAlternative: true, resolution: "1080p", extension: "mp4"},
            {id: "audio", label: "Audio Only · AAC", formatSelector: "ba/b", fileSizeBytes: 5_242_880, isAudioOnly: true, extension: "m4a"},
        ])

        expect(variants).toBeDefined()
        expect(variants!.map(v => v.selectedQualityId)).toEqual(["1080p60-h264", "audio"])
        expect(variants![0].size).toBe("100.00 MB")
        expect(variants![0].selectedFormatId).toBe("299+140")
        expect(variants![1].isAudioOnly).toBe(true)
        expect(variants![1].extension).toBe("m4a")
        expect(variants![1].size).toBe("5.00 MB")
    })

    test("preserves base headers and metadata for probed sniffed manifests, and skips 1-choice dropdown", () => {
        const single = buildVariantsFromProbedQualities("https://cdn.example.com/720p.m3u8", [
            {id: "best", label: "Best Quality (Auto)", formatSelector: "0"},
            {id: "720p", label: "720p (HD)", formatSelector: "0", resolution: "720p"},
        ])
        expect(single).toBeUndefined()

        const multi = buildVariantsFromProbedQualities(
            "https://net52.cc/hls/81993531.m3u8",
            [
                {id: "1080p", label: "1080p (Full HD)", formatSelector: "bv*[height<=1080]+ba/b", resolution: "1080p"},
                {id: "720p", label: "720p (HD)", formatSelector: "bv*[height<=720]+ba/b", resolution: "720p"},
                {id: "audio", label: "Audio Only · AAC", formatSelector: "ba/b", isAudioOnly: true, extension: "m4a"},
            ],
            {
                requestHeaders: {Referer: "https://net52.cc/"},
                pageTitle: "NetMirror",
                fileName: "episode_1",
            },
        )
        expect(multi).toBeDefined()
        expect(multi!.length).toBe(3)
        expect(multi![0].requestHeaders).toEqual({Referer: "https://net52.cc/"})
        expect(multi![0].pageTitle).toBe("NetMirror")
        expect(multi![0].fileName).toBe("episode_1")
    })
})
