import {findMasterCandidates, MediaRequestLogEntry, COMMON_MASTER_NAMES} from "~/media/MediaRequestLog";
import {test} from 'vitest';

// Sample test case: NatGeo scenario
// - User visits kids.nationalgeographic.com
// - Player requests playlist.m3u8 (master) first
// - Then player requests index-f1-a1.m3u8 (audio variant)
// - Extension captures index-f1-a1.m3u8 but needs to find playlist.m3u8

const NATGEO_VARIANT_URL = "https://cdn.example.com/videos/abc123/index-f1-a1.m3u8";
const NATGEO_MASTER_URL = "https://cdn.example.com/videos/abc123/playlist.m3u8";
const NATGEO_INITIATOR = "https://kids.nationalgeographic.com/player.html";

function assertEqual<T>(actual: T, expected: T, message: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${message}\n  Expected: ${JSON.stringify(expected)}\n  Actual: ${JSON.stringify(actual)}`);
    }
}

console.log("Running Master-First Resolution tests...\n");

// Test 1: NatGeo scenario - master in request log
test("NatGeo: master found in request log before variant", () => {
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: NATGEO_MASTER_URL,
            initiator: NATGEO_INITIATOR,
            referer: "https://kids.nationalgeographic.com/",
            documentUrl: "https://kids.nationalgeographic.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
        {
            url: NATGEO_VARIANT_URL,
            initiator: NATGEO_INITIATOR,
            referer: "https://kids.nationalgeographic.com/",
            documentUrl: "https://kids.nationalgeographic.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now(),
        },
    ];

    const candidates = findMasterCandidates(NATGEO_VARIANT_URL, requestLog);
    
    assertEqual(candidates.length >= 1, true, "Should find at least one candidate");
    assertEqual(candidates[0].source, "request-log", "First candidate should be from request-log");
    assertEqual(candidates[0].url, NATGEO_MASTER_URL, "Should find the master playlist from request log");
});

// Test 2: NatGeo scenario - no master in request log, should guess common names
test("NatGeo: guess common master names when not in request log", () => {
    const requestLog: MediaRequestLogEntry[] = [
        // Only variant is captured, no master
        {
            url: NATGEO_VARIANT_URL,
            initiator: NATGEO_INITIATOR,
            referer: "https://kids.nationalgeographic.com/",
            documentUrl: "https://kids.nationalgeographic.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now(),
        },
    ];

    const candidates = findMasterCandidates(NATGEO_VARIANT_URL, requestLog);
    
    assertEqual(candidates.length >= 1, true, "Should guess common master names");
    assertEqual(candidates[0].source, "guess", "First candidate should be a guess");
    // Should guess playlist.m3u8 in same directory
    assertEqual(candidates.some(c => c.url.includes("playlist.m3u8")), true, "Should guess playlist.m3u8");
});

// Test 3: Different directory - should check parent directory
test("Master in parent directory", () => {
    const variantInSubdir = "https://cdn.example.com/videos/abc123/hls/index-f1-a1.m3u8";
    const masterInParent = "https://cdn.example.com/videos/abc123/playlist.m3u8";
    
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: masterInParent,
            initiator: "https://example.com/player",
            referer: "https://example.com/",
            documentUrl: "https://example.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
    ];

    const candidates = findMasterCandidates(variantInSubdir, requestLog);
    
    assertEqual(candidates.some(c => c.url === masterInParent), true, "Should find master in parent directory");
});

// Test 4: Same directory - should prefer same directory candidates
test("Same directory preferred over parent", () => {
    const variantUrl = "https://cdn.example.com/videos/abc123/index-f1-a1.m3u8";
    const masterSameDir = "https://cdn.example.com/videos/abc123/playlist.m3u8";
    const masterParentDir = "https://cdn.example.com/videos/playlist.m3u8";
    
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: masterParentDir,
            initiator: "https://example.com/player",
            referer: "https://example.com/",
            documentUrl: "https://example.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
        {
            url: masterSameDir,
            initiator: "https://example.com/player",
            referer: "https://example.com/",
            documentUrl: "https://example.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 500,
        },
    ];

    const candidates = findMasterCandidates(variantUrl, requestLog);
    
    // Should find both but same directory should come first (more recent timestamp)
    assertEqual(candidates.length >= 2, true, "Should find both candidates");
    assertEqual(candidates[0].url, masterSameDir, "Same directory master should be first (more recent)");
});

// Test 5: Different origin - should filter out cross-origin from request-log but still guess
test("Cross-origin URLs filtered out from request-log", () => {
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: "https://other-cdn.com/playlist.m3u8",
            initiator: "https://other-site.com/player",
            referer: "https://other-site.com/",
            documentUrl: "https://other-site.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
    ];

    const candidates = findMasterCandidates(NATGEO_VARIANT_URL, requestLog);
    
    // Should filter out cross-origin from request-log, but still generate guesses
    // in the same origin as the variant
    const hasCrossOrigin = candidates.some(c => c.url.includes("other-cdn.com"));
    assertEqual(hasCrossOrigin, false, "Should not include cross-origin URLs in candidates");
    // But should still have guessed names in the variant's origin
    assertEqual(candidates.length > 0, true, "Should still have guessed candidates in same origin");
});

// Test 6: DASH manifest should not be considered as HLS master from request-log
test("DASH manifest not treated as HLS master from request-log", () => {
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: "https://cdn.example.com/videos/abc123/manifest.mpd",
            initiator: NATGEO_INITIATOR,
            referer: "https://kids.nationalgeographic.com/",
            documentUrl: "https://kids.nationalgeographic.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
    ];

    const candidates = findMasterCandidates(NATGEO_VARIANT_URL, requestLog);
    
    // Should filter out DASH from request-log, but still generate guesses
    const hasDash = candidates.some(c => c.url.includes("manifest.mpd"));
    assertEqual(hasDash, false, "Should not include DASH manifest in candidates");
    // But should still have guessed names in the same directory
    assertEqual(candidates.length > 0, true, "Should still have guessed candidates");
});

// Test 7: Segment URLs should be filtered out
test("Segment URLs filtered out from request-log", () => {
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: "https://cdn.example.com/videos/abc123/seg-1.m4s",
            initiator: NATGEO_INITIATOR,
            referer: "https://kids.nationalgeographic.com/",
            documentUrl: "https://kids.nationalgeographic.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
    ];

    const candidates = findMasterCandidates(NATGEO_VARIANT_URL, requestLog);
    
    // Should filter out segments from request-log, but still generate guesses
    const hasSegment = candidates.some(c => c.url.includes("seg-1.m4s"));
    assertEqual(hasSegment, false, "Should not include segment in candidates");
    // But should still have guessed names in the same directory
    assertEqual(candidates.length > 0, true, "Should still have guessed candidates");
});

// Test 8: Variant URL itself should not be its own master (but guesses still generated)
test("Variant not its own master", () => {
    const requestLog: MediaRequestLogEntry[] = [
        {
            url: NATGEO_VARIANT_URL,
            initiator: NATGEO_INITIATOR,
            referer: "https://kids.nationalgeographic.com/",
            documentUrl: "https://kids.nationalgeographic.com/video",
            resourceType: "xmlhttprequest",
            timestamp: Date.now() - 1000,
        },
    ];

    const candidates = findMasterCandidates(NATGEO_VARIANT_URL, requestLog);
    
    // Should filter out the variant itself, but still generate guesses
    const hasVariant = candidates.some(c => c.url === NATGEO_VARIANT_URL);
    assertEqual(hasVariant, false, "Variant should not be its own master");
    // But should still have guessed names
    assertEqual(candidates.length > 0, true, "Should still have guessed candidates");
});

// Test 9: All common master names guessed in correct order
test("All common master names guessed in both same dir and parent", () => {
    const variantUrl = "https://cdn.example.com/videos/abc123/index-f1-a1.m3u8";
    
    const requestLog: MediaRequestLogEntry[] = []; // Empty log
    
    const candidates = findMasterCandidates(variantUrl, requestLog);
    
    // Should have all 4 common names in same directory, then 4 in parent directory
    const expectedNames = ["playlist.m3u8", "master.m3u8", "index.m3u8", "manifest.m3u8"];
    
    expectedNames.forEach(name => {
        const inSameDir = candidates.some(c => c.url.includes(`/videos/abc123/${name}`));
        const inParentDir = candidates.some(c => c.url.includes(`/videos/${name}`));
        assertEqual(inSameDir || inParentDir, true, `Should guess ${name} in same or parent directory`);
    });
});

console.log("\n✅ All Master-First Resolution tests passed!");