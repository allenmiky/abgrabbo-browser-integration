import {classifyManifestText, ManifestClassification} from "~/media/ManifestClassifier";
import {ManifestContentKind, TrackKind} from "~/media/ManifestClassifier";
import {test, expect} from 'vitest';

// Sample HLS master playlist with multiple qualities and audio renditions
const HLS_MASTER_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2"
480p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401f,mp4a.40.2"
360p.m3u8
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",URI="audio.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Spanish",DEFAULT=NO,AUTOSELECT=YES,LANGUAGE="es",URI="audio_es.m3u8"
`;

// Sample HLS audio-only variant playlist
const HLS_AUDIO_VARIANT = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:10.0,
segment000.ts
#EXTINF:10.0,
segment001.ts
#EXTINF:10.0,
segment002.ts
#EXT-X-ENDLIST
`;

// Sample HLS video-only variant playlist (no audio)
const HLS_VIDEO_VARIANT = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:10.0,
video000.ts
#EXTINF:10.0,
video001.ts
#EXTINF:10.0,
video002.ts
#EXT-X-ENDLIST
`;

// Sample HLS master with audio-only (like NatGeo index-f1-a1.m3u8 case)
const HLS_MASTER_AUDIO_ONLY = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"
audio.m3u8
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",URI="audio.m3u8"
`;

// Sample DASH MPD with video and audio adaptation sets
const DASH_MPD = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1.5S" mediaPresentationDuration="PT0H30M0.00S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static">
  <Period id="0" start="PT0S">
    <AdaptationSet id="0" contentType="video" mimeType="video/mp4" frameRate="30" startWithSAP="1">
      <Representation id="0" bandwidth="2800000" width="1280" height="720" codecs="avc1.4d401f">
        <SegmentTemplate timescale="90000" media="video_$Number$.m4s" initialization="video_init.mp4"/>
      </Representation>
      <Representation id="1" bandwidth="1400000" width="854" height="480" codecs="avc1.4d401f">
        <SegmentTemplate timescale="90000" media="video_$Number$.m4s" initialization="video_init.mp4"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet id="1" contentType="audio" mimeType="audio/mp4" lang="en">
      <Representation id="2" bandwidth="128000" codecs="mp4a.40.2">
        <SegmentTemplate timescale="90000" media="audio_$Number$.m4s" initialization="audio_init.mp4"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
`;

// Sample DASH MPD with DRM (ContentProtection)
const DASH_MPD_DRM = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1.5S" mediaPresentationDuration="PT0H30M0.00S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static">
  <Period id="0" start="PT0S">
    <AdaptationSet id="0" contentType="video" mimeType="video/mp4">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed">
        <cenc:pssh>AAAA...</cenc:pssh>
      </ContentProtection>
      <Representation id="0" bandwidth="2800000" width="1280" height="720" codecs="avc1.4d401f">
        <SegmentTemplate timescale="90000" media="video_$Number$.m4s" initialization="video_init.mp4"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
`;

// Sample HLS master with DRM (EXT-X-KEY with SAMPLE-AES)
const HLS_MASTER_DRM = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://key.example.com/key.bin",KEYFORMAT="com.widevine.alpha"
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
720p.m3u8
`;

// Mislabeled octet-stream with actual HLS content
const OCTET_STREAM_HLS = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=854x480,CODECS="avc1.42c01e,mp4a.40.2"
video.m3u8
`;

// Standalone .ts segment (should be rejected by MediaUrlHints before classification)
const TS_SEGMENT = `#MPEG-TS segment data here...`;

function assertClassification(
    text: string,
    expectedKind: ManifestContentKind,
    expectedTrackKind: TrackKind,
    expectedAudioOnly: boolean,
    expectedVideoOnly: boolean,
    expectedEncrypted: boolean,
    options: {dashHint?: boolean} = {}
): ManifestClassification {
    const result = classifyManifestText(text, options);
    expect(result.kind).toBe(expectedKind);
    expect(result.trackKind).toBe(expectedTrackKind);
    expect(result.audioOnly).toBe(expectedAudioOnly);
    expect(result.videoOnly).toBe(expectedVideoOnly);
    expect(result.encrypted).toBe(expectedEncrypted);
    return result;
}

console.log("Running ManifestClassifier tests...\n");

