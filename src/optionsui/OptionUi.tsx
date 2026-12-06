import React, {ReactNode, useEffect, useMemo, useState} from "react";
import "~/assets/css/styles.css";
import {EventAwareViewModel, useViewModel} from "~/base/BaseViewModel";
import {makeObservable, observable} from "mobx";
import {observer} from "mobx-react-lite";
import {run} from "~/utils/ScopeFunctions";
import * as Configs from "~/configs/Config";
import {Config, configKeys, getDefaultConfig} from "~/configs/Config";
import {constraintIn} from "~/utils/NumberUtils";
import {AppIcon} from "~/components/ReactIcons";
import {sendMessage} from "webext-bridge/options";
import {arrayEquals} from "~/utils/ArrayUtils";
import browser from "webextension-polyfill";
import Constants from "~/utils/Constants";
import classNames from "classnames";
import {isBlank} from "~/utils/StringUtils";
import AutoGrowingTextarea from "~/optionsui/AutoGrowingTextarea";
import {DefinedCommands} from "~/message/Commands";
import {Nullable, WithSetters} from "~/utils/Types";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import {createRoot} from "react-dom/client";
import OptionUiEntryType from "~/utils/EntryPointTypes/OptionUi/OptionUiEntryType";
import {InfoTip, InfoTipProps} from "~/optionsui/InfoTip";
import {OPTIONS_INFO, OptionsTabId} from "~/optionsui/OptionsMetadata";

class ToolsViewModelEvent {
}

class PortTestResult extends ToolsViewModelEvent {
    constructor(
        public port: number,
        public isSuccess: boolean,
        public message: Nullable<string> = null
    ) {
        super();
    }
}

type PortTestState = {
    status: "idle" | "testing" | "success" | "error";
    port?: number;
    message?: string;
};

type ConfigsWithSomeSetters = Omit<WithSetters<Configs.Config>,
    | "setAllowPassDownloadIfAppNotRespond"
    | "setCloseNewTabIfItWasCaptured"
    | "setBypassShortcut"
    | "setDevMode"
>

class ToolsViewModel extends EventAwareViewModel<ToolsViewModelEvent> implements ConfigsWithSomeSetters {

    constructor(initialStates: Configs.Config) {
        super();
        makeObservable(this);
        configKeys.forEach((k) => {
            this.setConfigItem(k, initialStates[k]);
        });
    }

    readonly defaultConfig = getDefaultConfig();

    private setConfigItem<K extends keyof Config>(key: K, value: Config[K]) {
        (this as Config)[key] = value;
    }

    protected setUp() {
        Configs.onChanged.addEventListener((config) => {
            configKeys.forEach((k) => {
                this.setConfigItem(k, config[k]);
            });
            this.lastSavedAt = Date.now();
        });
        this.testNativeMessaging();
    }

    @observable popupEnabled!: boolean;
    @observable showTechnicalDetails!: boolean;
    @observable autoCaptureLinks!: boolean;
    @observable silentAddDownload!: boolean;
    @observable silentStartDownload!: boolean;
    @observable port!: number;
    @observable apiKey!: string;
    @observable sendHeaders!: boolean;
    @observable registeredFileTypes!: string[];
    @observable blacklistedUrls!: string[];
    @observable allowPassDownloadIfAppNotRespond!: boolean;
    @observable closeNewTabIfItWasCaptured!: boolean;
    @observable captureFileSizeMinimumKb!: number;
    @observable bypassShortcut!: string;
    @observable devMode!: boolean;

    @observable nativeMessagingAvailable: boolean | null = null;
    @observable portTestState: PortTestState = {status: "idle"};
    @observable lastSavedAt: number | null = null;

    setAutoCaptureLinks(value: boolean) {
        Configs.setConfigItem("autoCaptureLinks", value);
    }

    setRegisteredFileTypes(types: string[]) {
        Configs.setConfigItem("registeredFileTypes", [...new Set(types)]);
    }

    setBlacklistedUrls(blacklistedUrls: string[]) {
        Configs.setConfigItem("blacklistedUrls", [...new Set(blacklistedUrls)]);
    }

    setCaptureFileSizeMinimumKb(value: number) {
        Configs.setConfigItem("captureFileSizeMinimumKb", value);
    }

