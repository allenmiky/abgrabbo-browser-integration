import _ from "lodash";

export function getContentLength(headers: Headers): number | null {
    const x = headers.get("content-length")
    if (x == null) {
        return null
    }
    return _.toInteger(x)
}

export function getContentType(headers: Headers): string | null {
    return headers.get("content-type")
}

export function getContentDisposition(headers: Headers): string | null {
    return headers.get("content-disposition")
}

export function getAcceptRanges(headers: Headers): string | null {
    return headers.get("accept-ranges")
}

/** Lowercase content type without parameters, e.g. "video/mp4; charset=utf-8" -> "video/mp4". */
export function getNormalizedContentType(headers: Headers): string {
    return (getContentType(headers) ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase()
}