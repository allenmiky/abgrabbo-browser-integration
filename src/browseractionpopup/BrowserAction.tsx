import React, {ReactNode, useEffect, useState} from "react";
import "~/assets/css/styles.css";
import {BaseViewModel, useViewModel} from "~/base/BaseViewModel";
import {action, makeObservable, observable} from "mobx";
import {observer} from "mobx-react-lite";
import {run} from "~/utils/ScopeFunctions";
import * as Configs from "~/configs/Config";
import browser from "webextension-polyfill";
import {AppIcon, SettingsIcon} from "~/components/ReactIcons";
import {sendMessage} from "webext-bridge/popup";
import {DefinedCommands} from "~/message/Commands";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import {createRoot} from "react-dom/client";
import BrowserActionEntryType from "~/utils/EntryPointTypes/BrowserAction/BrowserActionEntryType";
import classNames from "classnames";

class BrowserActionViewModel extends BaseViewModel {
    private readonly keys: string[];

    constructor(initialStates: Configs.Config) {
        super();
        makeObservable(this);
        this.keys = Object.keys(initialStates);
        this.keys.forEach((k) => {
            // @ts-ignore
            this[k] = initialStates[k];
        });
    }

    protected setUp() {
        Configs.onChanged.addEventListener((config) => {
            this.autoCaptureLinks = config.autoCaptureLinks;
            this.popupEnabled = config.popupEnabled;
            this.showTechnicalDetails = config.showTechnicalDetails;
            this.silentAddDownload = config.silentAddDownload;
        });
        this.refreshConnection();
    }

    @observable popupEnabled!: boolean;
    @observable showTechnicalDetails!: boolean;
    @observable autoCaptureLinks!: boolean;
    @observable silentAddDownload!: boolean;
    @observable canReachable: boolean | null = null;

    @action
    setCanReachable(value: boolean | null) {
        this.canReachable = value;
    }

    refreshConnection() {
        this.setCanReachable(null);
        run(async () => {
            try {
                const isAppReachable = await sendMessage(
                    DefinedCommands.IS_APP_REACHABLE,
                    undefined,
                    "background",
                );
                this.setCanReachable(Boolean(isAppReachable));
            } catch {
                this.setCanReachable(false);
            }
        });
    }

    setAutoCaptureLinks(value: boolean) {
        Configs.setConfigItem("autoCaptureLinks", value);
    }

    setPopupEnabled(value: boolean) {
        Configs.setConfigItem("popupEnabled", value);
    }

    setShowTechnicalDetails(value: boolean) {
        Configs.setConfigItem("showTechnicalDetails", value);
    }

    setSilentAddDownload(value: boolean) {
        Configs.setConfigItem("silentAddDownload", value);
    }
}

function getInitialDarkMode(): boolean {
    try {
        const stored = window.localStorage.getItem("grabbo-options-theme");
        if (stored === "light") return false;
        if (stored === "dark") return true;
    } catch {
        // ignored
    }
    return true;
}

function StatusPill({canReachable}: {canReachable: boolean | null}) {
    if (canReachable === true) {
        return (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-grabbo-accent-teal/15 text-grabbo-accent-teal text-[11px] font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-grabbo-accent-teal"/>
                <span>{browser.i18n.getMessage("connection_connected") || "Connected"}</span>
            </span>
        );
    }
    if (canReachable === false) {
        return (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-grabbo-accent-rose/15 text-grabbo-accent-rose text-[11px] font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-grabbo-accent-rose"/>
                <span>{browser.i18n.getMessage("connection_not_connected") || "Not Connected"}</span>
            </span>
        );
    }
    return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-grabbo-accent-amber/15 text-grabbo-accent-amber text-[11px] font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-grabbo-accent-amber animate-pulse"/>
            <span>{browser.i18n.getMessage("connection_checking") || "Checking"}...</span>
        </span>
    );
}

