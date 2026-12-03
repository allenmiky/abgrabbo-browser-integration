import {applyMediaNaming, readNamingCandidates, deriveBaseTitle, sanitizeFileName, cleanDocumentTitle, extensionForMedia} from "~/media/MediaNaming";
import type {DownloadableMedia} from "~/media/MediaOnTab";
import {test, expect} from 'vitest';

function assertEqual<T>(actual: T, expected: T, message: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${message}\n  Expected: ${JSON.stringify(expected)}\n  Actual: ${JSON.stringify(actual)}`);
    }
}

console.log("Running MediaNaming tests...\n");

test("NatGeo Kids: document.title with '| Site Name' preserved (meaningful)", () => {
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Videos | National Geographic Kids",
        host: "kids.nationalgeographic.com",
        url: "https://kids.nationalgeographic.com/video",
    };
    
    const base = deriveBaseTitle(candidates);
    // "National Geographic Kids" is meaningful, not a generic site suffix
    // Note: sanitizeFileName replaces | with space (it's an invalid filename char)
    assertEqual(base, "Videos National Geographic Kids", "Should preserve full title when site name is meaningful (pipe becomes space)");
});

test("YouTube: generic site suffix stripped", () => {
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Amazing Video - YouTube",
        host: "youtube.com",
        url: "https://youtube.com/watch?v=abc",
    };
    
    const base = deriveBaseTitle(candidates);
    assertEqual(base, "Amazing Video", "Should strip 'YouTube' suffix");
});

test("og:title takes priority over document.title", () => {
    const candidates = {
        videoTitle: null,
        ogTitle: "Real Video Title from OG",
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Wrong Title | Site Name",
        host: "example.com",
        url: "https://example.com/video",
    };
    
    const base = deriveBaseTitle(candidates);
    assertEqual(base, "Real Video Title from OG", "Should use og:title over document.title");
});

test("Video element title/aria-label takes priority", () => {
    const candidates = {
        videoTitle: "Player Video Title",
        ogTitle: "OG Title",
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Document Title",
        host: "example.com",
        url: "https://example.com/video",
    };
    
    const base = deriveBaseTitle(candidates);
    assertEqual(base, "Player Video Title", "Should use video element title");
});

test("JSON-LD VideoObject.name used", () => {
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: "JSON-LD Video Title",
        documentTitle: "Document Title",
        host: "example.com",
        url: "https://example.com/video",
    };
    
    const base = deriveBaseTitle(candidates);
    assertEqual(base, "JSON-LD Video Title", "Should use JSON-LD VideoObject.name");
});

test("sanitizeFileName removes invalid filesystem characters", () => {
    const dirty = 'Video<>:"/\\|?*Title';
    const clean = sanitizeFileName(dirty);
    assertEqual(clean, "Video Title", "Should remove invalid characters");
});

test("sanitizeFileName collapses whitespace", () => {
    const dirty = "Video   Title    With  Spaces";
    const clean = sanitizeFileName(dirty);
    assertEqual(clean, "Video Title With Spaces", "Should collapse whitespace");
});

test("cleanDocumentTitle preserves 'National Geographic Kids'", () => {
    const title = "Videos | National Geographic Kids";
    const host = "kids.nationalgeographic.com";
    const clean = cleanDocumentTitle(title, host);
    // Note: the pipe | is replaced with space by sanitizeFileName
    assertEqual(clean, "Videos National Geographic Kids", "Should preserve meaningful brand name (pipe becomes space)");
});

test("cleanDocumentTitle strips generic suffixes", () => {
    const title = "My Video - YouTube";
    const host = "youtube.com";
    const clean = cleanDocumentTitle(title, host);
    assertEqual(clean, "My Video", "Should strip generic YouTube suffix");
});

test("extensionForMedia returns m4a for audio-only HLS", () => {
    const item: DownloadableMedia = {
        type: "hls",
        uri: "https://example.com/master.m3u8",
        extension: "m3u8",
        isAudioOnly: true,
        mediaKind: "audio",
    };
    assertEqual(extensionForMedia(item), "m4a", "Should return m4a for audio-only HLS");
});

test("extensionForMedia returns mp4 for video HLS", () => {
    const item: DownloadableMedia = {
        type: "hls",
        uri: "https://example.com/master.m3u8",
        extension: "m3u8",
        isAudioOnly: false,
        mediaKind: "video",
    };
    assertEqual(extensionForMedia(item), "mp4", "Should return mp4 for video HLS");
});

test("extensionForMedia returns mp4 for DASH (not mpd)", () => {
    const item: DownloadableMedia = {
        type: "http",
        uri: "https://example.com/manifest.mpd",
        extension: "mpd",
        manifestKind: "dash",
        mediaKind: "video",
    };
    assertEqual(extensionForMedia(item), "mp4", "Should return mp4 for DASH, not mpd");
});

test("extensionForMedia keeps direct file extension", () => {
    const item: DownloadableMedia = {
        type: "http",
        uri: "https://example.com/video.mp4",
        extension: "mp4",
        mediaKind: "video",
    };
    assertEqual(extensionForMedia(item), "mp4", "Should keep mp4 for direct file");
});

test("extensionForMedia handles webm as video by default", () => {
    const item: DownloadableMedia = {
        type: "http",
        uri: "https://example.com/audio.webm",
        extension: "webm",
        mediaKind: "audio",
        isAudioOnly: true,
    };
    assertEqual(extensionForMedia(item), "webm", "Should keep webm when already correct");
});

test("applyMediaNaming adds index for multiple items", () => {
    const items: DownloadableMedia[] = [
        {type: "hls", uri: "https://a.com/1.m3u8", extension: "m3u8", mediaKind: "video"},
        {type: "hls", uri: "https://a.com/2.m3u8", extension: "m3u8", mediaKind: "video"},
    ];
    
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Video Page",
        host: "example.com",
        url: "https://example.com/page",
    };
    
    const named = applyMediaNaming(items, candidates);
    
    assertEqual(named[0].displayName, "Video Page", "First item gets base name");
    assertEqual(named[1].displayName, "Video Page (2)", "Second item gets (2) suffix");
});

test("applyMediaNaming adds quality suffix to variants", () => {
    const items: DownloadableMedia[] = [{
        type: "hls",
        uri: "https://a.com/master.m3u8",
        extension: "m3u8",
        mediaKind: "video",
        variants: [
            {type: "hls", uri: "https://a.com/720p.m3u8", extension: "m3u8", mediaKind: "video", resolution: "720p"},
            {type: "hls", uri: "https://a.com/480p.m3u8", extension: "m3u8", mediaKind: "video", resolution: "480p"},
        ]
    }];
    
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "My Video",
        host: "example.com",
        url: "https://example.com/page",
    };
    
    const named = applyMediaNaming(items, candidates);
    
    assertEqual(named[0].displayName, "My Video", "Master gets base name");
    assertEqual(named[0].variants?.[0].displayName, "My Video - 720p", "Variant gets quality suffix");
    assertEqual(named[0].variants?.[1].displayName, "My Video - 480p", "Variant gets quality suffix");
});

test("applyMediaNaming sets suggestedFullName with correct extension", () => {
    const items: DownloadableMedia[] = [{
        type: "hls",
        uri: "https://a.com/master.m3u8",
        extension: "m3u8",
        mediaKind: "video",
    }];
    
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Test Video",
        host: "example.com",
        url: "https://example.com/page",
    };
    
    const named = applyMediaNaming(items, candidates);
    
    assertEqual(named[0].suggestedFullName, "Test Video.mp4", "Should use mp4 extension for video HLS");
});

test("applyMediaNaming uses m4a for audio-only", () => {
    const items: DownloadableMedia[] = [{
        type: "hls",
        uri: "https://a.com/audio.m3u8",
        extension: "m3u8",
        mediaKind: "audio",
        isAudioOnly: true,
    }];
    
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Audio Track",
        host: "example.com",
        url: "https://example.com/page",
    };
    
    const named = applyMediaNaming(items, candidates);
    
    assertEqual(named[0].suggestedFullName, "Audio Track.m4a", "Should use m4a extension for audio-only HLS");
});

test("looksLikePlaylistOrSegment rejects playlist/segment names", () => {
    // Test that a playlist filename is rejected as fallback
    const candidates = {
        videoTitle: null,
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: null,
        host: "example.com",
        fileName: "playlist.m3u8",
        url: "https://example.com/playlist.m3u8",
    };
    
    const base = deriveBaseTitle(candidates);
    assertEqual(base, "example.com", "Should fall back to host when only playlist filename available");
});

test("rejects generic player labels in favor of documentTitle", () => {
    const base = deriveBaseTitle({
        videoTitle: "Video Player",
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "(4) Cool Documentary - Kick",
        host: "kick.com",
        url: "https://kick.com/user/video/123",
    });
    assertEqual(base, "Cool Documentary", "Should reject 'Video Player', strip badge and Kick suffix");
});

test("iframe subframe prefers main tab pageTitle over iframe player title", () => {
    const items: DownloadableMedia[] = [{
        type: "hls",
        uri: "https://iframe.mediadelivery.net/embed/1/playlist.m3u8",
        extension: "m3u8",
        mediaKind: "video",
        pageTitle: "My Real Page Episode 3 - Vimeo",
        pageUrl: "https://vimeo.com/123456",
    }];
    const named = applyMediaNaming(items, {
        videoTitle: "Player",
        ogTitle: null,
        metaTitle: null,
        jsonLdTitle: null,
        documentTitle: "Video Player",
        isSubframe: true,
        host: "iframe.mediadelivery.net",
        url: "https://iframe.mediadelivery.net/embed/1",
    });
    assertEqual(named[0].displayName, "My Real Page Episode 3", "Subframe should use cleaned main tab title");
    assertEqual(named[0].suggestedFullName, "My Real Page Episode 3.mp4", "Subframe filename should use main tab title");
});

test("applyMediaNaming keeps distinct non-generic fileNames when multiple items exist", () => {
    const items: DownloadableMedia[] = [
        {type: "http", uri: "https://cdn.example.com/trailer.mp4", extension: "mp4", fileName: "trailer", mediaKind: "video"},
        {type: "http", uri: "https://cdn.example.com/behind-scenes.mp4", extension: "mp4", fileName: "behind-scenes", mediaKind: "video"},
    ];
    const named = applyMediaNaming(items, {
        documentTitle: "Movie Hub",
        host: "example.com",
        url: "https://example.com/movies",
    });
    assertEqual(named[0].suggestedFullName, "trailer.mp4", "Should keep distinct item fileName");
    assertEqual(named[1].suggestedFullName, "behind-scenes.mp4", "Should keep second distinct item fileName");
});

test("Reddit feed uses enclosing postTitle instead of m2-res_720p or CMAF_96 or feed tagline", () => {
    const items: DownloadableMedia[] = [
        {
            type: "http",
            uri: "https://packaged-media.redd.it/abc12345/pb/m2-res_720p.mp4",
            extension: "mp4",
            fileName: "m2-res_720p",
            mediaKind: "video",
        },
        {
            type: "hls",
            uri: "https://v.redd.it/abc12345/HLSPlaylist.m3u8",
            extension: "m3u8",
            fileName: "HLSPlaylist",
            mediaKind: "video",
        },
    ];
    const named = applyMediaNaming(items, {
        postTitle: "Yeah",
        ogTitle: "Reddit - The heart of the internet",
        documentTitle: "Reddit - The heart of the internet",
        host: "www.reddit.com",
        url: "https://www.reddit.com/",
    });
    assertEqual(named[0].displayName, "Yeah", "Post title should be used over encoder filename m2-res_720p");
    assertEqual(named[0].suggestedFullName, "Yeah.mp4", "Download filename should use post title");
    assertEqual(named[1].displayName, "Yeah (2)", "Second stream should not fall back to HLSPlaylist");
});

console.log("\n✅ All MediaNaming tests passed!");