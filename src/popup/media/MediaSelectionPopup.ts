import {DownloadableMedia} from "~/media/MediaOnTab"
import browser from "webextension-polyfill"
import {isComposedDescendant, querySelectorAllDeep} from "~/utils/DomQuery"

let popupEl: HTMLDivElement | null = null
let popupShadow: ShadowRoot | null = null
let dismissed = false
let listVisible = false
let onItemClick: ((item: DownloadableMedia) => void) | undefined
/** Remember where the user dropped the popup so re-renders & SPA nav don't reset it. */
let droppedPosition: { left: number, top: number } | null = null
let currentItems: DownloadableMedia[] = []
let trackedMedia: HTMLElement | null = null
let lastNotifiedMedia: HTMLElement | null = null
let isUpdatingPopup = false
let onActiveMediaChange: ((media: HTMLElement | null) => void) | undefined
let resizeObserver: ResizeObserver | null = null
let domObserver: MutationObserver | null = null
let trackedEventsBound = false
let rafPending = false
let faintTimer = 0
let statusTimer = 0
let listenersAttached = false

const INSET = 10
const DRAG_PX = 4
const IDLE_FAINT_MS = 2800

function isSubframe(): boolean {
    try {
        return window !== window.top
    } catch {
        return true
    }
}

function isPageDark(): boolean {
    const sysDark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
    const root = document.documentElement
    const body = document.body
    for (const el of [body, root]) {
        if (!el) continue
        const attr = (
            el.getAttribute("theme") ||
            el.getAttribute("data-theme") ||
            el.getAttribute("data-color-mode") ||
            el.getAttribute("data-bs-theme") ||
            ""
        ).toLowerCase()
        if (el.hasAttribute("dark") || attr.includes("dark")) return true
        if (attr === "light") return false
        try {
            const bg = getComputedStyle(el).backgroundColor
            const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
            if (m) {
                const alpha = m[4] !== undefined ? Number(m[4]) : 1
                if (alpha > 0.2) {
                    const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255
                    return lum < 0.45
                }
            }
        } catch {
            // ignore
        }
    }
    return sysDark
}

function clampToViewport(left: number, top: number, w: number, h: number) {
    const maxLeft = Math.max(4, window.innerWidth - w - 4)
    const maxTop = Math.max(4, window.innerHeight - h - 4)
    return {
        left: Math.min(Math.max(4, left), maxLeft),
        top: Math.min(Math.max(4, top), maxTop),
    }
}

function isRectVisibleInViewport(r: DOMRect): boolean {
    return r.right > 20 && r.left < window.innerWidth - 20 && r.bottom > 20 && r.top < window.innerHeight - 20
}

export function findAllMediaPlayers(): HTMLElement[] {
    const players: HTMLElement[] = []
    for (const el of querySelectorAllDeep<HTMLMediaElement>("video, audio", document, popupEl)) {
        if (el instanceof HTMLVideoElement || el instanceof HTMLAudioElement) {
            players.push(el)
        }
    }
    for (const selector of ["shreddit-player", "shreddit-player-2"]) {
        for (const host of querySelectorAllDeep<HTMLElement>(selector, document, popupEl)) {
            if (!players.some(p => isComposedDescendant(host, p))) {
                players.push(host)
            }
        }
    }
    return players
}

export function getBiggestMediaPlayer(): HTMLElement | null {
    let best: HTMLElement | null = null
    let bestArea = 0

    for (const el of querySelectorAllDeep<HTMLMediaElement>("video, audio", document, popupEl)) {
        if (!(el instanceof HTMLVideoElement || el instanceof HTMLAudioElement)) continue
        try {
            const style = getComputedStyle(el)
            if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue
        } catch {
            continue
        }
        const rect = el.getBoundingClientRect()
        if (el instanceof HTMLVideoElement) {
            if (rect.width < 180 || rect.height < 100) continue
        } else {
            if ((!el.controls && rect.height < 24) || rect.width < 120 || rect.height < 24) continue
        }
        if (!isRectVisibleInViewport(rect)) continue
        const area = rect.width * rect.height
        if (area > bestArea) {
            bestArea = area
            best = el
        }
    }

    // Fallback for Web-Component / closed Shadow-DOM players (Reddit shreddit-player, YouTube before play, etc.)
    if (!best) {
        const containerSelectors = [
            "shreddit-player",
            "shreddit-player-2",
            ...( /^(?:www\.)?youtube(?:-nocookie)?\.com$/.test(location.hostname) ? ["#movie_player"] : [] ),
        ]
        for (const selector of containerSelectors) {
            for (const player of querySelectorAllDeep<HTMLElement>(selector, document, popupEl)) {
                const pr = player.getBoundingClientRect()
                if (pr.width >= 180 && pr.height >= 100 && isRectVisibleInViewport(pr)) {
                    const area = pr.width * pr.height
                    if (area > bestArea) {
                        bestArea = area
                        best = player
                    }
                }
            }
        }
    }

    return best
}