const BrowserActionUi: React.FC<{vm: BrowserActionViewModel}> = observer((props) => {
    const vm = useViewModel(() => props.vm);
    const [isDark, setIsDark] = useState<boolean>(getInitialDarkMode);

    useEffect(() => {
        document.documentElement.classList.toggle("dark", isDark);
        try {
            window.localStorage.setItem("grabbo-options-theme", isDark ? "dark" : "light");
        } catch {
            // ignored
        }
    }, [isDark]);

    return (
        <div
            data-theme={isDark ? "dark" : "light"}
            className={classNames(
                isDark && "dark",
                "w-[356px] bg-surface text-content p-3 select-none transition-colors duration-150"
            )}
        >
            {/* Header Bar */}
            <div className="flex items-center justify-between gap-2 pb-3">
                <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-[5px] border border-grabbo-gray-200 bg-white dark:border-grabbo-mac-border dark:bg-grabbo-mac-raised flex items-center justify-center shrink-0">
                        <AppIcon className="w-5 h-5"/>
                    </div>
                    <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-content leading-tight truncate">
                            Grabbo
                        </div>
                        <div className="text-[11px] text-content-muted leading-tight mt-0.5 truncate">
                            Browser Integration
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <StatusPill canReachable={vm.canReachable}/>
                    <button
                        type="button"
                        onClick={() => setIsDark((v) => !v)}
                        aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
                        className="grabbo-btn grabbo-btn-outline !px-2 !py-1 text-[10.5px]"
                    >
                        {isDark ? "Light" : "Dark"}
                    </button>
                </div>
            </div>

            {/* Offline Notice */}
            {vm.canReachable === false && (
                <div className="mb-3 px-3 py-2 rounded-[5px] border border-grabbo-accent-rose/30 bg-grabbo-accent-rose/10 text-[11px] text-grabbo-accent-rose leading-snug">
                    Desktop app is offline. Open Grabbo to send downloads from your browser.
                </div>
            )}

            {/* Quick Controls Card */}
            <div className="rounded-card border border-grabbo-gray-200 bg-white dark:border-grabbo-mac-border dark:bg-grabbo-mac-raised divide-y divide-grabbo-gray-200/80 dark:divide-grabbo-mac-border">
                <QuickToggleRow
                    icon={
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3 4a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v2.586a1 1 0 0 1-.293.707l-6.414 6.414a1 1 0 0 0-.293.707V17l-4 4v-6.586a1 1 0 0 0-.293-.707L3.293 7.293A1 1 0 0 1 3 6.586V4Z"/>
                        </svg>
                    }
                    title={browser.i18n.getMessage("config_auto_capture_links") || "Auto Capture Links"}
                    hint="Intercept matching file clicks"
                    checked={vm.autoCaptureLinks}
                    onChange={(v) => vm.setAutoCaptureLinks(v)}
                />
                <QuickToggleRow
                    icon={
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <rect x="3" y="4" width="18" height="16" rx="2.5"/>
                            <path strokeLinecap="round" d="M7 9h10M7 13h6"/>
                        </svg>
                    }
                    title={browser.i18n.getMessage("config_show_popups") || "Show Popups"}
                    hint="Floating download bar on videos"
                    checked={vm.popupEnabled}
                    onChange={(v) => vm.setPopupEnabled(v)}
                />
                <QuickToggleRow
                    icon={
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5"/>
                        </svg>
                    }
                    title={browser.i18n.getMessage("config_show_technical_details_short") || "Show technical badges"}
                    hint="Display via yt-dlp, HLS, DRM tags"
                    checked={vm.showTechnicalDetails}
                    disabled={!vm.popupEnabled}
                    onChange={(v) => vm.setShowTechnicalDetails(v)}
                />
                <QuickToggleRow
                    icon={
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
                        </svg>
                    }
                    title={browser.i18n.getMessage("config_silent_add_download") || "Add downloads silently"}
                    hint="Queue without Add Download dialog"
                    checked={vm.silentAddDownload}
                    onChange={(v) => vm.setSilentAddDownload(v)}
                />
            </div>

            {/* Footer Action Buttons matching grabbo-site/src/ui/Button.tsx */}
            <div className="mt-3 flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => browser.runtime.openOptionsPage()}
                    className="grabbo-btn grabbo-btn-primary flex-1 h-8"
                >
                    <SettingsIcon className="w-3.5 h-3.5"/>
                    <span>{browser.i18n.getMessage("browser_action_more_settings") || "Settings"}</span>
                </button>
                <button
                    type="button"
                    onClick={() => vm.refreshConnection()}
                    disabled={vm.canReachable === null}
                    className="grabbo-btn grabbo-btn-outline h-8 px-3"
                    title="Re-check connection to Grabbo desktop app"
                >
                    {vm.canReachable === null ? "Checking..." : "Re-check"}
                </button>
            </div>
        </div>
    );
});

function QuickToggleRow(props: {
    icon: ReactNode;
    title: string;
    hint: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (v: boolean) => void;
}) {
    return (
        <div
            onClick={() => {
                if (!props.disabled) {
                    props.onChange(!props.checked);
                }
            }}
            className={classNames(
                "flex items-center justify-between gap-3 px-3 py-2.5 transition-colors",
                props.disabled
                    ? "opacity-50 cursor-not-allowed"
                    : "cursor-pointer hover:bg-grabbo-gray-50 dark:hover:bg-grabbo-mac-overlay/45"
            )}
        >
            <div className="flex items-center gap-2.5 min-w-0">
                <div
                    className={classNames(
                        "w-7 h-7 rounded-[5px] border flex items-center justify-center shrink-0 transition-colors",
                        props.checked && !props.disabled
                            ? "border-grabbo-blue-600/35 bg-grabbo-blue-600/10 text-grabbo-blue-600 dark:text-grabbo-blue-400"
                            : "border-grabbo-gray-200 bg-grabbo-gray-50 text-grabbo-gray-500 dark:border-grabbo-mac-border dark:bg-grabbo-mac-surface dark:text-grabbo-mac-gray"
                    )}
                >
                    {props.icon}
                </div>
                <div className="min-w-0">
                    <div className="text-[12px] font-medium text-content leading-tight truncate">
                        {props.title}
                    </div>
                    <div className="text-[10.5px] text-content-muted leading-tight mt-0.5 truncate">
                        {props.hint}
                    </div>
                </div>
            </div>
            <input
                type="checkbox"
                checked={props.checked}
                disabled={props.disabled}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                    if (!props.disabled) {
                        props.onChange(e.target.checked);
                    }
                }}
                className={classNames("checkbox", props.disabled && "opacity-50 cursor-not-allowed")}
            />
        </div>
    );
}

export default defineExtensionEntry()
    .withType(BrowserActionEntryType)
    .withInit(async (context) => {
        const vm = new BrowserActionViewModel(context.getLatestConfig());
        const container = document.getElementById("app")!;
        createRoot(container).render(<BrowserActionUi vm={vm}/>);
    });
