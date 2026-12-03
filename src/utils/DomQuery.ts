/**
 * Traverse light DOM and any open Shadow DOM roots matching `selector`.
 * Skips `skipElement` (e.g. our own injected popup host) so extension UI is never matched.
 */
export function querySelectorAllDeep<T extends Element = Element>(
    selector: string,
    root: ParentNode = document,
    skipElement: Element | null = null,
): T[] {
    const results: T[] = []
    const visited = new Set<ParentNode>()

    const walk = (node: ParentNode) => {
        if (visited.has(node)) return
        visited.add(node)

        try {
            for (const match of Array.from(node.querySelectorAll<T>(selector))) {
                if (skipElement && (match === skipElement || skipElement.contains(match))) continue
                results.push(match)
            }
        } catch {
            // ignore selector errors on exotic nodes
        }

        const elements = node.querySelectorAll("*")
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i]
            if (skipElement && el === skipElement) continue
            if (el.shadowRoot) {
                walk(el.shadowRoot)
            }
        }
    }

    walk(root)
    return results
}

/** Composed-tree containment check that crosses Shadow DOM boundaries (`ShadowRoot.host`). */
export function isComposedDescendant(ancestor: Node | null, node: Node | null): boolean {
    let cur: Node | null = node
    while (cur) {
        if (cur === ancestor) return true
        if (cur.parentNode) {
            cur = cur.parentNode
        } else if (typeof ShadowRoot !== "undefined" && cur instanceof ShadowRoot) {
            cur = cur.host
        } else {
            cur = null
        }
    }
    return false
}

/** `Element.closest()` equivalent that crosses Shadow DOM host boundaries. */
export function findAncestorComposed<T extends Element = Element>(
    start: Element | null,
    selector: string,
): T | null {
    let cur: Node | null = start
    while (cur) {
        if (cur instanceof Element) {
            try {
                if (cur.matches(selector)) return cur as T
            } catch {
                // ignore invalid selector
            }
        }
        if (cur.parentElement) {
            cur = cur.parentElement
        } else {
            const root = cur.getRootNode?.()
            if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
                cur = root.host
            } else {
                cur = null
            }
        }
    }
    return null
}