function attachToLayer(wrapper: HTMLDivElement, media: HTMLElement | null) {
    const fs = document.fullscreenElement
    if (fs && media && (fs === media || !isComposedDescendant(fs, media))) {
        if (wrapper.hasAttribute("popover")) {
            try {
                if (wrapper.matches(":popover-open")) (wrapper as any).hidePopover()
            } catch {
                // ignored
            }
            wrapper.removeAttribute("popover")
        }
        return
    }
    const parent = (fs && media && isComposedDescendant(fs, media)) ? fs : document.documentElement
    if (wrapper.parentNode !== parent) {
        parent.appendChild(wrapper)
    }
    if (fs && typeof (wrapper as any).showPopover === "function") {
        try {
            if (!wrapper.hasAttribute("popover")) wrapper.setAttribute("popover", "manual")
            if (!wrapper.matches(":popover-open")) (wrapper as any).showPopover()
        } catch {
            // ignored
        }
    } else if (wrapper.hasAttribute("popover")) {
        try {
            if (wrapper.matches(":popover-open")) (wrapper as any).hidePopover()
        } catch {
            // ignored
        }
        wrapper.removeAttribute("popover")
    }
}

function applyHostStyles(el: HTMLDivElement, left: number, top: number, visible = true) {
    el.style.setProperty("all", "initial", "important")
    el.style.setProperty("position", "fixed", "important")
    el.style.setProperty("display", visible ? "block" : "none", "important")
    el.style.setProperty("width", "fit-content", "important")
    el.style.setProperty("max-width", "calc(100vw - 8px)", "important")
    el.style.setProperty("left", `${Math.round(left)}px`, "important")
    el.style.setProperty("top", `${Math.round(top)}px`, "important")
    el.style.setProperty("z-index", "2147483647", "important")
    el.style.setProperty("pointer-events", "auto", "important")
    el.style.setProperty("contain", "layout style", "important")
}

function placeMenu() {
    if (!popupEl || !popupShadow || !listVisible) return
    const pill = popupShadow.querySelector<HTMLDivElement>(".pill")
    const menu = popupShadow.querySelector<HTMLDivElement>(".menu")
    const rows = popupShadow.querySelector<HTMLDivElement>(".rows")
    if (!pill || !menu || !rows) return

    const pillRect = popupEl.getBoundingClientRect()
    const pillH = pill.offsetHeight || 30
    const pillW = pill.offsetWidth || 160
    const gap = 6

    rows.style.maxHeight = ""
    const menuH = menu.offsetHeight || 220
    const menuW = menu.offsetWidth || 310

    const spaceBelow = window.innerHeight - (pillRect.top + pillH + gap) - 8
    const spaceAbove = pillRect.top - gap - 8

    let topPos: number
    if (spaceBelow >= menuH || spaceBelow >= spaceAbove) {
        topPos = pillH + gap
        if (spaceBelow < menuH) {
            const chromeH = menuH - rows.offsetHeight
            rows.style.maxHeight = `${Math.max(96, spaceBelow - chromeH)}px`
        }
    } else {
        if (spaceAbove < menuH) {
            const chromeH = menuH - rows.offsetHeight
            rows.style.maxHeight = `${Math.max(96, spaceAbove - chromeH)}px`
        }
        const adjustedH = menu.offsetHeight || menuH
        topPos = -(adjustedH + gap)
    }

    const onRightHalf = pillRect.left + pillW / 2 > window.innerWidth / 2
    let leftPos = onRightHalf ? pillW - menuW : 0
    if (pillRect.left + leftPos < 4) {
        leftPos = 4 - pillRect.left
    } else if (pillRect.left + leftPos + menuW > window.innerWidth - 4) {
        leftPos = window.innerWidth - 4 - menuW - pillRect.left
    }

    menu.style.top = `${Math.round(topPos)}px`
    menu.style.left = `${Math.round(leftPos)}px`
}