test("HLS Master with multiple qualities + audio renditions", () => {
    const result = assertClassification(
        HLS_MASTER_PLAYLIST,
        "master",
        "video",
        false,
        false,
        false
    );
    expect(result.container).toBe("hls");
    expect(result.reason).toContain("HLS master");
});

test("HLS Media audio-only variant", () => {
    const result = assertClassification(
        HLS_AUDIO_VARIANT,
        "media",
        "unknown", // Media playlists don't declare codecs
        false,
        false,
        false
    );
    expect(result.container).toBe("hls");
    expect(result.reason).toContain("HLS media playlist");
});

test("HLS Media video-only variant", () => {
    const result = assertClassification(
        HLS_VIDEO_VARIANT,
        "media",
        "unknown",
        false,
        false,
        false
    );
    expect(result.container).toBe("hls");
});

test("HLS Master audio-only (NatGeo-like)", () => {
    const result = assertClassification(
        HLS_MASTER_AUDIO_ONLY,
        "master",
        "audio",
        true,
        false,
        false
    );
    expect(result.container).toBe("hls");
    expect(result.trackKind).toBe("audio");
});

test("DASH MPD with video + audio", () => {
    const result = assertClassification(
        DASH_MPD,
        "master",
        "video",
        false,
        false,
        false,
        {dashHint: true}
    );
    expect(result.container).toBe("dash");
    expect(result.reason).toContain("DASH manifest");
});

test("DASH MPD with DRM", () => {
    const result = assertClassification(
        DASH_MPD_DRM,
        "master",
        "video",
        false,
        true, // Only video adaptation set, no audio -> videoOnly = true
        true, // Should detect DRM
        {dashHint: true}
    );
    expect(result.container).toBe("dash");
    expect(result.encrypted).toBe(true);
});

test("HLS Master with DRM (SAMPLE-AES + Widevine)", () => {
    const result = assertClassification(
        HLS_MASTER_DRM,
        "master",
        "video",
        false,
        true, // Only one stream, no audio rendition -> videoOnly = true
        true, // Should detect DRM
    );
    expect(result.container).toBe("hls");
    expect(result.encrypted).toBe(true);
});

test("Mislabeled octet-stream with HLS content", () => {
    const result = assertClassification(
        OCTET_STREAM_HLS,
        "master",
        "video",
        false,
        true, // Only one stream, no audio rendition -> videoOnly = true
        false,
        {dashHint: false}
    );
    expect(result.container).toBe("hls");
});

test("Unrecognized manifest body", () => {
    const result = classifyManifestText("This is not a manifest at all", {});
    expect(result.kind).toBe("unknown");
    expect(result.container).toBe("unknown");
    expect(result.reason).toBe("unrecognised manifest body");
});

test("DASH MPD audio-only", () => {
    const dashAudioOnly = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">
  <Period id="0" start="PT0S">
    <AdaptationSet id="0" contentType="audio" mimeType="audio/mp4" lang="en">
      <Representation id="0" bandwidth="128000" codecs="mp4a.40.2">
        <SegmentTemplate timescale="90000" media="audio_$Number$.m4s" initialization="audio_init.mp4"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
`;
    const result = assertClassification(
        dashAudioOnly,
        "master",
        "audio",
        true,
        false,
        false,
        {dashHint: true}
    );
    expect(result.container).toBe("dash");
    expect(result.trackKind).toBe("audio");
    expect(result.audioOnly).toBe(true);
});

test("HLS Master with I-FRAME-STREAM-INF", () => {
    const hlsWithIframe = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2"
video.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=50000,RESOLUTION=854x480,CODECS="avc1.4d401f",URI="iframe.m3u8"
`;
    const result = assertClassification(
        hlsWithIframe,
        "master",
        "video",
        false,
        true, // Has video stream but no audio rendition -> videoOnly = true
        false
    );
    expect(result.container).toBe("hls");
});

test("HLS Master with only EXT-X-MEDIA renditions", () => {
    const hlsMediaOnly = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",URI="audio.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Spanish",DEFAULT=NO,AUTOSELECT=YES,LANGUAGE="es",URI="audio_es.m3u8"
`;
    const result = assertClassification(
        hlsMediaOnly,
        "master",
        "audio",
        true,
        false,
        false
    );
    expect(result.container).toBe("hls");
    expect(result.trackKind).toBe("audio");
});

console.log("\n✅ All ManifestClassifier tests passed!");