    setShortCut(value: string) {
        Configs.setConfigItem("bypassShortcut", value);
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

    setSilentStartDownload(value: boolean) {
        Configs.setConfigItem("silentStartDownload", value);
    }

    setPort(value: number) {
        Configs.setConfigItem("port", value);
    }

    setApiKey(value: string) {
        Configs.setConfigItem("apiKey", value);
    }

    setSendHeaders(value: boolean) {
        Configs.setConfigItem("sendHeaders", value);
    }

    testNativeMessaging() {
        this.nativeMessagingAvailable = null;
        run(async () => {
            const result = await sendMessage(DefinedCommands.TEST_NATIVE_MESSAGING, undefined, "background");
            if (typeof result === "boolean") {
                this.nativeMessagingAvailable = result;
            } else {
                this.nativeMessagingAvailable = false;
            }
        });
    }

    testHttpPort() {
        const port = this.port;
        this.portTestState = {status: "testing", port};
        run(async () => {
            const result = await sendMessage(DefinedCommands.TEST_HTTP_PORT, port, "background");
            if (typeof result === "boolean") {
                this.portTestState = {
                    status: result ? "success" : "error",
                    port,
                    message: result
                        ? `Connected cleanly on port ${port}`
                        : `Could not reach Grabbo on port ${port}. Make sure Grabbo is running and Browser Integration is enabled.`,
                };
                this.onEvent(new PortTestResult(port, result));
            } else {
                this.portTestState = {
                    status: "error",
                    port,
                    message: `No valid response while testing port ${port}.`,
                };
            }
        });
    }
}

type BadgeTone = "blue" | "teal" | "amber" | "rose" | "gray";

const BADGE_TONES: Record<BadgeTone, string> = {
    blue: "bg-grabbo-blue-100 text-grabbo-blue-700 dark:bg-grabbo-blue-600/20 dark:text-grabbo-blue-400",
    teal: "bg-grabbo-accent-teal/15 text-grabbo-accent-teal dark:bg-grabbo-accent-teal/20 dark:text-grabbo-accent-teal",
    amber: "bg-grabbo-accent-amber/15 text-grabbo-accent-amber dark:bg-grabbo-accent-amber/20 dark:text-grabbo-accent-amber",
    rose: "bg-grabbo-accent-rose/15 text-grabbo-accent-rose dark:bg-grabbo-accent-rose/20 dark:text-grabbo-accent-rose",
    gray: "bg-grabbo-gray-100 text-grabbo-gray-600 dark:bg-grabbo-mac-gray3 dark:text-grabbo-mac-gray",
};

function SiteBadge({children, tone = "gray", compact = false}: {children: ReactNode; tone?: BadgeTone; compact?: boolean}) {
    return (
        <span
            className={classNames(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium",
                compact ? "text-[10px]" : "text-xs",
                BADGE_TONES[tone]
            )}
        >
            {children}
        </span>
    );
}

type TabDef = {
    id: OptionsTabId;
    label: string;
    subtitle: string;
    icon: ReactNode;
};

const TABS: TabDef[] = [
    {
        id: "capture",
        label: "Capture & Filters",
        subtitle: "Control automatic link interception, file types, ignored URLs, and bypass keys.",
        icon: (
            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 4a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v2.586a1 1 0 0 1-.293.707l-6.414 6.414a1 1 0 0 0-.293.707V17l-4 4v-6.586a1 1 0 0 0-.293-.707L3.293 7.293A1 1 0 0 1 3 6.586V4Z"/>
            </svg>
        ),
    },
    {
        id: "popups",
        label: "Popups & UI",
        subtitle: "Configure floating player download pills, selection bars, and badge visibility.",
        icon: (
            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="4" width="18" height="16" rx="2.5"/>
                <path strokeLinecap="round" d="M7 9h10M7 13h6"/>
            </svg>
        ),
    },
    {
        id: "downloads",
        label: "Downloads",
        subtitle: "Manage silent queueing, auto-start behavior, and cookie/session forwarding.",
        icon: (
            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
            </svg>
        ),
    },
    {
        id: "connection",
        label: "Connection & API",
        subtitle: "Verify desktop app connectivity, native messaging host, local HTTP port, and API key.",
        icon: (
            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-4.5-6h6m0 0v6m0-6L10.5 13.5"/>
            </svg>
        ),
    },
];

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

const App: React.FC<{ vm: ToolsViewModel }> = observer((props) => {
    const vm = useViewModel(() => props.vm);
    const [activeTab, setActiveTab] = useState<OptionsTabId>("capture");
    const [showSavedBadge, setShowSavedBadge] = useState(false);
    const [isDark, setIsDark] = useState<boolean>(getInitialDarkMode);

    useEffect(() => {
        document.documentElement.classList.toggle("dark", isDark);
        try {
            window.localStorage.setItem("grabbo-options-theme", isDark ? "dark" : "light");
        } catch {
            // ignored
        }
    }, [isDark]);

    useEffect(() => {
        if (!vm.lastSavedAt) return;
        setShowSavedBadge(true);
        const timer = window.setTimeout(() => setShowSavedBadge(false), 1800);
        return () => window.clearTimeout(timer);
    }, [vm.lastSavedAt]);

    const currentTab = TABS.find((t) => t.id === activeTab) ?? TABS[0];

    const onTabKeyDown = (e: React.KeyboardEvent) => {
        const idx = TABS.findIndex((t) => t.id === activeTab);
        let next = idx;
        if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (idx + 1) % TABS.length;
        else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (idx - 1 + TABS.length) % TABS.length;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = TABS.length - 1;
        else return;
        e.preventDefault();
        setActiveTab(TABS[next].id);
        document.getElementById(`grabbo-tab-${TABS[next].id}`)?.focus();
    };

    return (
        <div
            data-theme={isDark ? "dark" : "light"}
            className={classNames(isDark && "dark", "min-h-screen bg-surface text-content transition-colors duration-150")}
        >
            <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
                {/* macOS Mojave Window Frame Shell matching grabbo-site */}
                <div className="rounded-mac border border-grabbo-gray-200/90 bg-white dark:border-white/10 dark:bg-grabbo-mac-surface hero-showcase-shadow">
                    {/* Top Window Bar */}
                    <div className="grabbo-titlebar rounded-t-mac">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="grabbo-dots" aria-hidden="true">
                                <span className="grabbo-dot bg-grabbo-mac-trafficRed"/>
                                <span className="grabbo-dot bg-grabbo-mac-trafficYellow"/>
                                <span className="grabbo-dot bg-grabbo-mac-trafficGreen"/>
                            </div>
                            <span className="text-xs font-semibold text-content truncate">
                                {browser.i18n.getMessage("option_ui_title") || "Grabbo Extension"} — Settings
                            </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                            <SiteBadge tone={showSavedBadge ? "teal" : "gray"} compact>
                                <span
                                    className={classNames(
                                        "w-1.5 h-1.5 rounded-full",
                                        showSavedBadge ? "bg-grabbo-accent-teal" : "bg-grabbo-gray-400 dark:bg-grabbo-mac-gray"
                                    )}
                                />
                                <span>{showSavedBadge ? "Saved" : "Auto-save"}</span>
                            </SiteBadge>
                            <button
                                type="button"
                                onClick={() => setIsDark((v) => !v)}
                                aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
                                className="grabbo-btn grabbo-btn-outline !px-2 !py-1 text-[11px]"
                            >
                                {isDark ? "Light" : "Dark"}
                            </button>
                        </div>
                    </div>

                    <div className="p-4 sm:p-6 flex flex-col md:flex-row gap-6 items-start">
                        {/* Left Sidebar */}
                        <aside className="w-full md:w-64 shrink-0 md:sticky md:top-6 flex flex-col gap-4">
                            <div className="rounded-mac border border-grabbo-gray-200 bg-grabbo-gray-50 p-3 dark:border-grabbo-mac-border dark:bg-[#161618] flex items-center gap-3">
                                <AppIcon className="w-9 h-9 shrink-0"/>
                                <div className="min-w-0">
                                    <div className="text-[13px] font-semibold text-content truncate">
                                        {browser.i18n.getMessage("option_ui_title") || "Grabbo Extension"}
                                    </div>
                                    <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-content-muted">
                                        <span
                                            className={classNames(
                                                "w-2 h-2 rounded-full shrink-0",
                                                vm.nativeMessagingAvailable === true
                                                    ? "bg-grabbo-accent-teal"
                                                    : vm.nativeMessagingAvailable === false
                                                        ? "bg-grabbo-accent-amber"
                                                        : "bg-grabbo-blue-400 animate-pulse"
                                            )}
                                        />
                                        <span className="truncate">
                                            {vm.nativeMessagingAvailable === true
                                                ? "Desktop host ready"
                                                : vm.nativeMessagingAvailable === false
                                                    ? "Host offline"
                                                    : "Checking host..."}
                                        </span>
                                    </div>
                                </div>
                            </div>

                            {/* Tab switcher matching grabbo-site/src/ui/Tabs.tsx */}
                            <nav
                                role="tablist"
                                aria-label="Extension settings categories"
                                onKeyDown={onTabKeyDown}
                                className="flex md:flex-col gap-1.5 overflow-x-auto md:overflow-visible rounded-card border border-grabbo-gray-200 bg-grabbo-gray-100 p-1.5 dark:border-grabbo-mac-border dark:bg-[#161618]"
                            >
                                {TABS.map((tab) => {
                                    const selected = tab.id === activeTab;
                                    return (
                                        <button
                                            key={tab.id}
                                            id={`grabbo-tab-${tab.id}`}
                                            role="tab"
                                            type="button"
                                            aria-selected={selected}
                                            aria-controls={`grabbo-panel-${tab.id}`}
                                            tabIndex={selected ? 0 : -1}
                                            onClick={() => setActiveTab(tab.id)}
                                            className={classNames(
                                                "grabbo-btn w-auto md:w-full !justify-start whitespace-nowrap md:whitespace-normal",
                                                selected ? "grabbo-btn-primary" : "grabbo-btn-outline"
                                            )}
                                        >
                                            {tab.icon}
                                            <span className="flex-1 text-left truncate">{tab.label}</span>
                                            {tab.id === "connection" && vm.nativeMessagingAvailable === false && (
                                                <span className="w-1.5 h-1.5 rounded-full bg-grabbo-accent-amber shrink-0"/>
                                            )}
                                        </button>
                                    );
                                })}
                            </nav>

                            <div className="hidden md:flex flex-col gap-2 px-1 text-[11px] text-content-muted">
                                <span>
                                    Hover or click{" "}
                                    <span className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-grabbo-gray-300 dark:border-grabbo-mac-borderLight text-[9.5px] font-semibold text-content">
                                        i
                                    </span>{" "}
                                    for setting details
                                </span>
                                {(Constants.downloadAppUrl || Constants.website || Constants.repository) && (
                                    <div className="flex flex-wrap gap-3 pt-1">
                                        {Constants.downloadAppUrl && (
                                            <a target="_blank" rel="noreferrer" className="text-grabbo-blue-600 dark:text-grabbo-blue-400 hover:underline" href={Constants.downloadAppUrl}>
                                                {browser.i18n.getMessage("download_abdm_app")}
                                            </a>
                                        )}
                                        {Constants.website && (
                                            <a target="_blank" rel="noreferrer" className="text-grabbo-blue-600 dark:text-grabbo-blue-400 hover:underline" href={Constants.website}>
                                                {browser.i18n.getMessage("project_website")}
                                            </a>
                                        )}
                                        {Constants.repository && (
                                            <a target="_blank" rel="noreferrer" className="text-grabbo-blue-600 dark:text-grabbo-blue-400 hover:underline" href={Constants.repository}>
                                                {browser.i18n.getMessage("project_source_code")}
                                            </a>
                                        )}
                                    </div>
                                )}
                            </div>
                        </aside>

                        {/* Right Content Area */}
                        <main
                            role="tabpanel"
                            id={`grabbo-panel-${currentTab.id}`}
                            aria-labelledby={`grabbo-tab-${currentTab.id}`}
                            className="flex-1 min-w-0 w-full flex flex-col gap-4"
                        >
                            <header className="pb-3 border-b border-grabbo-gray-200 dark:border-grabbo-mac-border">
                                <h1 className="text-[17px] font-semibold text-content tracking-tight m-0">
                                    {currentTab.label}
                                </h1>
                                <p className="text-[12.5px] text-content-muted mt-1 mb-0">
                                    {currentTab.subtitle}
                                </p>
                            </header>

                            {activeTab === "capture" && <CaptureTab vm={vm}/>}
                            {activeTab === "popups" && <PopupsTab vm={vm}/>}
                            {activeTab === "downloads" && <DownloadsTab vm={vm}/>}
                            {activeTab === "connection" && <ConnectionTab vm={vm}/>}
                        </main>
                    </div>
                </div>
            </div>
        </div>
    );
});

function SettingCard(props: {children: ReactNode; title?: string}) {
    return (
        <section className="rounded-card border border-grabbo-gray-200 bg-grabbo-gray-50/70 dark:border-grabbo-mac-border dark:bg-grabbo-mac-raised divide-y divide-grabbo-gray-200 dark:divide-grabbo-mac-border">
            {props.title && (
                <div className="px-4 py-2 text-[10.5px] font-semibold uppercase tracking-wider text-content-muted bg-grabbo-gray-100/80 dark:bg-[#232325] rounded-t-card">
                    {props.title}
                </div>
            )}
            {props.children}
        </section>
    );
}

function SettingRow(props: {
    title: string;
    subtitle: string;
    info: InfoTipProps;
    control: ReactNode;
    badge?: ReactNode;
    disabled?: boolean;
    children?: ReactNode;
}) {
    return (
        <div className={classNames("p-4 transition-opacity", props.disabled && "opacity-55")}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-medium text-content">{props.title}</span>
                        <InfoTip {...props.info}/>
                        {props.badge}
                    </div>
                    <p className="text-[12px] text-content-muted mt-0.5 mb-0">
                        {props.subtitle}
                    </p>
                </div>
                <div className="shrink-0 flex items-center gap-2">
                    {props.control}
                </div>
            </div>
            {props.children && (
                <div className="mt-3 pt-3 border-t border-grabbo-gray-200 dark:border-grabbo-mac-border">
                    {props.children}
                </div>
            )}
        </div>
    );
}

const CaptureTab: React.FC<{vm: ToolsViewModel}> = observer(({vm}) => {
    const [fileTypesDraft, setFileTypesDraft] = useState(() => vm.registeredFileTypes.join(" "));
    const [urlsDraft, setUrlsDraft] = useState(() => vm.blacklistedUrls.join("\n"));

    const canResetTypes = useMemo(
        () => !arrayEquals(vm.defaultConfig.registeredFileTypes, vm.registeredFileTypes),
        [vm.defaultConfig.registeredFileTypes, vm.registeredFileTypes]
    );
    const canResetUrls = useMemo(
        () => !arrayEquals(vm.defaultConfig.blacklistedUrls, vm.blacklistedUrls),
        [vm.defaultConfig.blacklistedUrls, vm.blacklistedUrls]
    );

    useEffect(() => {
        const currentTokens = fileTypesDraft.split(/\s+/).filter((s) => !isBlank(s));
        if (!arrayEquals(currentTokens, vm.registeredFileTypes)) {
            setFileTypesDraft(vm.registeredFileTypes.join(" "));
        }
    }, [vm.registeredFileTypes]);

    useEffect(() => {
        const currentLines = urlsDraft.split("\n").filter((s) => !isBlank(s));
        if (!arrayEquals(currentLines, vm.blacklistedUrls)) {
            setUrlsDraft(vm.blacklistedUrls.join("\n"));
        }
    }, [vm.blacklistedUrls]);

    return (
        <div className="flex flex-col gap-4">
            <SettingCard>
                <SettingRow
                    title={browser.i18n.getMessage("config_auto_capture_links") || "Auto Capture Links"}
                    subtitle="Intercept matching file clicks in the browser automatically."
                    info={OPTIONS_INFO.autoCaptureLinks}
                    control={
                        <input
                            type="checkbox"
                            className="checkbox"
                            checked={vm.autoCaptureLinks}
                            onChange={(e) => vm.setAutoCaptureLinks(e.target.checked)}
                        />
                    }
                />
            </SettingCard>

            <SettingCard title="Filter Rules">
                <div className={classNames("p-4 transition-opacity", !vm.autoCaptureLinks && "opacity-55")}>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2">
                            <span className="text-[13px] font-medium text-content">Captured File Extensions</span>
                            <InfoTip {...OPTIONS_INFO.registeredFileTypes}/>
                        </div>
                        {canResetTypes && (
                            <button
                                type="button"
                                onClick={() => vm.setRegisteredFileTypes(vm.defaultConfig.registeredFileTypes)}
                                className="grabbo-btn grabbo-btn-outline !px-2 !py-1 text-[11px]"
                            >
                                {browser.i18n.getMessage("reset_to_default") || "Reset to default"}
                            </button>
                        )}
                    </div>
                    <p className="text-[12px] text-content-muted mb-2.5 mt-0">
                        Extensions separated by spaces (e.g. zip, exe, mp3, pdf).
                    </p>
                    <AutoGrowingTextarea
                        className="w-full font-mono text-[12px] leading-relaxed"
                        value={fileTypesDraft}
                        onChange={(e) => {
                            const next = e.target.value.toLowerCase();
                            setFileTypesDraft(next);
                            vm.setRegisteredFileTypes(next.split(/\s+/).filter((s) => !isBlank(s)));
                        }}
                    />
                </div>

                <div className={classNames("p-4 transition-opacity", !vm.autoCaptureLinks && "opacity-55")}>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2">
                            <span className="text-[13px] font-medium text-content">Ignored URL Patterns</span>
                            <InfoTip {...OPTIONS_INFO.blacklistedUrls}/>
                        </div>
                        {canResetUrls && (
                            <button
                                type="button"
                                onClick={() => vm.setBlacklistedUrls(vm.defaultConfig.blacklistedUrls)}
                                className="grabbo-btn grabbo-btn-outline !px-2 !py-1 text-[11px]"
                            >
                                {browser.i18n.getMessage("reset_to_default") || "Reset to default"}
                            </button>
                        )}
                    </div>
                    <p className="text-[12px] text-content-muted mb-2.5 mt-0">
                        One pattern per line. Wildcards (*) are supported.
                    </p>
                    <AutoGrowingTextarea
                        className="w-full font-mono text-[12px] leading-relaxed"
                        placeholder="https://example.com/skip/*"
                        value={urlsDraft}
                        onChange={(e) => {
                            const next = e.target.value;
                            setUrlsDraft(next);
                            vm.setBlacklistedUrls(next.split("\n").filter((s) => !isBlank(s)));
                        }}
                    />
                </div>

                <SettingRow
                    title={browser.i18n.getMessage("config_capture_file_size_limit_kb") || "Minimum File Size (KB)"}
                    subtitle="Files smaller than this stay in the browser's built-in downloader."
                    info={OPTIONS_INFO.captureFileSizeMinimumKb}
                    disabled={!vm.autoCaptureLinks}
                    control={
                        <div className="flex items-center gap-2 flex-wrap">
                            <select
                                value={[0, 102400, 512000, 1048576].includes(vm.captureFileSizeMinimumKb) ? vm.captureFileSizeMinimumKb : -1}
                                onChange={(e) => {
                                    const val = Number(e.target.value);
                                    if (val >= 0) vm.setCaptureFileSizeMinimumKb(val);
                                }}
                                className="h-8 text-[12px]"
                            >
                                <option value={0}>No limit (All)</option>
                                <option value={102400}>100 MB+</option>
                                <option value={512000}>500 MB+</option>
                                <option value={1048576}>1 GB+</option>
                                <option value={-1}>Custom</option>
                            </select>
                            <div className="flex items-center gap-1">
                                <input
                                    type="number"
                                    min={0}
                                    value={vm.captureFileSizeMinimumKb}
                                    onChange={(e) => vm.setCaptureFileSizeMinimumKb(Math.max(0, Number(e.target.value || 0)))}
                                    className="w-24 h-8 font-mono text-right"
                                />
                                <span className="text-[11px] text-content-muted">KB</span>
                            </div>
                        </div>
                    }
                />

                <SettingRow
                    title={browser.i18n.getMessage("config_bypass_shortcut") || "Bypass Shortcut"}
                    subtitle="Hold this key while clicking a link to download with the browser instead."
                    info={OPTIONS_INFO.bypassShortcut}
                    disabled={!vm.autoCaptureLinks}
                    control={
                        <ShortcutCapture
                            value={vm.bypassShortcut}
                            defaultValue={vm.defaultConfig.bypassShortcut}
                            onChange={(v) => vm.setShortCut(v)}
                        />
                    }
                />
            </SettingCard>
        </div>
    );
});

const PopupsTab: React.FC<{vm: ToolsViewModel}> = observer(({vm}) => {
    return (
        <SettingCard>
            <SettingRow
                title={browser.i18n.getMessage("config_show_popups") || "Show Floating Popups"}
                subtitle="Show the Grabbo download pill on detected video players and link selections."
                info={OPTIONS_INFO.popupEnabled}
                control={
                    <input
                        type="checkbox"
                        className="checkbox"
                        checked={vm.popupEnabled}
                        onChange={(e) => vm.setPopupEnabled(e.target.checked)}
                    />
                }
            />
            <SettingRow
                title={browser.i18n.getMessage("config_show_technical_details") || "Show Technical Badges & Labels"}
                subtitle="Display engine and format tags (via yt-dlp, HLS, DASH, DRM, PAGE) inside the video popup."
                info={OPTIONS_INFO.showTechnicalDetails}
                disabled={!vm.popupEnabled}
                badge={<SiteBadge tone="gray" compact>Default: OFF</SiteBadge>}
                control={
                    <input
                        type="checkbox"
                        disabled={!vm.popupEnabled}
                        className={classNames("checkbox", !vm.popupEnabled && "opacity-50 cursor-not-allowed")}
                        checked={vm.showTechnicalDetails}
                        onChange={(e) => {
                            if (!vm.popupEnabled) return;
                            vm.setShowTechnicalDetails(e.target.checked);
                        }}
                    />
                }
            />
        </SettingCard>
    );
});

const DownloadsTab: React.FC<{vm: ToolsViewModel}> = observer(({vm}) => {
    return (
        <div className="flex flex-col gap-4">
            <SettingCard title="Queue Automation">
                <SettingRow
                    title={browser.i18n.getMessage("config_silent_add_download") || "Add Downloads Silently"}
                    subtitle="Skip the Add Download confirmation dialog and add links directly."
                    info={OPTIONS_INFO.silentAddDownload}
                    control={
                        <input
                            type="checkbox"
                            className="checkbox"
                            checked={vm.silentAddDownload}
                            onChange={(e) => vm.setSilentAddDownload(e.target.checked)}
                        />
                    }
                />
                <SettingRow
                    title={browser.i18n.getMessage("config_silent_start_download") || "Start Downloads Silently"}
                    subtitle="Begin downloading silent-added links immediately instead of keeping them queued."
                    info={OPTIONS_INFO.silentStartDownload}
                    disabled={!vm.silentAddDownload}
                    control={
                        <input
                            type="checkbox"
                            disabled={!vm.silentAddDownload}
                            className={classNames("checkbox", !vm.silentAddDownload && "opacity-50 cursor-not-allowed")}
                            checked={vm.silentStartDownload}
                            onChange={(e) => {
                                if (!vm.silentAddDownload) return;
                                vm.setSilentStartDownload(e.target.checked);
                            }}
                        />
                    }
                />
            </SettingCard>

            <SettingCard title="Privacy & Session">
                <SettingRow
                    title={browser.i18n.getMessage("config_send_cookies") || "Send Cookies & Headers"}
                    subtitle="Share browser cookies with Grabbo so authenticated downloads work properly."
                    info={OPTIONS_INFO.sendHeaders}
                    badge={vm.sendHeaders ? <SiteBadge tone="amber" compact>Trusted devices only</SiteBadge> : null}
                    control={
                        <input
                            type="checkbox"
                            className="checkbox"
                            checked={vm.sendHeaders}
                            onChange={(e) => vm.setSendHeaders(e.target.checked)}
                        />
                    }
                />
            </SettingCard>
        </div>
    );
});

const ConnectionTab: React.FC<{vm: ToolsViewModel}> = observer(({vm}) => {
    const [portDraft, setPortDraft] = useState(String(vm.port));
    const [showApiKey, setShowApiKey] = useState(false);

    useEffect(() => {
        setPortDraft(String(vm.port));
    }, [vm.port]);

    const commitPort = () => {
        const parsed = Number.parseInt(portDraft, 10);
        const nextPort = Number.isNaN(parsed)
            ? vm.port
            : constraintIn(parsed, Configs.MIN_ALLOWED_PORT, Configs.MAX_ALLOWED_PORT);
        setPortDraft(String(nextPort));
        vm.setPort(nextPort);
        return nextPort;
    };

    const nativeBadge = vm.nativeMessagingAvailable === true ? (
        <SiteBadge tone="teal" compact>Reachable</SiteBadge>
    ) : vm.nativeMessagingAvailable === false ? (
        <SiteBadge tone="amber" compact>Not Reachable</SiteBadge>
    ) : (
        <SiteBadge tone="blue" compact>Checking...</SiteBadge>
    );

    return (
        <div className="flex flex-col gap-4">
            <SettingCard title="Desktop Integration">
                <SettingRow
                    title={browser.i18n.getMessage("config_native_messaging_host") || "Native Messaging"}
                    subtitle="Lets Chrome/Firefox launch Grabbo automatically when a download starts."
                    info={OPTIONS_INFO.nativeMessaging}
                    badge={nativeBadge}
                    control={
                        <button
                            type="button"
                            onClick={() => vm.testNativeMessaging()}
                            className="grabbo-btn grabbo-btn-outline h-8"
                        >
                            Re-check
                        </button>
                    }
                />

                <SettingRow
                    title={browser.i18n.getMessage("config_port") || "HTTP Port"}
                    subtitle="Local port matching Grabbo desktop Settings → Browser Integration."
                    info={OPTIONS_INFO.port}
                    control={
                        <div className="flex items-center gap-2">
                            <input
                                type="number"
                                value={portDraft}
                                onBlur={commitPort}
                                onChange={(e) => setPortDraft(e.target.value)}
                                className="w-28 h-8 font-mono text-center"
                            />
                            <button
                                type="button"
                                onClick={() => {
                                    commitPort();
                                    vm.testHttpPort();
                                }}
                                disabled={vm.portTestState.status === "testing"}
                                className="grabbo-btn grabbo-btn-primary h-8"
                            >
                                {vm.portTestState.status === "testing" ? "Testing..." : (browser.i18n.getMessage("test") || "Test")}
                            </button>
                        </div>
                    }
                >
                    {vm.portTestState.status !== "idle" && (
                        <div
                            className={classNames(
                                "px-3 py-2 rounded-[5px] text-[12px] border flex items-center gap-2",
                                vm.portTestState.status === "success" && "bg-grabbo-accent-teal/10 border-grabbo-accent-teal/30 text-grabbo-accent-teal",
                                vm.portTestState.status === "error" && "bg-grabbo-accent-rose/10 border-grabbo-accent-rose/30 text-grabbo-accent-rose",
                                vm.portTestState.status === "testing" && "bg-grabbo-blue-600/10 border-grabbo-blue-600/30 text-grabbo-blue-600 dark:text-grabbo-blue-400"
                            )}
                        >
                            <span>{vm.portTestState.status === "success" ? "✓" : vm.portTestState.status === "error" ? "✕" : "…"}</span>
                            <span>{vm.portTestState.message || `Testing port ${vm.portTestState.port}...`}</span>
                        </div>
                    )}
                </SettingRow>

                <SettingRow
                    title={browser.i18n.getMessage("config_api_key") || "API Key"}
                    subtitle="Required only if API Authentication is enabled inside Grabbo."
                    info={OPTIONS_INFO.apiKey}
                    control={
                        <div className="flex items-center gap-2">
                            <input
                                type={showApiKey ? "text" : "password"}
                                value={vm.apiKey}
                                placeholder="Optional token"
                                onChange={(e) => vm.setApiKey(e.target.value)}
                                className="w-48 sm:w-56 h-8 font-mono"
                            />
                            <button
                                type="button"
                                onClick={() => setShowApiKey((v) => !v)}
                                className="grabbo-btn grabbo-btn-outline h-8"
                            >
                                {showApiKey ? "Hide" : "Show"}
                            </button>
                        </div>
                    }
                />
            </SettingCard>
        </div>
    );
});

function ShortcutCapture(props: {
    value: string;
    defaultValue?: string;
    onChange: (shortcut: string) => void;
    className?: string;
}) {
    const [isCapturing, setIsCapturing] = useState(false);
    const canBeReset = useMemo(
        () => props.defaultValue !== undefined && props.defaultValue !== props.value,
        [props.defaultValue, props.value]
    );

    return (
        <div className="flex items-center gap-2">
            <input
                type="text"
                readOnly
                value={isCapturing ? "" : props.value}
                placeholder={isCapturing ? (browser.i18n.getMessage("config_press_a_key") || "Press a key...") : props.value}
                onFocus={() => setIsCapturing(true)}
                onBlur={() => setIsCapturing(false)}
                onKeyDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key) {
                        props.onChange(e.key);
                        setIsCapturing(false);
                        (e.target as HTMLElement).blur();
                    }
                }}
                className={classNames(
                    "w-28 h-8 font-mono text-center cursor-pointer select-none",
                    isCapturing && "border-grabbo-blue-600 ring-2 ring-grabbo-blue-500/40",
                    props.className
                )}
            />
            {canBeReset && (
                <button
                    type="button"
                    onClick={() => props.defaultValue !== undefined && props.onChange(props.defaultValue)}
                    className="grabbo-btn grabbo-btn-outline !px-2 !py-1 text-[11px]"
                >
                    Reset
                </button>
            )}
        </div>
    );
}

export default defineExtensionEntry()
    .withType(OptionUiEntryType)
    .withInit(async (ctx) => {
        const vm = new ToolsViewModel(ctx.getLatestConfig());
        const container = document.getElementById("app")!;
        createRoot(container).render(<App vm={vm}/>);
    });