function reposition() {
    if (!popupEl || !popupShadow) return
    const pill = popupShadow.querySelector<HTMLDivElement>(".pill")
    if (!pill) return

    const media = getBiggestMediaPlayer()
    bindMediaObserver(media)
    attachToLayer(popupEl, media)

    const w = pill.offsetWidth || 180
    const h = pill.offsetHeight || 30

    if (media) {
        const mr = media.getBoundingClientRect()
        pill.classList.toggle("compact", mr.width < 320)
    } else {
        pill.classList.remove("compact")
    }

    if (droppedPosition) {
        const clamped = clampToViewport(droppedPosition.left, droppedPosition.top, w, h)
        applyHostStyles(popupEl, clamped.left, clamped.top, true)
    } else if (media) {
        const mr = media.getBoundingClientRect()
        const boxLeft = Math.max(mr.left, 0)
        const boxRight = Math.min(mr.right, window.innerWidth)
        const boxTop = Math.max(mr.top, 0)
        const boxBottom = Math.min(mr.bottom, window.innerHeight)

        // Keep the pill strictly inside the visible corner of the video box.
        const rawLeft = Math.max(boxLeft + INSET, boxRight - w - INSET)
        const rawTop = Math.min(Math.max(mr.top + INSET, boxTop + INSET), Math.max(boxTop + INSET, boxBottom - h - INSET))
        const clamped = clampToViewport(rawLeft, rawTop, w, h)
        applyHostStyles(popupEl, clamped.left, clamped.top, true)
    } else {
        // If there is a video/audio element on the page that is currently scrolled out of view or hidden,
        // hide the pill until it comes into view instead of floating randomly on the screen.
        const hasAnyMediaEl = querySelectorAllDeep("video, audio, shreddit-player, shreddit-player-2", document, popupEl).length > 0
        if (isSubframe() || hasAnyMediaEl) {
            applyHostStyles(popupEl, 0, 0, false)
            return
        }
        const clamped = clampToViewport(window.innerWidth - w - 14, 14, w, h)
        applyHostStyles(popupEl, clamped.left, clamped.top, true)
    }

    if (listVisible) {
        placeMenu()
    }
}

function scheduleReposition() {
    if (rafPending || !popupEl) return
    rafPending = true
    requestAnimationFrame(() => {
        rafPending = false
        reposition()
    })
}

function wakePill() {
    if (!popupShadow) return
    const pill = popupShadow.querySelector<HTMLDivElement>(".pill")
    if (!pill) return
    pill.classList.remove("faint")
    window.clearTimeout(faintTimer)
    faintTimer = window.setTimeout(() => {
        if (!popupShadow || listVisible) return
        const p = popupShadow.querySelector<HTMLDivElement>(".pill")
        if (!p || p.classList.contains("dragging") || p.matches(":hover")) return
        p.classList.add("faint")
    }, IDLE_FAINT_MS)
}

function bindMediaObserver(media: HTMLElement | null) {
    if (trackedMedia === media) return
    if (resizeObserver) {
        resizeObserver.disconnect()
        resizeObserver = null
    }
    trackedMedia = media
    if (media && typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(() => scheduleReposition())
        resizeObserver.observe(media)
    }
    if (media && !trackedEventsBound) {
        trackedEventsBound = true
        document.addEventListener("pointermove", (e) => {
            if (!trackedMedia || !popupEl) return
            const r = trackedMedia.getBoundingClientRect()
            if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
                wakePill()
            }
        }, {passive: true})
    }
    if (!isUpdatingPopup && media !== lastNotifiedMedia) {
        lastNotifiedMedia = media
        queueMicrotask(() => onActiveMediaChange?.(media))
    }
}

export function setActiveMediaChangeListener(callback: (media: HTMLElement | null) => void) {
    onActiveMediaChange = callback
}

function ensureGlobalListeners() {
    if (listenersAttached) return
    listenersAttached = true
    window.addEventListener("scroll", scheduleReposition, {capture: true, passive: true})
    window.addEventListener("resize", scheduleReposition, {passive: true})
    document.addEventListener("fullscreenchange", scheduleReposition)
    if (typeof MutationObserver === "function" && document.documentElement) {
        domObserver = new MutationObserver(() => {
            if (popupEl && !droppedPosition) {
                scheduleReposition()
            }
        })
        domObserver.observe(document.documentElement, {childList: true, subtree: true})
    }
}

