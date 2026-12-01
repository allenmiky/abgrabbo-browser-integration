import {DownloadableMedia} from "~/media/MediaOnTab"
import browser from "webextension-polyfill"

let popupEl: HTMLDivElement | null = null
let dismissed = false
let listVisible = false // start collapsed
let onItemClick: ((item: DownloadableMedia) => void) | undefined
/** Remember where the user dropped the popup so re-renders don't reset it. */
let droppedPosition: { left: number, top: number } | null = null

function clampToViewport(left: number, top: number, el: HTMLElement) {
    const maxLeft = Math.max(2, window.innerWidth - el.offsetWidth - 2)
    const maxTop = Math.max(2, window.innerHeight - el.offsetHeight - 2)
    return {
        left: Math.min(Math.max(2, left), maxLeft),
        top: Math.min(Math.max(2, top), maxTop),
    }
}

function applyPosition(el: HTMLDivElement, left: number, top: number) {
    const pos = clampToViewport(left, top, el)
    el.style.position = "fixed"
    el.style.left = `${pos.left}px`
    el.style.top = `${pos.top}px`
}

function makeDraggable(wrapper: HTMLDivElement, header: HTMLDivElement) {
    let startX = 0
    let startY = 0
    let originLeft = 0
    let originTop = 0
    let dragging = false
    let moved = false

    header.addEventListener("pointerdown", (e) => {
        if ((e.target as HTMLElement).closest(".abdm-media-close-btn")) return
        if (e.pointerType === "mouse" && e.button !== 0) return
        const rect = wrapper.getBoundingClientRect()
        startX = e.clientX
        startY = e.clientY
        originLeft = rect.left
        originTop = rect.top
        dragging = true
        moved = false
        try {
            header.setPointerCapture(e.pointerId)
        } catch (ignored) {
            // capture is best-effort; window listeners would also work
        }
    })

    header.addEventListener("pointermove", (e) => {
        if (!dragging) return
        const dx = e.clientX - startX
        const dy = e.clientY - startY
        if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
        moved = true
        applyPosition(wrapper, originLeft + dx, originTop + dy)
    })

    const finish = (e: PointerEvent) => {
        if (!dragging) return
        dragging = false
        try {
            if (header.hasPointerCapture(e.pointerId)) {
                header.releasePointerCapture(e.pointerId)
            }
        } catch (ignored) {
            // ignored
        }
        if (moved) {
            const rect = wrapper.getBoundingClientRect()
            droppedPosition = {left: rect.left, top: rect.top}
            // Swallow the click that follows a drag so the list doesn't toggle.
            header.dataset.justDragged = "true"
            window.setTimeout(() => delete header.dataset.justDragged, 0)
        }
    }
    header.addEventListener("pointerup", finish)
    header.addEventListener("pointercancel", finish)
}

/**
 * Create the main popup element
 */
