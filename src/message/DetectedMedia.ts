import {DownloadableMedia} from "~/media/MediaOnTab";

/** Snapshot sent to a content script when it boots or when media changes. */
export type DetectedMediaMessage = {
    generation: number,
    items: DownloadableMedia[],
}