function syncHomeButton() {
    if (!popupShadow) return
    const homeBtn = popupShadow.querySelector<HTMLButtonElement>('[data-act="home"]')
    if (homeBtn) {
        homeBtn.hidden = droppedPosition === null
    }
}

function setMenuVisible(visible: boolean) {
    if (!popupShadow) return
    listVisible = visible
    const menu = popupShadow.querySelector<HTMLDivElement>(".menu")
    const more = popupShadow.querySelector<HTMLButtonElement>(".more")
    if (menu) menu.classList.toggle("open", visible)
    if (more) more.setAttribute("aria-expanded", String(visible))
    if (visible) {
        wakePill()
        syncHomeButton()
        placeMenu()
    } else {
        wakePill()
    }
}

function flashSentState() {
    if (!popupShadow) return
    const pill = popupShadow.querySelector<HTMLDivElement>(".pill")
    const label = popupShadow.querySelector<HTMLSpanElement>(".go .label")
    if (!pill || !label) return
    const prevText = label.textContent
    pill.dataset.state = "sent"
    label.textContent = "Sent to Grabbo"
    wakePill()
    window.clearTimeout(statusTimer)
    statusTimer = window.setTimeout(() => {
        if (!popupShadow) return
        pill.dataset.state = "ready"
        label.textContent = prevText
        scheduleReposition()
    }, 1600)
}

function makeDraggable(wrapper: HTMLDivElement, goBtn: HTMLButtonElement) {
    let startX = 0
    let startY = 0
    let originLeft = 0
    let originTop = 0
    let dragging = false
    let moved = false

    goBtn.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return
        const rect = wrapper.getBoundingClientRect()
        startX = e.clientX
        startY = e.clientY
        originLeft = rect.left
        originTop = rect.top
        dragging = true
        moved = false
        wakePill()
        try {
            goBtn.setPointerCapture(e.pointerId)
        } catch {
            // best-effort
        }
    })

    goBtn.addEventListener("pointermove", (e) => {
        if (!dragging) return
        const dx = e.clientX - startX
        const dy = e.clientY - startY
        if (!moved && Math.abs(dx) < DRAG_PX && Math.abs(dy) < DRAG_PX) return
        moved = true
        const pill = popupShadow?.querySelector<HTMLDivElement>(".pill")
        pill?.classList.add("dragging")
        const w = pill?.offsetWidth || wrapper.offsetWidth || 180
        const h = pill?.offsetHeight || wrapper.offsetHeight || 30
        const pos = clampToViewport(originLeft + dx, originTop + dy, w, h)
        droppedPosition = pos
        applyHostStyles(wrapper, pos.left, pos.top, true)
        if (listVisible) placeMenu()
    })

    const finish = (e: PointerEvent) => {
        if (!dragging) return
        dragging = false
        popupShadow?.querySelector<HTMLDivElement>(".pill")?.classList.remove("dragging")
        try {
            if (goBtn.hasPointerCapture(e.pointerId)) {
                goBtn.releasePointerCapture(e.pointerId)
            }
        } catch {
            // ignored
        }
        if (moved) {
            const rect = wrapper.getBoundingClientRect()
            droppedPosition = {left: rect.left, top: rect.top}
            syncHomeButton()
            goBtn.dataset.justDragged = "true"
            window.setTimeout(() => delete goBtn.dataset.justDragged, 0)
        }
    }
    goBtn.addEventListener("pointerup", finish)
    goBtn.addEventListener("pointercancel", finish)
}

function getBestChipText(items: DownloadableMedia[]): string {
    if (items.length === 0) return ""
    if (items.length === 1) {
        const first = items[0]
        if (first.pageFallback) return "PAGE"
        if (first.protected) return "DRM"
        if (first.manifestKind === "hls") return "HLS"
        if (first.manifestKind === "dash") return "DASH"
        if (first.isAudioOnly) return "AUDIO"
        if (first.isVideoOnly) return "VIDEO"
        if (first.resolution) return first.resolution
        if (first.extension) return first.extension.toUpperCase()
    }
    return String(items.length)
}

function getBadgeText(item: DownloadableMedia, index: number): string {
    if (item.isAudioOnly) return "AUDIO"
    if (item.pageFallback && !item.selectedQualityId) return "PAGE"
    if (item.protected && !item.selectedQualityId) return "DRM"
    if (item.resolution) return item.resolution
    if (item.manifestKind === "hls" && !item.selectedQualityId) return "HLS"
    if (item.manifestKind === "dash" && !item.selectedQualityId) return "DASH"
    if (item.isVideoOnly) return "VIDEO"
    if (item.extension) return item.extension.toUpperCase()
    return `#${index + 1}`
}