function createPopup() {
    if (popupEl) return popupEl
    const downloadMediaTitle = browser.i18n.getMessage("download_media_title")
    const iconUrl = typeof browser !== "undefined" && browser?.runtime?.getURL
        ? browser.runtime.getURL("icons/icon-48.png")
        : ""
    const wrapper = document.createElement("div")
    wrapper.className = "abdm-extension"

    // Create style element using textContent to avoid CSP violation
    const styleEl = document.createElement("style")
    styleEl.textContent = `
      .abdm-extension {
        --abdm-bg: #202125;
        --abdm-hover: #2c2e33;
        --abdm-border: #3a3d43;
        --abdm-text: #e9eaec;
        --abdm-muted: #9aa0a6;
        --abdm-accent: #6aa5ff;
        --abdm-green: #56c9a0;
        --abdm-amber: #e8b45c;
        --abdm-shadow: 0 4px 14px rgba(0,0,0,.45);
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
        direction: ltr;
        color: var(--abdm-text);
        z-index: 999999;
      }
      @media (prefers-color-scheme: light) {
        .abdm-extension {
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
      }
      .abdm-extension * {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
      }
      .abdm-media-header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        border-radius: 5px;
        background: var(--abdm-bg);
        border: 1px solid var(--abdm-border);
        box-shadow: var(--abdm-shadow);
        color: var(--abdm-text);
        font-size: 11px;
        font-weight: 500;
        cursor: grab;
        touch-action: none;
        user-select: none;
      }
      .abdm-media-header:active { cursor: grabbing; }
      .abdm-drag-grip {
        font-size: 10px;
        color: var(--abdm-muted);
        letter-spacing: -2px;
        line-height: 1;
      }
      .abdm-media-header .appIcon {
        width: 13px;
        height: 13px;
        flex-shrink: 0;
      }
      .abdm-media-header .appIcon img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
      .abdm-media-header .title-wrapper {
        display: flex;
        align-items: center;
        gap: 4px;
        white-space: nowrap;
      }
      .abdm-media-header .count-text {
        color: var(--abdm-accent);
        font-weight: 600;
      }
      .abdm-media-header .abdm-media-close-btn {
        margin-left: auto;
        cursor: pointer;
        width: 12px;
        height: 12px;
        flex-shrink: 0;
        color: var(--abdm-muted);
      }
      .abdm-media-header .abdm-media-close-btn:hover {
        color: #e5484d;
      }
      .abdm-media-list {
        background: var(--abdm-bg);
        border: 1px solid var(--abdm-border);
        border-radius: 5px;
        box-shadow: var(--abdm-shadow);
        overflow: auto;
        font-size: 10px;
        margin-top: 2px;
        display: none;
        max-height: 40vh;
        min-width: 170px;
      }
      .abdm-media-item {
        padding: 5px 8px;
        border-bottom: 1px solid var(--abdm-border);
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 1px;
      }
      .abdm-media-item:last-child {
        border-bottom: none;
      }
      .abdm-media-item:hover {
        background: var(--abdm-hover);
      }
      .abdm-item-title {
        font-weight: 500;
        color: var(--abdm-text);
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .abdm-item-details {
        font-size: 9px;
        color: var(--abdm-muted);
      }
      .abdm-verification {
        font-size: 8px;
        margin-top: 1px;
      }
      .abdm-verification.verified {
        color: var(--abdm-green);
      }
      .abdm-verification.unverified {
        color: var(--abdm-amber);
      }
      .abdm-variant-toggle {
        font-size: 9px;
        color: var(--abdm-accent);
        margin-top: 1px;
        cursor: pointer;
      }
      .abdm-child-item {
        padding-left: 18px;
        background: var(--abdm-hover);
      }
    `
    wrapper.appendChild(styleEl)

    const contentHTML = `
    <div class="abdm-media-header" title="Drag to move · Click to expand">
      <span class="abdm-drag-grip">⠿</span>
      <div class="appIcon">
        <img src="${iconUrl}" alt="App Icon"/>
      </div>
      <div class="title-wrapper">
        <span>${downloadMediaTitle}</span>
        (<span class="count-text">0</span>)
      </div>
      <div class="abdm-media-close-btn" title="Close">
        <svg width="100%" height="100%" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path fill-rule="evenodd" clip-rule="evenodd" d="M5.29289 5.29289C5.68342 4.90237 6.31658 4.90237 6.70711 5.29289L12 10.5858L17.2929 5.29289C17.6834 4.90237 18.3166 4.90237 18.7071 5.29289C19.0976 5.68342 19.0976 6.31658 18.7071 6.70711L13.4142 12L18.7071 17.2929C19.0976 17.6834 19.0976 18.3166 18.7071 18.7071C18.3166 19.0976 17.6834 19.0976 17.2929 18.7071L12 13.4142L6.70711 18.7071C6.31658 19.0976 5.68342 19.0976 5.29289 18.7071C4.90237 18.3166 4.90237 17.6834 5.29289 17.2929L10.5858 12L5.29289 6.70711C4.90237 6.31658 4.90237 5.68342 5.29289 5.29289Z" fill="currentColor"/>
        </svg>
      </div>
    </div>
    <div class="abdm-media-list"></div>
    `

    const contentContainer = document.createElement("div")
    contentContainer.innerHTML = contentHTML
    while (contentContainer.firstChild) {
        wrapper.appendChild(contentContainer.firstChild)
    }

    const header = wrapper.querySelector<HTMLDivElement>(".abdm-media-header")!
    const listContainer = wrapper.querySelector<HTMLDivElement>(".abdm-media-list")!

    header.addEventListener("click", (e) => {
        if (header.dataset.justDragged === "true") return
        if ((e.target as HTMLElement).closest(".abdm-media-close-btn")) return
        listVisible = !listVisible
        listContainer.style.display = listVisible ? "block" : "none"
        // The list can grow past the viewport after expanding.
        const rect = wrapper.getBoundingClientRect()
        applyPosition(wrapper, rect.left, rect.top)
    })

    wrapper.querySelector<HTMLSpanElement>(".abdm-media-close-btn")!.onclick = () => {
        dismissed = true
        wrapper.remove()
        popupEl = null
    }

    makeDraggable(wrapper, header)

    // document_start means body may not exist yet.
    const parent = document.body ?? document.documentElement
    parent.appendChild(wrapper)
    popupEl = wrapper
    return wrapper
}

