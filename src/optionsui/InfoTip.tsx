import React, {useEffect, useId, useRef, useState} from "react";
import classNames from "classnames";

export type InfoTipProps = {
    title: string;
    description: string;
    example?: string;
    defaultLabel?: string;
};

/**
 * Compact "(i)" info button matching grabbo-site macOS Mojave styling (5px radius, hover + pin).
 */
export function InfoTip({title, description, example, defaultLabel}: InfoTipProps) {
    const [open, setOpen] = useState(false);
    const [pinned, setPinned] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const closeTimer = useRef<number | null>(null);
    const panelId = useId();

    const clearCloseTimer = () => {
        if (closeTimer.current !== null) {
            window.clearTimeout(closeTimer.current);
            closeTimer.current = null;
        }
    };

    useEffect(() => {
        if (!open && !pinned) return;

        const handlePointerDown = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
                setPinned(false);
                setOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setPinned(false);
                setOpen(false);
            }
        };

        document.addEventListener("mousedown", handlePointerDown);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("mousedown", handlePointerDown);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [open, pinned]);

    useEffect(() => () => clearCloseTimer(), []);

    const isVisible = open || pinned;

    return (
        <div
            ref={rootRef}
            className="relative inline-flex items-center"
            onMouseEnter={() => {
                clearCloseTimer();
                setOpen(true);
            }}
            onMouseLeave={() => {
                clearCloseTimer();
                closeTimer.current = window.setTimeout(() => {
                    setOpen(false);
                }, 140);
            }}
        >
            <button
                type="button"
                aria-label={`Info about ${title}`}
                aria-expanded={isVisible}
                aria-controls={panelId}
                onClick={(e) => {
                    e.stopPropagation();
                    const next = !pinned;
                    setPinned(next);
                    setOpen(next);
                }}
                onFocus={() => setOpen(true)}
                onBlur={() => {
                    if (!pinned) setOpen(false);
                }}
                className={classNames(
                    "inline-flex items-center justify-center w-[18px] h-[18px] rounded-full border text-[10px] font-semibold leading-none transition-colors",
                    isVisible
                        ? "bg-grabbo-blue-600/15 border-grabbo-blue-600 text-grabbo-blue-600 dark:text-grabbo-blue-400"
                        : "bg-white border-grabbo-gray-300 text-grabbo-gray-500 hover:border-grabbo-blue-600/70 hover:text-grabbo-gray-900 dark:bg-grabbo-mac-surface dark:border-grabbo-mac-borderLight dark:text-grabbo-mac-gray dark:hover:text-white dark:hover:border-grabbo-blue-400"
                )}
            >
                i
            </button>

            {isVisible && (
                <div
                    id={panelId}
                    role="tooltip"
                    onMouseEnter={() => clearCloseTimer()}
                    className="absolute left-0 top-full mt-2 w-72 sm:w-80 p-3 rounded-[5px] bg-white border border-grabbo-gray-200 dark:bg-grabbo-mac-surface dark:border-grabbo-mac-borderLight z-50 text-left hero-showcase-shadow"
                >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="text-[12px] font-semibold text-content">{title}</span>
                        {defaultLabel && (
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-grabbo-gray-100 text-grabbo-gray-600 dark:bg-grabbo-mac-overlay dark:text-grabbo-mac-gray shrink-0">
                                {defaultLabel}
                            </span>
                        )}
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-content-muted m-0">
                        {description}
                    </p>
                    {example && (
                        <div className="mt-2 pt-2 border-t border-grabbo-gray-200 dark:border-grabbo-mac-border text-[11px] text-content-muted">
                            <span className="text-grabbo-blue-600 dark:text-grabbo-blue-400 font-medium">Example: </span>
                            <span>{example}</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