function createPopup(): HTMLDivElement {
    if (popupEl) return popupEl
    ensureGlobalListeners()

    const downloadMediaTitle = browser.i18n.getMessage("download_media_title") || "Download"
    const iconUrl = typeof browser !== "undefined" && browser?.runtime?.getURL
        ? browser.runtime.getURL("icons/icon-48.png")
        : ""

    const wrapper = document.createElement("div")
    wrapper.className = "grabbo-media-host"
    const shadow = wrapper.attachShadow({mode: "closed"})
    popupShadow = shadow

    const styleEl = document.createElement("style")
    styleEl.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .pill, .menu {
        --abdm-bg: #202125;
        --abdm-hover: #2c2e33;
        --abdm-border: #3a3d43;
        --abdm-text: #e9eaec;
        --abdm-muted: #9aa0a6;
        --abdm-accent: #6aa5ff;
        --abdm-green: #56c9a0;
        --abdm-amber: #e8b45c;
        --abdm-shadow: 0 4px 14px rgba(0,0,0,.45);
        --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .pill.light, .menu.light {
        --abdm-bg: #ffffff;
        --abdm-hover: #f1f4f8;
        --abdm-border: #dde2e8;
        --abdm-text: #202328;
        --abdm-muted: #70767e;
        --abdm-accent: #1a6fd4;
        --abdm-green: #148a5f;
        --abdm-amber: #a9700a;
        --abdm-shadow: 0 4px 14px rgba(20,30,50,.16);
      }
      .pill {
        display: inline-flex;
        align-items: stretch;
        gap: 3px;
        height: 28px;
        padding: 2px;
        background: var(--abdm-bg);
        border: 1px solid var(--abdm-border);
        border-radius: 5px;
        box-shadow: var(--abdm-shadow);
        color: var(--abdm-text);
        font: 500 11.5px/1 var(--font);
        white-space: nowrap;
        opacity: 0;
        transform: translateY(-4px);
        transition: opacity 150ms ease-out, transform 150ms ease-out;
        user-select: none;
        -webkit-user-select: none;
        touch-action: none;
      }
      .pill.shown {
        opacity: 1;
        transform: none;
      }
      .pill.shown.faint {
        opacity: 0.35;
        transition-duration: 400ms;
      }
      .pill.shown.faint:hover,
      .pill.shown.faint:focus-within {
        opacity: 1;
        transition-duration: 100ms;
      }
      .pill.dragging {
        cursor: grabbing;
        transition: none;
        transform: translateY(-1px);
        box-shadow: 0 6px 20px rgba(0, 0, 0, .55);
      }
      button {
        all: unset;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        color: inherit;
        cursor: pointer;
        font: inherit;
      }
      .go {
        gap: 5px;
        padding: 0 8px 0 5px;
        border-radius: 3px;
        background: transparent;
        color: var(--abdm-text);
        cursor: grab;
      }
      .go:hover {
        background: var(--abdm-hover);
      }
      .pill.dragging .go {
        cursor: grabbing;
      }
      .go .label {
        font-weight: 500;
      }
      .pill.compact .go {
        padding: 0 5px;
      }
      .pill.compact .go .label {
        display: none;
      }
      .pill[data-state="sent"] .go {
        color: var(--abdm-green);
      }
      .grip {
        display: grid;
        visibility: hidden;
        grid-template-columns: repeat(2, 2px);
        gap: 2px;
        align-content: center;
        color: var(--abdm-muted);
      }
      .grip i {
        display: block;
        width: 2px;
        height: 2px;
        border-radius: 1px;
        background: currentColor;
      }
      .pill:hover .grip,
      .pill.dragging .grip {
        visibility: visible;
      }
      .icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        flex: none;
      }
      .icon img {
        width: 14px;
        height: 14px;
        object-fit: contain;
        border-radius: 2px;
      }
      .icon .i-sent {
        display: none;
        width: 14px;
        height: 14px;
      }
      .pill[data-state="sent"] .icon img {
        display: none;
      }
      .pill[data-state="sent"] .icon .i-sent {
        display: block;
      }
      .chip {
        font: 600 10.5px/14px var(--font);
        color: var(--abdm-accent);
        background: var(--abdm-hover);
        border: 1px solid var(--abdm-border);
        border-radius: 3px;
        padding: 0 4px;
      }
      .chip:empty {
        display: none;
      }
      .pill[data-state="sent"] .chip {
        display: none;
      }
      .more, .x {
        width: 22px;
        justify-content: center;
        flex: none;
        color: var(--abdm-muted);
        border: 1px solid var(--abdm-border);
        border-radius: 3px;
        background: var(--abdm-bg);
      }
      .more:hover, .more[aria-expanded="true"] {
        background: var(--abdm-hover);
        color: var(--abdm-text);
      }
      .x:hover {
        background: var(--abdm-hover);
        color: #e5484d;
      }
      .more svg, .x svg {
        width: 10px;
        height: 10px;
        transition: transform 140ms ease;
      }
      .more[aria-expanded="true"] svg {
        transform: rotate(180deg);
      }
      .menu {
        position: absolute;
        width: 300px;
        max-width: calc(100vw - 16px);
        padding: 4px;
        border-radius: 5px;
        background: var(--abdm-bg);
        color: var(--abdm-text);
        border: 1px solid var(--abdm-border);
        box-shadow: var(--abdm-shadow);
        font: 400 11.5px/1.25 var(--font);
        display: none;
        white-space: nowrap;
      }
      .menu.open {
        display: block;
      }
      .mh {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 6px 8px 7px;
      }
      .mh img {
        width: 16px;
        height: 16px;
        flex: none;
        border-radius: 3px;
      }
      .mh .mh-info {
        min-width: 0;
        flex: 1;
      }
      .mh .t {
        display: block;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mh .s {
        display: block;
        color: var(--abdm-muted);
        font-size: 10.5px;
        margin-top: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .hr {
        height: 1px;
        background: var(--abdm-border);
        margin: 4px 2px;
      }
      .rows {
        max-height: min(300px, 45vh);
        overflow: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: rgba(130, 140, 160, .45) transparent;
      }
      .rows::-webkit-scrollbar {
        width: 7px;
        background: transparent;
      }
      .rows::-webkit-scrollbar-thumb {
        border: 2px solid transparent;
        border-radius: 4px;
        background: rgba(130, 140, 160, .45);
        background-clip: padding-box;
      }
      .row-item {
        display: flex;
        flex-direction: column;
        padding: 5px 8px;
        border-radius: 4px;
        cursor: pointer;
        gap: 2px;
      }
      .row-item:hover {
        background: var(--abdm-hover);
      }
      .row-item.child {
        padding-left: 20px;
      }
      .row-main {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .row-badge {
        font: 600 9.5px/14px var(--font);
        padding: 1px 5px;
        border-radius: 3px;
        background: var(--abdm-hover);
        color: var(--abdm-accent);
        border: 1px solid var(--abdm-border);
        flex: none;
      }
      .row-title {
        font-weight: 500;
        color: var(--abdm-text);
        overflow: hidden;
        text-overflow: ellipsis;
        flex: 1;
        min-width: 0;
      }
      .row-sub {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 10px;
        color: var(--abdm-muted);
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .row-ver {
        font-size: 9.5px;
        font-weight: 600;
      }
      .row-ver.verified {
        color: var(--abdm-green);
      }
      .row-ver.unverified {
        color: var(--abdm-amber);
      }
      .variant-toggle {
        font-size: 10px;
        font-weight: 600;
        color: var(--abdm-accent);
        padding: 2px 0 0 2px;
        cursor: pointer;
      }
      .variant-toggle:hover {
        text-decoration: underline;
      }
      .variant-list {
        margin-top: 2px;
        border-left: 2px solid var(--abdm-border);
        margin-left: 6px;
      }
      .menu-act {
        display: flex;
        width: 100%;
        height: 26px;
        gap: 8px;
        padding: 0 8px;
        border-radius: 4px;
        align-items: center;
        font-size: 11px;
        color: var(--abdm-text);
        cursor: pointer;
      }
      .menu-act:hover {
        background: var(--abdm-hover);
      }
      .menu-act[hidden] {
        display: none;
      }
      .menu-act svg {
        width: 13px;
        height: 13px;
        color: var(--abdm-muted);
        flex: none;
      }
      @media (prefers-reduced-motion: reduce) {
        .pill, .more svg { transition: none; transform: none; }
      }
    `
    shadow.appendChild(styleEl)

    const shell = document.createElement("div")
    shell.innerHTML = `
      <div class="pill" data-state="ready">
        <button class="go" type="button" title="Click to download · Drag anywhere on screen">
          <span class="grip" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
          <span class="icon">
            <img src="${iconUrl}" alt="" draggable="false"/>
            <svg class="i-sent" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="8" fill="var(--abdm-green)"/>
              <path d="M4.6 8.2 7 10.5l4.4-4.6" stroke="#fff" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
          <span class="label">${downloadMediaTitle}</span>
          <span class="chip">0</span>
        </button>
        <button class="more" type="button" aria-haspopup="menu" aria-expanded="false" title="Show all media">
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/></svg>
        </button>
        <button class="x" type="button" title="Hide">
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
      </div>
      <div class="menu" role="menu">
        <div class="mh">
          <img src="${iconUrl}" alt="" draggable="false"/>
          <div class="mh-info">
            <span class="t"></span>
            <span class="s"></span>
          </div>
        </div>
        <div class="hr"></div>
        <div class="rows"></div>
        <div class="hr"></div>
        <button class="menu-act" type="button" data-act="home" hidden>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M9 5.5h1.5v1.5"/></svg>
          <span>Put back in corner</span>
        </button>
        <button class="menu-act" type="button" data-act="hide">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M4.2 11.8l7.6-7.6"/></svg>
          <span>Hide on this page</span>
        </button>
      </div>
    `
    while (shell.firstElementChild) {
        shadow.appendChild(shell.firstElementChild)
    }

    const pill = shadow.querySelector<HTMLDivElement>(".pill")!
    const goBtn = shadow.querySelector<HTMLButtonElement>(".go")!
    const moreBtn = shadow.querySelector<HTMLButtonElement>(".more")!
    const closeBtn = shadow.querySelector<HTMLButtonElement>(".x")!
    const homeAct = shadow.querySelector<HTMLButtonElement>('[data-act="home"]')!
    const hideAct = shadow.querySelector<HTMLButtonElement>('[data-act="hide"]')!

    const light = !isPageDark()
    pill.classList.toggle("light", light)
    shadow.querySelector<HTMLDivElement>(".menu")?.classList.toggle("light", light)

    goBtn.addEventListener("click", () => {
        if (goBtn.dataset.justDragged === "true") return
        wakePill()
        if (currentItems.length === 1 && !currentItems[0].variants?.length) {
            onItemClick?.(currentItems[0])
            flashSentState()
        } else {
            setMenuVisible(!listVisible)
        }
    })

    moreBtn.addEventListener("click", (e) => {
        e.stopPropagation()
        setMenuVisible(!listVisible)
    })

    const dismissPopup = () => {
        dismissed = true
        listVisible = false
        wrapper.remove()
        popupEl = null
        popupShadow = null
        bindMediaObserver(null)
    }

    closeBtn.addEventListener("click", (e) => {
        e.stopPropagation()
        dismissPopup()
    })

    hideAct.addEventListener("click", () => dismissPopup())

    homeAct.addEventListener("click", () => {
        droppedPosition = null
        syncHomeButton()
        scheduleReposition()
    })

    pill.addEventListener("pointerenter", wakePill)
    makeDraggable(wrapper, goBtn)

    document.documentElement.appendChild(wrapper)
    popupEl = wrapper
    requestAnimationFrame(() => {
        pill.classList.add("shown")
        wakePill()
    })
    return wrapper
}

function createItemElement(item: DownloadableMedia, index: number, child = false): HTMLDivElement {
    const el = document.createElement("div")
    el.className = "row-item" + (child ? " child" : "")

    const main = document.createElement("div")
    main.className = "row-main"

    const badge = document.createElement("span")
    badge.className = "row-badge"
    badge.textContent = getBadgeText(item, index)
    main.appendChild(badge)

    const title = document.createElement("span")
    title.className = "row-title"
    title.textContent = (child && item.qualityLabel)
        ? item.qualityLabel
        : (item.displayName ?? "Unnamed media")
    main.appendChild(title)
    el.appendChild(main)

    const details = [
        item.duration,
        item.size,
        item.bandwidth,
    ].filter(Boolean).join(" · ")

    if (details || item.protected || item.requiresYtDlp || item.verification || item.isAudioOnly || item.isVideoOnly) {
        const sub = document.createElement("div")
        sub.className = "row-sub"
        if (details) {
            const detSpan = document.createElement("span")
            detSpan.textContent = details
            sub.appendChild(detSpan)
        }
        if (item.protected) {
            const ver = document.createElement("span")
            ver.className = "row-ver unverified"
            ver.textContent = "protected · via yt-dlp"
            sub.appendChild(ver)
        } else if (item.requiresYtDlp) {
            const ver = document.createElement("span")
            ver.className = "row-ver unverified"
            ver.textContent = item.pageFallback ? "via yt-dlp (full page)" : "via yt-dlp"
            sub.appendChild(ver)
        } else if (item.isAudioOnly) {
            const hint = document.createElement("span")
            hint.className = "row-ver unverified"
            hint.textContent = "audio only"
            sub.appendChild(hint)
        } else if (item.isVideoOnly) {
            const hint = document.createElement("span")
            hint.className = "row-ver unverified"
            hint.textContent = "video only (no sound)"
            sub.appendChild(hint)
        } else if (item.verification) {
            const ver = document.createElement("span")
            ver.className = `row-ver ${item.verification}`
            ver.textContent = item.verification === "verified" ? "Verified" : "Unverified"
            sub.appendChild(ver)
        }
        el.appendChild(sub)
    }

    el.addEventListener("click", (e) => {
        e.stopPropagation()
        onItemClick?.(item)
        flashSentState()
    })

    if (!child && item.variants?.length) {
        const count = item.variants.length
        const autoExpand = currentItems.length === 1
        const toggle = document.createElement("div")
        toggle.className = "variant-toggle"
        toggle.textContent = `${autoExpand ? "▾" : "▸"} ${count} qualities & audio`
        const subList = document.createElement("div")
        subList.className = "variant-list"
        subList.style.display = autoExpand ? "block" : "none"
        item.variants.forEach((variant, vIdx) => {
            subList.appendChild(createItemElement(variant, vIdx, true))
        })
        toggle.addEventListener("click", (e) => {
            e.stopPropagation()
            const opened = subList.style.display === "block"
            subList.style.display = opened ? "none" : "block"
            toggle.textContent = `${opened ? "▸" : "▾"} ${count} qualities & audio`
            placeMenu()
        })
        el.appendChild(toggle)
        el.appendChild(subList)
    }

    return el
}

export function setItemClickListener(callback: (item: DownloadableMedia) => void) {
    onItemClick = callback
}

export function resetForNavigation() {
    dismissed = false
    listVisible = false
    currentItems = []
    popupEl?.remove()
    popupEl = null
    popupShadow = null
    bindMediaObserver(null)
    // Keep droppedPosition: user's chosen spot persists across SPA navigation.
}

export function updatePopup(items: DownloadableMedia[]) {
    if (dismissed) return

    currentItems = items ?? []
    if (currentItems.length === 0) {
        popupEl?.remove()
        popupEl = null
        popupShadow = null
        bindMediaObserver(null)
        return
    }

    // Inside an iframe, only show if this frame actually has a visible video/audio player.
    if (isSubframe() && !getBiggestMediaPlayer()) {
        popupEl?.remove()
        popupEl = null
        popupShadow = null
        bindMediaObserver(null)
        return
    }

    isUpdatingPopup = true
    try {
        createPopup()
        const shadow = popupShadow
        if (!shadow) return

        const light = !isPageDark()
        shadow.querySelector<HTMLDivElement>(".pill")?.classList.toggle("light", light)
        shadow.querySelector<HTMLDivElement>(".menu")?.classList.toggle("light", light)

        const chipEl = shadow.querySelector<HTMLSpanElement>(".chip")
        if (chipEl) chipEl.textContent = getBestChipText(currentItems)

        const mhTitle = shadow.querySelector<HTMLSpanElement>(".mh .t")
        const mhSub = shadow.querySelector<HTMLSpanElement>(".mh .s")
        if (mhTitle) mhTitle.textContent = currentItems[0]?.displayName || document.title?.trim() || "Detected Media"
        if (mhSub) mhSub.textContent = `${currentItems.length} item${currentItems.length === 1 ? "" : "s"} · ${location.hostname || "page"}`

        const rows = shadow.querySelector<HTMLDivElement>(".rows")!
        rows.innerHTML = ""
        currentItems.forEach((item, idx) => {
            rows.appendChild(createItemElement(item, idx))
        })

        syncHomeButton()
        setMenuVisible(listVisible)
        reposition()
        lastNotifiedMedia = trackedMedia
        wakePill()
    } finally {
        isUpdatingPopup = false
    }
}

export function toggleList(visible?: boolean) {
    if (!popupEl || !popupShadow) return
    const next = visible === undefined ? !listVisible : visible
    setMenuVisible(next)
}