function getBiggestMediaPlayer() {
    return Array.from(document.querySelectorAll<HTMLMediaElement>("video, audio"))
        .filter(el => el instanceof HTMLVideoElement || el instanceof HTMLAudioElement)
        .sort((a, b) => {
            const areaA = a.clientWidth * a.clientHeight
            const areaB = b.clientWidth * b.clientHeight
            return areaB - areaA
        })[0] || null
}

/**
 * Set the click listener for media items
 */
export function setItemClickListener(callback: (item: DownloadableMedia) => void) {
    onItemClick = callback
}

/** Forget a user dismissal when the page navigates (including SPA navigation). */
export function resetForNavigation() {
    dismissed = false
    listVisible = false
    popupEl?.remove()
    popupEl = null
    // Keep droppedPosition: the user's chosen spot is preserved across pages.
}

function createItemElement(item: DownloadableMedia, child = false): HTMLDivElement {
    const el = document.createElement("div")
    el.className = "abdm-media-item" + (child ? " abdm-child-item" : "")

    const title = document.createElement("div")
    title.className = "abdm-item-title"
    title.textContent = item.displayName ?? "Unnamed media"
    el.appendChild(title)

    const details = [
        item.duration,
        item.size,
        item.resolution,
        item.bandwidth,
        item.extension,
    ].filter(Boolean).join(" · ")
    const detailsEl = document.createElement("div")
    detailsEl.className = "abdm-item-details"
    detailsEl.textContent = details
    el.appendChild(detailsEl)

    if (item.protected || item.requiresYtDlp) {
        const badge = document.createElement("div")
        badge.className = "abdm-verification unverified"
        badge.textContent = "Protected · via yt-dlp"
        el.appendChild(badge)
    } else if (item.verification) {
        const badge = document.createElement("div")
        badge.className = `abdm-verification ${item.verification}`
        badge.textContent = item.verification === "verified" ? "Range verified" : "Unverified"
        el.appendChild(badge)
    }

    el.onclick = (e) => {
        e.stopPropagation()
        onItemClick?.(item)
    }

    if (!child && item.variants?.length) {
        const count = item.variantCount ?? item.variants.length + 1
        const toggle = document.createElement("div")
        toggle.className = "abdm-variant-toggle"
        toggle.textContent = `▸ ${count} qualities`
        const subList = document.createElement("div")
        subList.className = "abdm-variant-list"
        subList.style.display = "none"
        for (const variant of item.variants) {
            subList.appendChild(createItemElement(variant, true))
        }
        toggle.onclick = (e) => {
            e.stopPropagation()
            const opened = subList.style.display === "block"
            subList.style.display = opened ? "none" : "block"
            toggle.textContent = `${opened ? "▸" : "▾"} ${count} qualities`
        }
        el.appendChild(toggle)
        el.appendChild(subList)
    }

    return el
}

/**
 * Update the popup with a list of media items
 */
export function updatePopup(items: DownloadableMedia[]) {
    if (dismissed) return

    if (!items || items.length === 0) {
        popupEl?.remove()
        popupEl = null
        return
    }

    const popup = createPopup()

    const countEl = popup.querySelector<HTMLSpanElement>(".count-text")!
    countEl.textContent = String(items.length)

    const listContainer = popup.querySelector<HTMLDivElement>(".abdm-media-list")!
    listContainer.innerHTML = ""

    for (const item of items) {
        listContainer.appendChild(createItemElement(item))
    }
    listContainer.style.display = listVisible ? "block" : "none"

    if (droppedPosition) {
        applyPosition(popup, droppedPosition.left, droppedPosition.top)
    } else {
        // Position near the biggest video/audio, viewport-relative (fixed).
        const media = getBiggestMediaPlayer()
        if (media) {
            const rect = media.getBoundingClientRect()
            applyPosition(popup, rect.left, rect.top - popup.offsetHeight - 4)
        } else {
            applyPosition(popup, 8, 8)
        }
    }
}

/**
 * Toggle the visibility of the list manually
 */
export function toggleList(
    visible?: boolean,
) {
    if (!popupEl) return
    const listContainer = popupEl.querySelector<HTMLDivElement>(".abdm-media-list");
    if (!listContainer) return
    switch (visible) {
        case undefined:
            listVisible = !listVisible
            break
        default:
            listVisible = visible
    }
    listContainer.style.display = listVisible ? "block" : "none"
    const rect = popupEl.getBoundingClientRect()
    applyPosition(popupEl, rect.left, rect.top)
}
