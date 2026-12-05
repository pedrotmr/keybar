import { validateRequest } from '@/utils/validateRequest';
import type { BackgroundAction, BackgroundResult } from '@/utils/chromeMessages';
import type { SplitAwareTab } from '@/types';
import { asPositiveInteger, normalizeNavigationUrl, normalizeSavedNavigationUrl } from '@/utils/chromeHelpers';
import { isTabInSplitView } from '@/utils/splitViews';
import { TAB_GROUP_ID_NONE } from '@/utils/chromeApiConstants';
import { bulkCloseTabIds } from '@/utils/bulkClose';
import { isOverlayPage } from '@/utils/pageSupport';
import { selectPreviousTab } from '@/utils/previousTab';
import { OverlayTabRegistry } from '@/utils/overlayTabRegistry';
import { TabPreviewCache, type TabPreviewRecord } from '@/utils/tabPreviewCache';
import { writePopupLaunchIntent } from '@/utils/popupLaunchIntent';
import {
  getTabSwitcherReleaseKeyFromShortcut,
  installTabSwitcherKeyReleaseMonitorInPage,
  type TabSwitcherReleaseKey,
} from '@/utils/tabSwitcherKeyRelease';
import {
  isPaletteTabsSnapshot,
  PALETTE_TABS_SNAPSHOT_KEY,
  type PaletteTabsSnapshot,
  type TabSwitcherSnapshot,
} from '@/utils/paletteTabsSnapshot';
import artifacts from '../../extension-artifacts.json';
import {
  getBfcacheTitleDecision,
  getTabNames,
  handleClosedTabName,
  handleCreatedTabName,
  handleUpdatedTabName,
  duplicateTabWithName,
  renameTab,
  setTabNamesChangeNotifier,
  tabNameSessionInitialization,
} from './tabNames';

const TAB_PREVIEW_PREFIX = 'tabPreview:';
const TAB_PREVIEW_IDS_KEY = 'tabPreviewIds';
const OVERLAY_TAB_IDS_SESSION_KEY = 'keybarOverlayTabIds';
const ACTIVATION_BENCHMARK_WINDOW_IDS_KEY = 'activationBenchmarkFixtureWindowIds';
const ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY = 'activationBenchmarkFixturePlaceholderTabIds';

const MAX_TAB_PREVIEWS = 5;
const TAB_PREVIEW_MAX_WIDTH = 480;
const TAB_PREVIEW_JPEG_QUALITY = 0.65;
const TAB_SWITCHER_OPENING_TIMEOUT_MS = 5000;

const ownExtensionUrlPrefix = chrome.runtime.getURL('');
const popupPath = artifacts.popupHtml;
const activationBenchmarkMode =
  import.meta.env.MODE === 'activation-benchmark' || import.meta.env.MODE === 'activation-benchmark-baseline';
const activationBenchmarkBaseline = import.meta.env.MODE === 'activation-benchmark-baseline';
const activationBenchmarkOrigin = 'http://127.0.0.1:8770';
let activationBenchmarkLayoutInFlight = false;

const isBenchmarkFixtureSender = (sender: chrome.runtime.MessageSender): boolean => {
  try {
    const requestUrl = sender.url ? new URL(sender.url) : undefined;
    return (
      sender.id === chrome.runtime.id &&
      sender.frameId === 0 &&
      Number.isInteger(sender.tab?.id) &&
      requestUrl?.origin === activationBenchmarkOrigin &&
      requestUrl.pathname === '/fixture'
    );
  } catch {
    return false;
  }
};

const isActivationBenchmarkPlaceholderUrl = (url?: string): boolean =>
  url === undefined || url === '' || url === 'about:blank' || url === 'chrome://newtab/';

const isKnownActivationBenchmarkPlaceholderUrl = (url?: string): boolean =>
  url === 'about:blank' || url === 'chrome://newtab/';

const isActivationBenchmarkDiagnosticsTab = (tab: chrome.tabs.Tab): boolean =>
  [tab.url, tab.pendingUrl].some((url) => url?.startsWith('chrome://serviceworker-internals'));

const isDisposableActivationBenchmarkPlaceholderTab = (tab: chrome.tabs.Tab): boolean => {
  const urlsArePlaceholders =
    isActivationBenchmarkPlaceholderUrl(tab.url) &&
    (tab.pendingUrl === undefined || isActivationBenchmarkPlaceholderUrl(tab.pendingUrl));
  const hasKnownPlaceholderUrl =
    isKnownActivationBenchmarkPlaceholderUrl(tab.url) || isKnownActivationBenchmarkPlaceholderUrl(tab.pendingUrl);
  return urlsArePlaceholders && hasKnownPlaceholderUrl;
};

const closeActivationBenchmarkFixtureWindows = async (mainWindowId: number): Promise<number> => {
  const stored = await chrome.storage.session.get([
    ACTIVATION_BENCHMARK_WINDOW_IDS_KEY,
    ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY,
  ]);
  const ownedWindowIds = Array.isArray(stored[ACTIVATION_BENCHMARK_WINDOW_IDS_KEY])
    ? (stored[ACTIVATION_BENCHMARK_WINDOW_IDS_KEY] as number[]).filter(Number.isInteger)
    : [];
  const placeholderIdsByWindow =
    typeof stored[ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY] === 'object' &&
    stored[ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY] !== null
      ? (stored[ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY] as Record<string, number[]>)
      : {};
  const remainingWindowIds: number[] = [];
  const remainingPlaceholderIdsByWindow: Record<string, number[]> = {};
  let closedWindowCount = 0;

  for (const windowId of ownedWindowIds) {
    const ownedPlaceholderIds = new Set(
      Array.isArray(placeholderIdsByWindow[String(windowId)])
        ? placeholderIdsByWindow[String(windowId)].filter(Number.isInteger)
        : [],
    );
    if (windowId === mainWindowId) {
      remainingWindowIds.push(windowId);
      remainingPlaceholderIdsByWindow[String(windowId)] = [...ownedPlaceholderIds];
      continue;
    }
    const window = await chrome.windows.get(windowId, { populate: true }).catch(() => undefined);
    if (!window) {
      continue;
    }
    const tabs = window.tabs ?? [];
    const isOwnedPlaceholder = (tab: chrome.tabs.Tab) =>
      tab.id !== undefined && ownedPlaceholderIds.has(tab.id) && isDisposableActivationBenchmarkPlaceholderTab(tab);
    if (tabs.some((tab) => !isOwnedPlaceholder(tab))) {
      remainingWindowIds.push(windowId);
      remainingPlaceholderIdsByWindow[String(windowId)] = [...ownedPlaceholderIds];
      continue;
    }

    try {
      const currentWindow = await chrome.windows.get(windowId, { populate: true }).catch(() => undefined);
      if (!currentWindow) {
        continue;
      }
      const currentTabs = currentWindow.tabs ?? [];
      if (currentTabs.some((tab) => !isOwnedPlaceholder(tab))) {
        remainingWindowIds.push(windowId);
        remainingPlaceholderIdsByWindow[String(windowId)] = [...ownedPlaceholderIds];
        continue;
      }
      const placeholderIds = currentTabs.flatMap((tab) =>
        isOwnedPlaceholder(tab) && tab.id !== undefined ? [tab.id] : [],
      );
      if (placeholderIds.length) {
        await chrome.tabs.remove(placeholderIds);
      }
      const postRemovalWindow = await chrome.windows.get(windowId, { populate: true }).catch(() => undefined);
      if (!postRemovalWindow) {
        closedWindowCount += 1;
      } else {
        remainingWindowIds.push(windowId);
        remainingPlaceholderIdsByWindow[String(windowId)] = [...ownedPlaceholderIds];
      }
    } catch {
      remainingWindowIds.push(windowId);
      remainingPlaceholderIdsByWindow[String(windowId)] = [...ownedPlaceholderIds];
    }
  }

  await chrome.storage.session.set({
    [ACTIVATION_BENCHMARK_WINDOW_IDS_KEY]: remainingWindowIds,
    [ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY]: remainingPlaceholderIdsByWindow,
  });
  return closedWindowCount;
};

const rememberActivationBenchmarkFixtureWindow = async (windowId: number, initialTabIds: number[]): Promise<void> => {
  const stored = await chrome.storage.session.get([
    ACTIVATION_BENCHMARK_WINDOW_IDS_KEY,
    ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY,
  ]);
  const ownedWindowIds = Array.isArray(stored[ACTIVATION_BENCHMARK_WINDOW_IDS_KEY])
    ? (stored[ACTIVATION_BENCHMARK_WINDOW_IDS_KEY] as number[]).filter(Number.isInteger)
    : [];
  const placeholderIdsByWindow =
    typeof stored[ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY] === 'object' &&
    stored[ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY] !== null
      ? (stored[ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY] as Record<string, number[]>)
      : {};
  await chrome.storage.session.set({
    [ACTIVATION_BENCHMARK_WINDOW_IDS_KEY]: [...new Set([...ownedWindowIds, windowId])],
    [ACTIVATION_BENCHMARK_PLACEHOLDER_TAB_IDS_KEY]: {
      ...placeholderIdsByWindow,
      [String(windowId)]: [...new Set([...(placeholderIdsByWindow[String(windowId)] ?? []), ...initialTabIds])],
    },
  });
};

const removeDisposableActivationBenchmarkPlaceholderTab = async (tabId: number): Promise<void> => {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab && isDisposableActivationBenchmarkPlaceholderTab(tab)) {
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
};

const tabPreviewCache = new TabPreviewCache(
  {
    get: (key) => chrome.storage.session.get(key),
    set: (values) => chrome.storage.session.set(values),
    remove: (keys) => chrome.storage.session.remove(keys),
  },
  TAB_PREVIEW_IDS_KEY,
  TAB_PREVIEW_PREFIX,
  MAX_TAB_PREVIEWS,
);

let tabChangeBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

const overlayTabRegistry = new OverlayTabRegistry({
  load: async () => {
    const stored = await chrome.storage.session.get(OVERLAY_TAB_IDS_SESSION_KEY);
    return stored[OVERLAY_TAB_IDS_SESSION_KEY];
  },
  save: async (tabIds) => {
    await chrome.storage.session.set({ [OVERLAY_TAB_IDS_SESSION_KEY]: tabIds });
  },
  notify: (tabId, message = { action: 'ui:tabs-changed' }) => chrome.tabs.sendMessage(tabId, message),
});

setTabNamesChangeNotifier(() => {
  invalidatePaletteTabsSnapshot();
  void chrome.runtime.sendMessage({ action: 'ui:tabs-changed' }).catch(() => undefined);
  void overlayTabRegistry.broadcast().catch(() => undefined);
});

const tabSwitcherOpenWindows = new Set<number>();
const tabSwitcherSurfaceByWindow = new Map<number, 'overlay' | 'popup'>();
const tabSwitcherOpeningWindows = new Map<number, { tabId: number; pendingCycles: number; startedAt: number }>();
// Windows where the switcher is opening on a tab we just activated from a native page.
const tabSwitcherNativeHopWindows = new Set<number>();
const tabPreviewCaptureAt = new Map<number, number>();
const tabPreviewCaptureTimers = new Map<number, ReturnType<typeof setTimeout>>();

const respond = <T>(data: T): { success: true; data: T } => {
  return { success: true, data };
};

const assertNever = (value: never): never => {
  void value;
  throw new Error('Unknown command.');
};

const typedBackgroundResult = <Action extends BackgroundAction>(
  _action: Action,
  result: NoInfer<BackgroundResult<Action>> | PromiseLike<NoInfer<BackgroundResult<Action>>>,
): Promise<BackgroundResult<Action>> => Promise.resolve(result);

const readPaletteTabsSnapshot = async (): Promise<PaletteTabsSnapshot | undefined> => {
  const storedSnapshot: Record<string, unknown> = await chrome.storage.session
    .get(PALETTE_TABS_SNAPSHOT_KEY)
    .catch(() => ({}));
  return isPaletteTabsSnapshot(storedSnapshot[PALETTE_TABS_SNAPSHOT_KEY])
    ? storedSnapshot[PALETTE_TABS_SNAPSHOT_KEY]
    : undefined;
};

const normalizeError = (error: unknown): string => {
  return error instanceof Error ? error.message : 'The browser action failed.';
};

let paletteSnapshotWriteGeneration = 0;

const invalidatePaletteTabsSnapshot = (): void => {
  paletteSnapshotWriteGeneration += 1;
  void chrome.storage.session.remove(PALETTE_TABS_SNAPSHOT_KEY).catch(() => undefined);
};

const broadcastTabChanges = (): void => {
  // Invalidate immediately so a reopen during the debounce cannot paint a stale snapshot.
  invalidatePaletteTabsSnapshot();

  if (tabChangeBroadcastTimer) {
    clearTimeout(tabChangeBroadcastTimer);
  }

  tabChangeBroadcastTimer = setTimeout(() => {
    tabChangeBroadcastTimer = null;
    void chrome.runtime.sendMessage({ action: 'ui:tabs-changed' }).catch(() => undefined);
    void overlayTabRegistry.broadcast().catch(() => undefined);
  }, 24);
};

const broadcastPermissionChanges = (): void => {
  void chrome.runtime.sendMessage({ action: 'ui:permissions-changed' }).catch(() => undefined);
  void overlayTabRegistry.broadcast({ action: 'ui:permissions-changed' }).catch(() => undefined);
};

const configureActionForTab = async (tabId: number, url?: string): Promise<void> => {
  const resolvedUrl = url ?? (await chrome.tabs.get(tabId)).url;
  await chrome.action.setPopup({ tabId, popup: isOverlayPage(resolvedUrl) ? '' : popupPath });
};

const configureActionForOpenTabs = async (): Promise<void> => {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.flatMap((tab) =>
      tab.id === undefined ? [] : [configureActionForTab(tab.id, tab.url).catch(() => undefined)],
    ),
  );
};

if (activationBenchmarkBaseline) {
  void configureActionForOpenTabs().catch(() => undefined);
}

const openPopup = async (
  tabId: number,
  mode: 'commands' | 'tabs',
  autoSwitchOnRelease = false,
  openedAt = Date.now(),
  releaseKey: TabSwitcherReleaseKey | null = null,
): Promise<void> => {
  await writePopupLaunchIntent({ mode, autoSwitchOnRelease, openedAt, releaseKey });
  await chrome.action.setPopup({ tabId, popup: popupPath });

  try {
    try {
      await chrome.action.openPopup();
    } catch {
      const url = chrome.runtime.getURL(`${popupPath}?mode=${mode}&openedAt=${openedAt}`);
      await chrome.windows.create({ url, type: 'popup', width: 600, height: 620, focused: true });
    }
  } finally {
    // Keep the popup route on restricted pages; eligible pages return to toolbar-click routing.
    await configureActionForTab(tabId).catch(() => undefined);
  }
};

const buildTabSwitcherSnapshot = async (
  tabsSnapshot: PaletteTabsSnapshot,
  currentTab: chrome.tabs.Tab,
  windowId: number | undefined,
): Promise<TabSwitcherSnapshot> => {
  const targetWindowId = windowId ?? currentTab.windowId ?? tabsSnapshot.currentWindowId ?? null;
  const currentTabId = currentTab.id ?? tabsSnapshot.currentTabId ?? null;
  const recentTabs =
    targetWindowId === null
      ? []
      : tabsSnapshot.tabs
          .filter((tab) => tab.windowId === targetWindowId)
          .sort(
            (a, b) =>
              Number(b.id === currentTabId) - Number(a.id === currentTabId) ||
              Number(b.active) - Number(a.active) ||
              (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
          )
          .slice(0, 5);

  const previews = await getTabPreviews(recentTabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))).catch(
    () => ({}) as Record<number, string>,
  );

  return {
    tabs: recentTabs.map((tab) => ({
      ...tab,
      previewDataUrl: tab.id === undefined ? undefined : previews[tab.id],
    })),
    currentTabId,
    windowId: targetWindowId,
    startAtCurrent: targetWindowId !== null && tabSwitcherNativeHopWindows.has(targetWindowId),
  };
};

const openOverlay = async (
  tab: chrome.tabs.Tab,
  mode: 'commands' | 'tabs',
  autoSwitchOnRelease = false,
  openedAt = Date.now(),
  releaseKey: TabSwitcherReleaseKey | null = null,
  alreadyClosedOverlay = false,
): Promise<void> => {
  const tabId = tab.id;

  if (tabId === undefined) {
    throw new Error('Cannot open the overlay without an active tab.');
  }

  if (mode === 'tabs' && !alreadyClosedOverlay) {
    const alreadyOpen = tab.windowId !== undefined && tabSwitcherOpenWindows.has(tab.windowId);

    if (!alreadyOpen) {
      await chrome.tabs.sendMessage(tabId, { action: 'overlay:close', switching: true }).catch(() => undefined);
    }
  }

  // Prefer a cached snapshot only when present; otherwise listTabs retries until stable.
  const [, tabsSnapshot] = await Promise.all([
    chrome.action.setPopup({ tabId, popup: '' }),
    readPaletteTabsSnapshot().then((cached) => cached ?? listTabs()),
  ]);

  const switcherSnapshot =
    mode === 'tabs' ? await buildTabSwitcherSnapshot(tabsSnapshot, tab, tab.windowId) : undefined;
  const request = {
    action: 'overlay:open',
    mode,
    autoSwitchOnRelease,
    openedAt,
    releaseKey,
    tabsSnapshot: mode === 'commands' ? tabsSnapshot : undefined,
    switcherSnapshot,
  };

  try {
    const response = (await chrome.tabs.sendMessage(tabId, request)) as { success?: boolean } | undefined;

    if (response?.success) {
      void overlayTabRegistry.register(tabId).catch(() => undefined);
      return;
    }
  } catch {
    // The page does not have an initialized surface yet.
  }

  if (!alreadyClosedOverlay) {
    await chrome.tabs.sendMessage(tabId, { action: 'overlay:close', switching: true }).catch(() => undefined);
  }

  const script = artifacts.contentSurfaces[mode].file;
  await chrome.scripting.executeScript({ target: { tabId }, files: [script] });
  const response = (await chrome.tabs.sendMessage(tabId, request)) as { success?: boolean } | undefined;

  if (!response?.success) {
    throw new Error('The page overlay could not be opened.');
  }

  void overlayTabRegistry.register(tabId).catch(() => undefined);
};

const getLiveTabSwitcherSurface = async (tabId: number, windowId: number): Promise<'overlay' | 'popup' | null> => {
  let rememberedSurface = tabSwitcherSurfaceByWindow.get(windowId);

  if (!rememberedSurface) {
    const storageKey = `tabSwitcher:${windowId}`;
    const stored: Record<string, unknown> = await chrome.storage.session.get(storageKey).catch(() => ({}));
    const persisted = stored[storageKey];

    if (persisted === 'overlay' || persisted === 'popup') {
      rememberedSurface = persisted;
      tabSwitcherSurfaceByWindow.set(windowId, persisted);
      tabSwitcherOpenWindows.add(windowId);
    }
  }

  if (rememberedSurface === 'popup' || tabSwitcherOpenWindows.has(windowId)) {
    try {
      const popupContexts = await chrome.runtime.getContexts({
        contextTypes: ['POPUP'],
        documentUrls: [chrome.runtime.getURL(popupPath)],
        windowIds: [windowId],
      });

      if (popupContexts.length) {
        tabSwitcherOpenWindows.add(windowId);
        tabSwitcherSurfaceByWindow.set(windowId, 'popup');
        return 'popup';
      }
    } catch {
      // The active-tab message below remains the authority for an injected overlay.
    }

    const popupTabs = await chrome.tabs.query({ windowId }).catch(() => []);

    if (popupTabs.some((candidate) => candidate.url?.startsWith(chrome.runtime.getURL(popupPath)))) {
      tabSwitcherOpenWindows.add(windowId);
      tabSwitcherSurfaceByWindow.set(windowId, 'popup');
      return 'popup';
    }
  }

  if (rememberedSurface !== 'overlay') {
    if (rememberedSurface === 'popup') {
      tabSwitcherOpenWindows.delete(windowId);
      tabSwitcherSurfaceByWindow.delete(windowId);
      await chrome.storage.session.remove(`tabSwitcher:${windowId}`).catch(() => undefined);
    }

    return null;
  }

  const status = (await chrome.tabs.sendMessage(tabId, { action: 'tabs:switcher-status' }).catch(() => undefined)) as
    { open?: boolean } | undefined;

  if (status?.open) {
    tabSwitcherOpenWindows.add(windowId);
    tabSwitcherSurfaceByWindow.set(windowId, 'overlay');
    return 'overlay';
  }

  tabSwitcherOpenWindows.delete(windowId);
  tabSwitcherSurfaceByWindow.delete(windowId);
  await chrome.storage.session.remove(`tabSwitcher:${windowId}`).catch(() => undefined);
  return null;
};

const cycleTabSwitcher = async (
  tabId: number,
  windowId: number,
  surface: 'overlay' | 'popup',
  cycles = 1,
): Promise<void> => {
  const message = { action: 'ui:tabs-cycle', windowId, cycles };

  if (surface === 'overlay') {
    await chrome.tabs.sendMessage(tabId, message).catch(() => undefined);
  } else {
    await chrome.runtime.sendMessage(message).catch(() => undefined);
  }
};

const rememberTabSwitcher = async (
  windowId: number,
  surface: 'overlay' | 'popup',
): Promise<{ pendingCycles: number; startAtCurrent: boolean }> => {
  tabSwitcherOpenWindows.add(windowId);
  tabSwitcherSurfaceByWindow.set(windowId, surface);
  const opening = tabSwitcherOpeningWindows.get(windowId);
  tabSwitcherOpeningWindows.delete(windowId);
  const startAtCurrent = tabSwitcherNativeHopWindows.delete(windowId);
  await chrome.storage.session.set({ [`tabSwitcher:${windowId}`]: surface });
  return { pendingCycles: opening?.pendingCycles ?? 0, startAtCurrent };
};

const clearTabSwitcher = async (windowId: number): Promise<void> => {
  tabSwitcherNativeHopWindows.delete(windowId);
  tabSwitcherOpenWindows.delete(windowId);
  tabSwitcherSurfaceByWindow.delete(windowId);
  tabSwitcherOpeningWindows.delete(windowId);
  await chrome.storage.session.remove(`tabSwitcher:${windowId}`);
};

const installTabSwitcherReleaseMonitor = (tabId: number): Promise<void> => {
  return chrome.scripting
    .executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: installTabSwitcherKeyReleaseMonitorInPage,
    })
    .then(() => undefined)
    .catch(() => undefined);
};

const getConfiguredTabSwitcherReleaseKey = async (): Promise<TabSwitcherReleaseKey | null> => {
  try {
    const commands = await chrome.commands.getAll();
    const shortcut = commands.find((command) => command.name === 'open-tab-switcher')?.shortcut;
    return getTabSwitcherReleaseKeyFromShortcut(shortcut);
  } catch {
    return null;
  }
};

const switchToPreviousTab = async (current: chrome.tabs.Tab): Promise<boolean> => {
  if (current.id === undefined || current.windowId === undefined) {
    return false;
  }

  const tabs = await chrome.tabs.query({ windowId: current.windowId });
  const previous = selectPreviousTab(tabs, current.id);

  if (previous?.id === undefined) {
    return false;
  }

  await chrome.tabs.update(previous.id, { active: true });
  return true;
};

// The overlay cannot run on native pages, so the switcher opens on the most recent injectable tab in the window.
const switchToOverlayTab = async (
  current: chrome.tabs.Tab,
  openedAt: number,
  rejectQueuedTabSwitcherLaunch: boolean,
  excludedTabIds?: Set<number>,
): Promise<boolean> => {
  const { id: currentId, windowId } = current;
  const isRootHop = excludedTabIds === undefined;

  if (currentId === undefined || windowId === undefined || (isRootHop && tabSwitcherNativeHopWindows.has(windowId))) {
    return false;
  }

  const excluded = excludedTabIds ?? new Set<number>();
  excluded.add(currentId);

  const tabs = await chrome.tabs.query({ windowId });
  const fallbackTab = isRootHop ? selectPreviousTab(tabs, currentId) : undefined;
  const candidates = tabs
    .filter((tab) => tab.id !== undefined && !excluded.has(tab.id) && isOverlayPage(tab.url) && !tab.discarded)
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));

  if (!candidates.length) {
    if (!isRootHop || fallbackTab?.id === undefined) {
      return false;
    }

    await chrome.tabs.update(fallbackTab.id, { active: true });
    return true;
  }

  if (isRootHop) {
    tabSwitcherNativeHopWindows.add(windowId);
  }

  for (const host of candidates) {
    const hostId = host.id;

    if (hostId === undefined) {
      continue;
    }

    excluded.add(hostId);

    try {
      await chrome.tabs.update(hostId, { active: true });
    } catch {
      continue;
    }

    try {
      if (await openCommandCenter('tabs', hostId, true, undefined, openedAt, rejectQueuedTabSwitcherLaunch)) {
        return true;
      }
    } catch {
      // Try the next eligible tab if opening the overlay on this host fails.
    }
  }

  if (isRootHop) {
    tabSwitcherNativeHopWindows.delete(windowId);

    if (fallbackTab?.id !== undefined) {
      try {
        await chrome.tabs.update(fallbackTab.id, { active: true });
        return true;
      } catch {
        return switchToPreviousTab(current);
      }
    }
  }

  return false;
};

const openCommandCenter = async (
  mode: 'commands' | 'tabs',
  requestedTabId?: number,
  fromShortcut = false,
  shortcutTab?: chrome.tabs.Tab,
  startedAtOverride?: number,
  rejectQueuedTabSwitcherLaunch = false,
): Promise<boolean> => {
  const openedAt = Number.isFinite(startedAtOverride) ? Number(startedAtOverride) : Date.now();
  let openingWindowId: number | undefined;
  let openingLaunch: { tabId: number; pendingCycles: number; startedAt: number } | undefined;
  let releaseKey: TabSwitcherReleaseKey | null = null;

  try {
    const tab =
      shortcutTab ?? (requestedTabId === undefined ? await getActiveTab() : await chrome.tabs.get(requestedTabId));

    if (tab?.id === undefined) {
      return false;
    }

    // The Tab Switcher only runs on pages where the isolated overlay can be injected.
    // Native Chrome pages continue to use the extension action popup for Command Mode.
    // On other pages, the Tab Switcher shortcut switches to the previous injectable tab and opens the switcher there.
    if (mode === 'tabs' && !isOverlayPage(tab.url)) {
      return fromShortcut ? await switchToOverlayTab(tab, openedAt, rejectQueuedTabSwitcherLaunch) : false;
    }

    const windowId = tab.windowId;
    const switcherTracked =
      windowId !== undefined &&
      (tabSwitcherOpenWindows.has(windowId) ||
        tabSwitcherSurfaceByWindow.has(windowId) ||
        tabSwitcherOpeningWindows.has(windowId));

    if (mode === 'commands' && windowId !== undefined && switcherTracked) {
      await clearTabSwitcher(windowId);
      await chrome.tabs.sendMessage(tab.id, { action: 'overlay:close', switching: true }).catch(() => undefined);
    }

    if (mode === 'tabs' && windowId !== undefined) {
      openingWindowId = windowId;
      const opening = tabSwitcherOpeningWindows.get(windowId);

      if (opening && Date.now() - opening.startedAt < TAB_SWITCHER_OPENING_TIMEOUT_MS) {
        if (rejectQueuedTabSwitcherLaunch) {
          return false;
        }
        opening.pendingCycles++;
        return true;
      }

      const launch = { tabId: tab.id, pendingCycles: 0, startedAt: Date.now() };
      openingLaunch = launch;
      tabSwitcherOpeningWindows.set(windowId, launch);

      // Install the tiny release listener before the heavier Tab Switcher bundle.
      // Register the opening lock first so a rapid second press queues a cycle instead of racing.
      if (fromShortcut) {
        const [, resolvedReleaseKey] = await Promise.all([
          installTabSwitcherReleaseMonitor(tab.id),
          getConfiguredTabSwitcherReleaseKey(),
        ]);
        releaseKey = resolvedReleaseKey;

        if (tabSwitcherOpeningWindows.get(windowId) !== launch) {
          return false;
        }
      }

      const liveSurface = await getLiveTabSwitcherSurface(tab.id, windowId);

      if (tabSwitcherOpeningWindows.get(windowId) !== launch) {
        return false;
      }

      if (liveSurface) {
        const pendingCycles = launch.pendingCycles;
        tabSwitcherOpeningWindows.delete(windowId);
        tabSwitcherNativeHopWindows.delete(windowId);
        if (rejectQueuedTabSwitcherLaunch) {
          if (pendingCycles) {
            await cycleTabSwitcher(tab.id, windowId, liveSurface, pendingCycles);
          }
          return false;
        }
        await cycleTabSwitcher(tab.id, windowId, liveSurface, pendingCycles + 1);
        return true;
      }

      if (fromShortcut) {
        const closeResponse = (await chrome.tabs
          .sendMessage(tab.id, { action: 'overlay:close', switching: true })
          .catch(() => undefined)) as { wasOpen?: boolean } | undefined;

        if (tabSwitcherOpeningWindows.get(windowId) !== launch) {
          return false;
        }

        // Command Mode already captured a clean frame before it became visible.
        // Avoid replacing it with a frame captured during the overlay's compositor close.
        if (!closeResponse?.wasOpen) {
          void captureTabPreview(tab.id, windowId, tab.url, { allowWhileOpening: true }).catch(() => undefined);
        }
      }
    }

    if (mode === 'commands' && windowId !== undefined && isCapturablePage(tab.url)) {
      const overlayState = (await chrome.tabs
        .sendMessage(tab.id, { action: 'overlay:surface-status' })
        .catch(() => undefined)) as { open?: boolean } | undefined;

      if (!overlayState?.open) {
        // Cache only after an explicit launch; the capture stays off the UI startup path.
        void captureTabPreview(tab.id, windowId, tab.url).catch(() => undefined);
      }
    }

    if (isOverlayPage(tab.url)) {
      try {
        await openOverlay(
          tab,
          mode,
          fromShortcut && mode === 'tabs',
          openedAt,
          releaseKey,
          mode === 'tabs' && fromShortcut && windowId !== undefined,
        );
        return true;
      } catch {
        // Tab Switcher never falls back to the narrow action popup.
        // If injection fails on an http(s) tab (for example a fast tap during reload or a restricted error page),
        // hop to another injectable tab or switch to the previous tab instead.
        if (mode === 'tabs') {
          if (openingWindowId !== undefined && tabSwitcherOpeningWindows.get(openingWindowId) === openingLaunch) {
            tabSwitcherOpeningWindows.delete(openingWindowId);
          }

          if (fromShortcut && windowId !== undefined && !tabSwitcherNativeHopWindows.has(windowId)) {
            return await switchToOverlayTab(tab, openedAt, rejectQueuedTabSwitcherLaunch);
          }

          return false;
        }
      }
    }

    if (mode === 'tabs') {
      return false;
    }

    await openPopup(tab.id, mode, false, openedAt, releaseKey);
    return true;
  } catch (error) {
    if (
      mode === 'tabs' &&
      openingWindowId !== undefined &&
      tabSwitcherOpeningWindows.get(openingWindowId) === openingLaunch
    ) {
      tabSwitcherOpeningWindows.delete(openingWindowId);
    }

    console.error('Could not open the command surface.', error);
    return false;
  }
};

const isCapturablePage = (url?: string): boolean => {
  return Boolean(url && /^https?:\/\//i.test(url));
};

const clearScheduledTabPreviewCapture = (windowId: number): void => {
  const timer = tabPreviewCaptureTimers.get(windowId);

  if (timer) {
    clearTimeout(timer);
    tabPreviewCaptureTimers.delete(windowId);
  }
};

const scheduleTabPreviewCapture = (tabId: number, windowId: number, expectedUrl?: string, delayMs = 80): void => {
  if (
    tabSwitcherOpenWindows.has(windowId) ||
    tabSwitcherOpeningWindows.has(windowId) ||
    tabSwitcherNativeHopWindows.has(windowId)
  ) {
    return;
  }

  clearScheduledTabPreviewCapture(windowId);

  const timer = setTimeout(() => {
    tabPreviewCaptureTimers.delete(windowId);
    void captureTabPreview(tabId, windowId, expectedUrl).catch(() => undefined);
  }, delayMs);

  tabPreviewCaptureTimers.set(windowId, timer);
};

const removeTabPreview = async (tabId: number): Promise<void> => {
  await tabPreviewCache.remove(tabId);
};

const resizeTabPreview = async (dataUrl: string): Promise<string> => {
  if (
    typeof OffscreenCanvas === 'undefined' ||
    typeof createImageBitmap !== 'function' ||
    typeof FileReader === 'undefined'
  ) {
    return dataUrl;
  }

  try {
    const response = await fetch(dataUrl);
    const sourceBlob = await response.blob();
    const bitmap = await createImageBitmap(sourceBlob);

    try {
      const scale = Math.min(1, TAB_PREVIEW_MAX_WIDTH / Math.max(1, bitmap.width));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');

      if (!context) {
        return dataUrl;
      }

      context.drawImage(bitmap, 0, 0, width, height);
      const resizedBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: TAB_PREVIEW_JPEG_QUALITY });

      return await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : dataUrl);
        reader.onerror = () => resolve(dataUrl);
        reader.readAsDataURL(resizedBlob);
      });
    } finally {
      bitmap.close();
    }
  } catch {
    return dataUrl;
  }
};

const captureTabPreview = async (
  tabId: number,
  windowId: number,
  expectedUrl?: string,
  options?: { allowWhileOpening?: boolean },
): Promise<void> => {
  if (
    tabSwitcherOpenWindows.has(windowId) ||
    (!options?.allowWhileOpening &&
      (tabSwitcherOpeningWindows.has(windowId) || tabSwitcherNativeHopWindows.has(windowId)))
  ) {
    return;
  }

  if (typeof chrome.tabs.captureVisibleTab !== 'function') {
    return;
  }

  const previewGeneration = tabPreviewCache.captureGeneration();
  const [activeTab] = await chrome.tabs.query({ active: true, windowId });
  const url = activeTab?.url;

  if (
    activeTab?.id !== tabId ||
    activeTab.status === 'loading' ||
    !url ||
    !isCapturablePage(url) ||
    (expectedUrl && url !== expectedUrl)
  ) {
    return;
  }

  const now = Date.now();
  const elapsed = now - (tabPreviewCaptureAt.get(windowId) ?? 0);

  if (elapsed < 650) {
    // Defer instead of dropping so a load-complete or activation capture after a recent one still runs.
    scheduleTabPreviewCapture(tabId, windowId, url, 650 - elapsed + 20);
    return;
  }

  tabPreviewCaptureAt.set(windowId, now);

  const rawDataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 40 }).catch(() => null);

  if (!rawDataUrl) {
    return;
  }

  const dataUrl = await resizeTabPreview(rawDataUrl);
  const [stillActive] = await chrome.tabs.query({ active: true, windowId });

  if (stillActive?.id !== tabId || stillActive.url !== url || tabSwitcherOpenWindows.has(windowId)) {
    return;
  }

  await tabPreviewCache.save(
    tabId,
    { url, dataUrl, capturedAt: Date.now() } satisfies TabPreviewRecord,
    previewGeneration,
  );
};

const listRecentTabs = async (): Promise<Array<SplitAwareTab & { customName?: string; windowTitle?: string }>> => {
  const current = await getActiveTab();

  if (current?.windowId === undefined) {
    return [];
  }

  const { tabs } = await listTabs();
  return tabs
    .filter((tab) => tab.windowId === current.windowId)
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
    .slice(0, 5);
};

const getTabPreviews = async (tabIds: number[]): Promise<Record<number, string>> => {
  const ids = [...new Set(tabIds)].filter(Number.isFinite).slice(0, 5);

  if (!ids.length) {
    return {};
  }

  const keys = ids.map((id) => `${TAB_PREVIEW_PREFIX}${id}`);
  const records = await chrome.storage.session.get(keys);
  const previews: Record<number, string> = {};
  ids.forEach((id) => {
    const record = records[`${TAB_PREVIEW_PREFIX}${id}`] as TabPreviewRecord | undefined;

    if (record?.dataUrl && record.url) {
      previews[id] = record.dataUrl;
    }
  });

  return previews;
};

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) {
    void openCommandCenter('commands', tab.id);
  }
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  void configureActionForTab(tabId).catch(() => undefined);
  broadcastTabChanges();

  if (windowId !== undefined) {
    scheduleTabPreviewCapture(tabId, windowId);
  }
});

chrome.tabs.onCreated.addListener(broadcastTabChanges);
chrome.tabs.onMoved.addListener(broadcastTabChanges);
chrome.tabs.onAttached.addListener(broadcastTabChanges);
chrome.tabs.onDetached.addListener(broadcastTabChanges);
chrome.tabs.onRemoved.addListener((tabId) => {
  broadcastTabChanges();
  void overlayTabRegistry.unregister(tabId).catch(() => undefined);
  void removeTabPreview(tabId).catch(() => undefined);

  for (const [windowId, opening] of tabSwitcherOpeningWindows) {
    if (opening.tabId === tabId) {
      tabSwitcherOpeningWindows.delete(windowId);
    }
  }
});

chrome.windows.onRemoved?.addListener((windowId) => {
  void clearTabSwitcher(windowId).catch(() => undefined);
  clearScheduledTabPreviewCapture(windowId);
  tabPreviewCaptureAt.delete(windowId);
});
chrome.windows.onFocusChanged?.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    return;
  }

  // Focused window drives currentTabId in the warm snapshot.
  broadcastTabChanges();
});
chrome.tabs.onUpdated.addListener((_tabId, changes) => {
  if (
    changes.url !== undefined ||
    changes.title !== undefined ||
    changes.favIconUrl !== undefined ||
    changes.pinned !== undefined ||
    changes.groupId !== undefined ||
    changes.mutedInfo !== undefined ||
    changes.audible !== undefined
  ) {
    broadcastTabChanges();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  if (changes.url) {
    void removeTabPreview(tabId).catch(() => undefined);
  }

  if (changes.status === 'complete' && tab.active && tab.windowId !== undefined && isCapturablePage(tab.url)) {
    scheduleTabPreviewCapture(tabId, tab.windowId, tab.url, 150);
  }
});

chrome.tabGroups?.onCreated?.addListener(broadcastTabChanges);
chrome.tabGroups?.onUpdated?.addListener(broadcastTabChanges);
chrome.tabGroups?.onRemoved?.addListener(broadcastTabChanges);
chrome.permissions.onAdded.addListener(broadcastPermissionChanges);
chrome.permissions.onRemoved.addListener(broadcastPermissionChanges);

chrome.runtime.onInstalled.addListener(() => {
  void configureActionForOpenTabs().catch(() => undefined);
});
chrome.runtime.onStartup.addListener(() => {
  void configureActionForOpenTabs().catch(() => undefined);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-command-palette') {
    void openCommandCenter('commands', undefined, true, tab);
  }

  if (command === 'open-tab-switcher') {
    void openCommandCenter('tabs', undefined, true, tab);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void handleClosedTabName(tabId).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    void configureActionForTab(tabId, tab.url).catch(() => undefined);
  }

  void handleUpdatedTabName(tabId, changeInfo).catch(() => undefined);
});

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id !== undefined) {
    void configureActionForTab(tab.id, tab.url).catch(() => undefined);
  }

  void handleCreatedTabName().catch(() => undefined);
});

chrome.runtime.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
  if (
    activationBenchmarkMode &&
    typeof rawMessage === 'object' &&
    rawMessage !== null &&
    'action' in rawMessage &&
    rawMessage.action === 'benchmark:warmup'
  ) {
    if (!isBenchmarkFixtureSender(sender)) {
      sendResponse({ success: false, error: 'Benchmark warmup requires the top-level local fixture page.' });
      return false;
    }

    sendResponse({ success: true });
    return false;
  }

  if (
    activationBenchmarkMode &&
    typeof rawMessage === 'object' &&
    rawMessage !== null &&
    'action' in rawMessage &&
    rawMessage.action === 'benchmark:fixture-layout'
  ) {
    const layout = 'layout' in rawMessage ? rawMessage.layout : undefined;
    const sourceTabId = sender.tab?.id;

    if (
      !isBenchmarkFixtureSender(sender) ||
      !Number.isInteger(sourceTabId) ||
      (layout !== 'single' && layout !== 'four' && layout !== 'hundred' && layout !== 'cleanup')
    ) {
      sendResponse({ success: false, error: 'Fixture layout requires the top-level local benchmark page.' });
      return false;
    }

    if (activationBenchmarkLayoutInFlight) {
      sendResponse({ success: false, error: 'A fixture layout operation is already in progress.' });
      return false;
    }
    activationBenchmarkLayoutInFlight = true;

    void (async () => {
      const sourceTab = await chrome.tabs.get(Number(sourceTabId));
      const mainWindowId = sourceTab.windowId;
      if (mainWindowId === undefined) {
        throw new Error('Fixture tab has no normal window.');
      }
      const allTabs = await chrome.tabs.query({});
      let fixtureTabs = allTabs.filter((tab) => {
        try {
          const tabUrl = tab.url ? new URL(tab.url) : undefined;
          return tabUrl?.origin === activationBenchmarkOrigin && tabUrl.pathname === '/fixture';
        } catch {
          return false;
        }
      });
      const fixtureIndex = (tab: chrome.tabs.Tab): number | undefined => {
        try {
          const tabUrl = tab.url ? new URL(tab.url) : undefined;
          const value = tabUrl?.searchParams.get('tab');
          return value !== null && value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
        } catch {
          return undefined;
        }
      };
      const activeFixtureTabId = Number(sourceTabId);
      const expectedCount = layout === 'hundred' ? 100 : layout === 'cleanup' ? 0 : 1000;
      const activeFixtureIndex = fixtureIndex(sourceTab);
      const otherFixtureIndices: number[] = [];
      for (let index = 0; otherFixtureIndices.length < expectedCount - 1; index += 1) {
        if (index !== activeFixtureIndex) {
          otherFixtureIndices.push(index);
        }
      }

      if (layout !== 'cleanup') {
        const targetIndices = new Set(otherFixtureIndices);
        const existingFixtureIndices = new Set(
          fixtureTabs.flatMap((tab) => {
            const index = fixtureIndex(tab);
            return tab.id !== activeFixtureTabId && index !== undefined && targetIndices.has(index) ? [index] : [];
          }),
        );
        const missingFixtureIndices = otherFixtureIndices.filter((index) => !existingFixtureIndices.has(index));
        for (let index = 0; index < missingFixtureIndices.length; index += 50) {
          const batch = missingFixtureIndices.slice(index, index + 50);
          await Promise.all(
            batch.map((tabIndex) =>
              chrome.tabs.create({
                windowId: mainWindowId,
                active: false,
                url: `${activationBenchmarkOrigin}/fixture?tab=${String(tabIndex).padStart(4, '0')}&cell=fixture`,
              }),
            ),
          );
        }
        for (let attempt = 0; attempt < 100; attempt += 1) {
          fixtureTabs = (await chrome.tabs.query({})).filter((tab) => {
            try {
              const tabUrl = tab.url ? new URL(tab.url) : undefined;
              return tabUrl?.origin === activationBenchmarkOrigin && tabUrl.pathname === '/fixture';
            } catch {
              return false;
            }
          });
          const availableFixtureIndices = new Set(fixtureTabs.map(fixtureIndex).filter(Number.isInteger));
          if (otherFixtureIndices.every((index) => availableFixtureIndices.has(index))) {
            break;
          }
          if (attempt === 99) {
            const missing = otherFixtureIndices.filter((index) => !availableFixtureIndices.has(index));
            throw new Error(
              `Timed out waiting for ${missing.length} fixture tabs: ${missing.slice(0, 10).join(', ')}.`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }

      if (layout === 'cleanup') {
        const removeIds = fixtureTabs.flatMap((tab) =>
          tab.id !== undefined && tab.id !== activeFixtureTabId ? [tab.id] : [],
        );
        for (let index = 0; index < removeIds.length; index += 250) {
          await chrome.tabs.remove(removeIds.slice(index, index + 250));
        }

        const closedFixtureWindows = await closeActivationBenchmarkFixtureWindows(mainWindowId);

        sendResponse({
          success: true,
          layout,
          mainWindowId,
          sourceTabId,
          removed: removeIds.length,
          closedFixtureWindows,
        });
        return;
      }

      if (layout === 'single' || layout === 'hundred') {
        const targetIndices = new Set(otherFixtureIndices);
        const tabsByFixtureIndex = new Map<number, chrome.tabs.Tab>();
        fixtureTabs.forEach((tab) => {
          const index = fixtureIndex(tab);
          if (
            tab.id !== undefined &&
            tab.id !== activeFixtureTabId &&
            index !== undefined &&
            targetIndices.has(index) &&
            !tabsByFixtureIndex.has(index)
          ) {
            tabsByFixtureIndex.set(index, tab);
          }
        });
        const selectedTabs = [sourceTab, ...otherFixtureIndices.map((index) => tabsByFixtureIndex.get(index))].filter(
          (tab): tab is chrome.tabs.Tab => tab?.id !== undefined,
        );
        if (selectedTabs.length !== expectedCount) {
          throw new Error(`Expected ${expectedCount} single-window fixture tabs; selected ${selectedTabs.length}.`);
        }
        const keep = new Set(selectedTabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id])));

        const moveIds = selectedTabs.flatMap((tab) =>
          tab.id !== undefined && tab.windowId !== mainWindowId ? [tab.id] : [],
        );
        for (let index = 0; index < moveIds.length; index += 250) {
          await chrome.tabs.move(moveIds.slice(index, index + 250), { windowId: mainWindowId, index: -1 });
        }

        const removeIds = fixtureTabs.flatMap((tab) => (tab.id !== undefined && !keep.has(tab.id) ? [tab.id] : []));
        for (let index = 0; index < removeIds.length; index += 250) {
          await chrome.tabs.remove(removeIds.slice(index, index + 250));
        }

        const closedFixtureWindows = await closeActivationBenchmarkFixtureWindows(mainWindowId);
        const arrangedFixtureTabs = (await chrome.tabs.query({})).filter((tab) => {
          try {
            const tabUrl = tab.url ? new URL(tab.url) : undefined;
            return tabUrl?.origin === activationBenchmarkOrigin && tabUrl.pathname === '/fixture';
          } catch {
            return false;
          }
        });
        if (
          arrangedFixtureTabs.length !== expectedCount ||
          arrangedFixtureTabs.some((tab) => tab.windowId !== mainWindowId)
        ) {
          throw new Error(`Expected ${expectedCount} fixture tabs in one window; got ${arrangedFixtureTabs.length}.`);
        }

        sendResponse({
          success: true,
          layout,
          mainWindowId,
          kept: keep.size,
          removed: removeIds.length,
          closedFixtureWindows,
        });
        return;
      }

      const targetIndices = new Set(otherFixtureIndices);
      const tabsByFixtureIndex = new Map<number, chrome.tabs.Tab>();
      fixtureTabs.forEach((tab) => {
        const index = fixtureIndex(tab);
        if (
          tab.id !== undefined &&
          tab.id !== activeFixtureTabId &&
          index !== undefined &&
          targetIndices.has(index) &&
          !tabsByFixtureIndex.has(index)
        ) {
          tabsByFixtureIndex.set(index, tab);
        }
      });
      const selectedTabs = [sourceTab, ...otherFixtureIndices.map((index) => tabsByFixtureIndex.get(index))].filter(
        (tab): tab is chrome.tabs.Tab => tab?.id !== undefined,
      );
      if (selectedTabs.length !== 1000) {
        throw new Error(`Expected 1,000 four-window fixture tabs; selected ${selectedTabs.length}.`);
      }
      const mainTabs = selectedTabs.slice(0, 250);
      const movable = selectedTabs.slice(250);
      const keepInMain = new Set(mainTabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id])));
      if (keepInMain.size !== 250 || movable.length !== 750) {
        throw new Error(
          `Expected 250 main-window tabs and 750 movable tabs; got ${keepInMain.size} and ${movable.length}.`,
        );
      }

      const mainTabIdsToMove = mainTabs.flatMap((tab) =>
        tab.id !== undefined && tab.windowId !== mainWindowId ? [tab.id] : [],
      );
      for (let index = 0; index < mainTabIdsToMove.length; index += 250) {
        await chrome.tabs.move(mainTabIdsToMove.slice(index, index + 250), { windowId: mainWindowId, index: -1 });
      }

      const targets: number[] = [];
      const initialTargetTabIds = new Set<number>();
      for (let index = 0; index < 3; index += 1) {
        const initialTab = await chrome.tabs.create({
          windowId: mainWindowId,
          active: false,
          url: 'about:blank',
        });
        const initialTabId = initialTab.id;
        if (initialTabId === undefined) {
          throw new Error('Chrome did not create an identifiable fixture placeholder tab.');
        }
        const fixtureWindow = await chrome.windows
          .create({ focused: false, tabId: initialTabId })
          .catch(async (error: unknown) => {
            await removeDisposableActivationBenchmarkPlaceholderTab(initialTabId);
            throw error;
          });
        if (!fixtureWindow || fixtureWindow.id === undefined) {
          await removeDisposableActivationBenchmarkPlaceholderTab(initialTabId);
          throw new Error('Chrome did not create a fixture window.');
        }
        targets.push(fixtureWindow.id);
        initialTargetTabIds.add(initialTabId);
        try {
          await rememberActivationBenchmarkFixtureWindow(fixtureWindow.id, [initialTabId]);
        } catch (error) {
          await removeDisposableActivationBenchmarkPlaceholderTab(initialTabId);
          throw error;
        }
      }

      for (let index = 0; index < targets.length; index += 1) {
        const targetWindowId = targets[index];
        if (targetWindowId === undefined) {
          throw new Error(`Fixture window ${index + 1} was not created.`);
        }
        const group = movable
          .slice(index * 250, (index + 1) * 250)
          .flatMap((tab) => (tab.id === undefined ? [] : [tab.id]));
        await chrome.tabs.move(group, { windowId: targetWindowId, index: -1 });
      }
      const emptyNewTabs = (
        await Promise.all(
          [...initialTargetTabIds].map(async (tabId) => {
            const tab = await chrome.tabs.get(tabId).catch(() => undefined);
            return tab && targets.includes(Number(tab.windowId)) && isDisposableActivationBenchmarkPlaceholderTab(tab)
              ? tabId
              : null;
          }),
        )
      ).filter((tabId): tabId is number => tabId !== null);
      if (emptyNewTabs.length) {
        await chrome.tabs.remove(emptyNewTabs);
      }

      const selectedIds = new Set(selectedTabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id])));
      const extraFixtureTabIds = fixtureTabs.flatMap((tab) =>
        tab.id !== undefined && !selectedIds.has(tab.id) ? [tab.id] : [],
      );
      for (let index = 0; index < extraFixtureTabIds.length; index += 250) {
        await chrome.tabs.remove(extraFixtureTabIds.slice(index, index + 250));
      }
      await closeActivationBenchmarkFixtureWindows(mainWindowId);

      const finalTabs = await chrome.tabs.query({});
      const arrangedFixtureTabs = finalTabs.filter((tab) => {
        try {
          const tabUrl = tab.url ? new URL(tab.url) : undefined;
          return tabUrl?.origin === activationBenchmarkOrigin && tabUrl.pathname === '/fixture';
        } catch {
          return false;
        }
      });
      const tabsByWindow = new Map<number, number>();
      arrangedFixtureTabs.forEach((tab) => {
        if (tab.windowId !== undefined) {
          tabsByWindow.set(tab.windowId, (tabsByWindow.get(tab.windowId) ?? 0) + 1);
        }
      });
      const fixtureCountsByTarget = [mainWindowId, ...targets].map((windowId) => [
        windowId,
        arrangedFixtureTabs.filter((tab) => tab.windowId === windowId).length,
      ]);
      const totalCountsByWindow = [mainWindowId, ...targets].map((windowId) => [
        windowId,
        finalTabs.filter((tab) => tab.windowId === windowId && !isActivationBenchmarkDiagnosticsTab(tab)).length,
      ]);
      if (
        arrangedFixtureTabs.length !== 1000 ||
        tabsByWindow.size !== 4 ||
        [...tabsByWindow.values()].some((count) => count !== 250) ||
        fixtureCountsByTarget.some(([, count]) => count !== 250) ||
        totalCountsByWindow.some(([, count]) => count !== 250)
      ) {
        throw new Error(
          `Expected four windows with 250 tabs and fixture tabs each; got ${JSON.stringify({ fixtureCounts: fixtureCountsByTarget, totalCounts: totalCountsByWindow })}.`,
        );
      }

      sendResponse({
        success: true,
        layout,
        mainWindowId,
        fixtureWindows: [mainWindowId, ...targets],
        keptInMain: 250,
        moved: movable.length,
      });
    })()
      .catch((error: unknown) => sendResponse({ success: false, error: normalizeError(error) }))
      .finally(() => {
        activationBenchmarkLayoutInFlight = false;
      });
    return true;
  }

  if (
    activationBenchmarkMode &&
    typeof rawMessage === 'object' &&
    rawMessage !== null &&
    'action' in rawMessage &&
    rawMessage.action === 'benchmark:activate'
  ) {
    const mode = 'mode' in rawMessage ? rawMessage.mode : undefined;
    const startedAt = 'startedAt' in rawMessage ? rawMessage.startedAt : undefined;
    const activationId = 'activationId' in rawMessage ? rawMessage.activationId : undefined;
    if (!isBenchmarkFixtureSender(sender) || (mode !== 'commands' && mode !== 'tabs')) {
      sendResponse({
        success: false,
        error: 'Benchmark activation requires the top-level local fixture content script.',
      });
      return false;
    }

    void (async () => {
      const tabId = Number(sender.tab?.id);
      const targetTab = await chrome.tabs.get(tabId);
      const targetUrl = targetTab.url ? new URL(targetTab.url) : undefined;
      if (!targetUrl || targetUrl.origin !== activationBenchmarkOrigin || targetUrl.pathname !== '/fixture') {
        sendResponse({ success: false, error: 'Benchmark activation requires the local fixture tab.' });
        return;
      }

      const activationStartedAt = Number.isFinite(startedAt) ? Number(startedAt) : Date.now();
      const opened = await openCommandCenter(mode, tabId, true, targetTab, activationStartedAt, true);
      sendResponse(
        opened
          ? { success: true, activationId }
          : { success: false, activationId, error: 'The command surface did not open.' },
      );
    })().catch((error: unknown) => sendResponse({ success: false, error: normalizeError(error) }));
    return true;
  }

  void handleRequest(rawMessage, sender)
    .then((data) => sendResponse(respond(data)))
    .catch((error: unknown) => sendResponse({ success: false, error: normalizeError(error) }));

  return true;
});

const handleRequest = async (
  rawMessage: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<BackgroundResult<BackgroundAction>> => {
  const message = validateRequest(rawMessage, sender, chrome.runtime.id);
  const action = message.action;

  // Rename/duplicate need session name state. Listing must stay fast so pinned tabs
  // can paint without waiting on strip-title reinjection or first-session reconcile.
  // Strip-title inject/clear stays unblocked so Chrome's tab title can update immediately.
  if (action === 'tabs:rename' || action === 'tabs:duplicate-active') {
    await tabNameSessionInitialization;
  }

  switch (action) {
    case 'ui:tabs-changed':
    case 'ui:tabs-cycle':
      return typedBackgroundResult(action, true);
    case 'shortcuts:list':
      return typedBackgroundResult(
        action,
        chrome.commands.getAll().then((commands) => commands.map(({ name, shortcut }) => ({ name, shortcut }))),
      );
    case 'permissions:get-all':
      return typedBackgroundResult(action, chrome.permissions.getAll());

    case 'permissions:contains': {
      const permissions = (
        Array.isArray(message.permissions) ? message.permissions : []
      ) as chrome.permissions.Permissions['permissions'];

      const origins = Array.isArray(message.origins) ? (message.origins as string[]) : [];
      return typedBackgroundResult(
        action,
        chrome.permissions.contains({
          permissions,
          origins,
        }),
      );
    }

    case 'permissions:open-request': {
      const permissions = (
        Array.isArray(message.permissions) ? message.permissions : []
      ) as chrome.permissions.Permissions['permissions'];

      const allowed = new Set(['bookmarks', 'history', 'tabGroups', 'sessions', 'clipboardWrite']);
      const requested = [...new Set((permissions ?? []).filter((permission) => allowed.has(permission)))];

      if (!requested.length) {
        return typedBackgroundResult(action, false);
      }

      const url = chrome.runtime.getURL(
        `${popupPath}?mode=permission-request&permissions=${encodeURIComponent(requested.join(','))}`,
      );

      await chrome.windows.create({ url, type: 'popup', width: 420, height: 300, focused: true });
      return typedBackgroundResult(action, true);
    }

    case 'browser:split-capabilities': {
      const tabsApi = chrome.tabs as typeof chrome.tabs & { createSplit?: unknown; unsplit?: unknown };
      return typedBackgroundResult(action, {
        create: typeof tabsApi.createSplit === 'function',
        unsplit: typeof tabsApi.unsplit === 'function',
      });
    }

    case 'tabs:current':
      return typedBackgroundResult(action, getActiveTab());
    case 'tabs:list':
      return typedBackgroundResult(action, listTabs());
    case 'tabs:recent':
      return typedBackgroundResult(action, listRecentTabs());
    case 'tabs:recent-previews':
      return typedBackgroundResult(action, getTabPreviews(message.tabIds));

    case 'tabs:switcher-shown': {
      const windowId = message.windowId ?? asPositiveInteger(sender.tab?.windowId);

      if (windowId === undefined) {
        return typedBackgroundResult(action, { pendingCycles: 0, startAtCurrent: false });
      }

      const surface = message.surface === 'popup' ? 'popup' : 'overlay';
      return typedBackgroundResult(action, await rememberTabSwitcher(windowId, surface));
    }

    case 'tabs:switcher-hidden': {
      const windowId = message.windowId ?? asPositiveInteger(sender.tab?.windowId);

      if (windowId !== undefined) {
        await clearTabSwitcher(windowId);
      }

      return typedBackgroundResult(action, true);
    }

    case 'popup:ready': {
      const windowId = message.windowId ?? asPositiveInteger(sender.tab?.windowId);

      if (windowId !== undefined && message.surface !== 'tabs') {
        await clearTabSwitcher(windowId);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:activate': {
      const sourceTabId = message.sourceTabId ?? asPositiveInteger(sender.tab?.id);
      return typedBackgroundResult(action, activateTab(message.tabId, sourceTabId ?? undefined));
    }

    case 'tabs:rename':
      return typedBackgroundResult(action, renameTab(message.tabId, message.name));

    case 'tabs:title-bfcache-check': {
      const tabId = asPositiveInteger(sender.tab?.id);

      if (tabId === undefined) {
        return typedBackgroundResult(action, { restore: true });
      }

      return typedBackgroundResult(action, getBfcacheTitleDecision(tabId));
    }
    case 'tabs:close':
      await chrome.tabs.remove(message.tabId);
      return typedBackgroundResult(action, true);

    case 'tabs:close-confirmed': {
      const anchorTabId = message.anchorTabId;
      const ids = message.tabIds;
      const anchor = await chrome.tabs.get(anchorTabId).catch(() => null);

      if (!anchor || anchor.windowId !== message.windowId) {
        throw new Error('Tabs changed. Cancel and review the tabs before closing.');
      }

      const tabs = (await chrome.tabs.query({ windowId: anchor.windowId })).filter(
        (tab) => !tab.url?.startsWith(ownExtensionUrlPrefix),
      );

      const currentIds = bulkCloseTabIds(tabs, anchor, message.closeAction);

      if (currentIds.length !== ids.length || currentIds.some((id) => !ids.includes(id))) {
        throw new Error('Tabs changed. Cancel and review the tabs before closing.');
      }

      await chrome.tabs.remove(currentIds);
      return typedBackgroundResult(action, true);
    }

    case 'tabs:close-active': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.remove(tab.id);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:close-others': {
      const tab = await getActiveTab();

      if (tab?.id) {
        const others = await chrome.tabs.query({ windowId: tab.windowId });
        const ids = others.filter((other) => other.id !== tab.id).flatMap((other) => (other.id ? [other.id] : []));

        if (ids.length) {
          await chrome.tabs.remove(ids);
        }
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:close-right': {
      const tab = await getActiveTab();

      if (tab?.id) {
        const tabs = await chrome.tabs.query({ windowId: tab.windowId });
        const ids = tabs.filter((other) => other.index > tab.index).flatMap((other) => (other.id ? [other.id] : []));

        if (ids.length) {
          await chrome.tabs.remove(ids);
        }
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:duplicate-active': {
      const tab = await getActiveTab();

      if (tab?.id) {
        // Serialize lookup, duplicate, and inheritance on the tab-name queue so
        // reconciliation cannot attach a closed strip name onto the new tab first.
        await duplicateTabWithName(tab.id);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:pin-active': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.update(tab.id, { pinned: !tab.pinned });
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:pin':
      await chrome.tabs.update(message.tabId, { pinned: message.pinned });
      return typedBackgroundResult(action, true);

    case 'tabs:mute-active': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.update(tab.id, { muted: !tab.mutedInfo?.muted });
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:mute':
      await chrome.tabs.update(message.tabId, { muted: message.muted });
      return typedBackgroundResult(action, true);

    case 'tabs:reload-active': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.reload(tab.id);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:hard-reload-active': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.reload(tab.id, { bypassCache: true });
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:back': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.goBack(tab.id);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:forward': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.goForward(tab.id);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:copy-url': {
      const tab = message.tabId === undefined ? await getActiveTab() : await chrome.tabs.get(message.tabId);
      return typedBackgroundResult(action, tab?.url ?? '');
    }

    case 'tabs:copy-title': {
      const tab = message.tabId === undefined ? await getActiveTab() : await chrome.tabs.get(message.tabId);
      return typedBackgroundResult(action, tab?.title ?? '');
    }

    case 'tabs:zoom-in':
      return typedBackgroundResult(action, setActiveTabZoom(action));

    case 'tabs:zoom-out':
      return typedBackgroundResult(action, setActiveTabZoom(action));

    case 'tabs:zoom-reset':
      return typedBackgroundResult(action, setActiveTabZoom(action));

    case 'tabs:move-active-new-window': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.windows.create({ tabId: tab.id, focused: true });
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:move-new-window':
      await chrome.windows.create({ tabId: message.tabId, focused: true });
      return typedBackgroundResult(action, true);

    case 'tabs:move': {
      const tabId = message.tabId;
      const windowId = message.windowId;
      await chrome.tabs.move(tabId, { windowId, index: -1 });
      await chrome.windows.update(windowId, { focused: true });
      await chrome.tabs.update(tabId, { active: true });
      return typedBackgroundResult(action, true);
    }

    case 'tabs:group': {
      const tabId = message.tabId;
      const groupId = message.groupId;
      await chrome.tabs.group({ tabIds: [tabId], groupId });
      return typedBackgroundResult(action, true);
    }

    case 'tabs:split-active':
      return typedBackgroundResult(action, createSplitWithActive(message.tabId));

    case 'tabs:unsplit-active': {
      const tabsApi = chrome.tabs as typeof chrome.tabs & { unsplit?: (splitViewId: number) => Promise<void> };

      if (!tabsApi.unsplit) {
        throw new Error('Native split view requires a newer version of Chrome.');
      }

      const tab = await getActiveTab();

      if (isTabInSplitView(tab)) {
        await tabsApi.unsplit(tab.splitViewId);
      }

      return typedBackgroundResult(action, true);
    }

    case 'tabs:new':
      await chrome.tabs.create({ url: 'chrome://newtab/' });
      return typedBackgroundResult(action, true);
    case 'windows:list':
      return typedBackgroundResult(action, chrome.windows.getAll({ windowTypes: ['normal'], populate: true }));
    case 'windows:new':
      await chrome.windows.create({ focused: true });
      return typedBackgroundResult(action, true);
    case 'windows:new-incognito':
      await chrome.windows.create({ incognito: true, focused: true });
      return typedBackgroundResult(action, true);

    case 'windows:minimize-active': {
      const tab = await getActiveTab();

      if (tab) {
        await chrome.windows.update(tab.windowId, { state: 'minimized' });
      }

      return typedBackgroundResult(action, true);
    }

    case 'windows:maximize-active': {
      const tab = await getActiveTab();

      if (tab) {
        await chrome.windows.update(tab.windowId, { state: 'maximized' });
      }

      return typedBackgroundResult(action, true);
    }

    case 'browser:open-url':
      await openUrl(message.url, sender.tab?.id);
      return typedBackgroundResult(action, true);

    case 'browser:open-saved-url': {
      const safeUrl = normalizeSavedNavigationUrl(message.url);

      if (!safeUrl) {
        throw new Error('This saved page uses an unsupported address.');
      }

      await closeOverlayBeforeNavigation(sender.tab?.id);
      await chrome.tabs.create({ url: safeUrl });
      return typedBackgroundResult(action, true);
    }

    case 'browser:open-history':
      await openUrl('chrome://history/');
      return typedBackgroundResult(action, true);

    case 'browser:open-bookmarks':
      await openUrl('chrome://bookmarks/');
      return typedBackgroundResult(action, true);

    case 'browser:open-downloads':
      await openUrl('chrome://downloads/');
      return typedBackgroundResult(action, true);

    case 'browser:open-extensions':
      await openUrl('chrome://extensions/');
      return typedBackgroundResult(action, true);

    case 'browser:open-shortcuts':
      await openUrl('chrome://extensions/shortcuts');
      return typedBackgroundResult(action, true);

    case 'browser:open-chrome-settings':
      await openUrl('chrome://settings/');
      return typedBackgroundResult(action, true);

    case 'browser:open-web-store':
      await openUrl('https://chromewebstore.google.com/');
      return typedBackgroundResult(action, true);

    case 'bookmarks:list':
      return typedBackgroundResult(action, chrome.bookmarks.getTree());

    case 'history:list':
      return typedBackgroundResult(
        action,
        chrome.history.search({
          text: '',
          startTime: Date.now() - 30 * 24 * 60 * 60 * 1000,
          maxResults: 500,
        }),
      );

    case 'sessions:restore':
      return typedBackgroundResult(action, chrome.sessions.restore());

    case 'groups:list':
      return typedBackgroundResult(action, chrome.tabGroups.query({}));

    case 'groups:create-current': {
      const tab = await getActiveTab();

      if (!tab?.id) {
        return typedBackgroundResult(action, false);
      }

      const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
      await chrome.tabGroups.update(groupId, {
        title: message.title.slice(0, 80),
        color: normalizeGroupColor(message.color),
      });

      return typedBackgroundResult(action, groupId);
    }

    case 'groups:create': {
      const tabId = message.tabId;
      const groupId = await chrome.tabs.group({ tabIds: [tabId] });
      await chrome.tabGroups.update(groupId, {
        title: message.title.slice(0, 80),
        color: normalizeGroupColor(message.color),
      });

      return typedBackgroundResult(action, groupId);
    }

    case 'groups:update': {
      const updates: chrome.tabGroups.UpdateProperties = {};

      if (typeof message.title === 'string') {
        updates.title = message.title.slice(0, 80);
      }

      if (message.color) {
        updates.color = normalizeGroupColor(message.color);
      }

      if (typeof message.collapsed === 'boolean') {
        updates.collapsed = message.collapsed;
      }

      return typedBackgroundResult(action, chrome.tabGroups.update(message.groupId, updates));
    }

    case 'groups:ungroup-current': {
      const tab = await getActiveTab();

      if (tab?.id) {
        await chrome.tabs.ungroup(tab.id);
      }

      return typedBackgroundResult(action, true);
    }

    case 'groups:close-current': {
      const tab = await getActiveTab();

      if (tab && tab.groupId !== TAB_GROUP_ID_NONE) {
        const tabs = await chrome.tabs.query({ groupId: tab.groupId });
        const ids = tabs.flatMap((item) => (item.id ? [item.id] : []));

        if (ids.length) {
          await chrome.tabs.remove(ids);
        }
      }

      return typedBackgroundResult(action, true);
    }

    default:
      return assertNever(action);
  }
};

const getActiveTab = async (): Promise<SplitAwareTab | null> => {
  const focused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);

  if (focused?.id === undefined) {
    return null;
  }

  const [tab] = await chrome.tabs.query({ active: true, windowId: focused.id });
  return (tab as SplitAwareTab | undefined) ?? null;
};

const setActiveTabZoom = async (action: string): Promise<boolean> => {
  const tab = await getActiveTab();

  if (!tab?.id) {
    return true;
  }

  if (action === 'tabs:zoom-reset') {
    await chrome.tabs.setZoom(tab.id, 0);
    return true;
  }

  const current = await chrome.tabs.getZoom(tab.id);
  const delta = action === 'tabs:zoom-in' ? 0.1 : -0.1;
  const next = Math.min(5, Math.max(0.25, Math.round((current + delta) * 100) / 100));

  await chrome.tabs.setZoom(tab.id, next);
  return true;
};

const listTabsOnce = async (): Promise<{ snapshot: PaletteTabsSnapshot; writeGeneration: number }> => {
  const writeGeneration = paletteSnapshotWriteGeneration;
  const [tabs, windows, names, focusedWindow] = await Promise.all([
    chrome.tabs.query({}),
    chrome.windows.getAll({ windowTypes: ['normal'] }),
    getTabNames(),
    chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined),
  ]);

  const focusedWindowId = focusedWindow?.id;
  // Capture current before filtering out Keybar pages so rename-current stays anchored.
  const focusedRaw =
    (typeof focusedWindowId === 'number'
      ? tabs.find((tab) => tab.active && tab.windowId === focusedWindowId)
      : undefined) ?? tabs.find((tab) => tab.active);
  const currentTabId = focusedRaw?.id ?? null;
  const currentWindowId = focusedRaw?.windowId ?? (typeof focusedWindowId === 'number' ? focusedWindowId : null);

  const windowTitles = new Map(
    windows.flatMap((window, index) => {
      if (window.id === undefined) {
        return [];
      }

      const active = tabs.find((tab) => tab.windowId === window.id && tab.active);
      const activeTitle = active?.title;
      return [[window.id, activeTitle ? `Window · ${activeTitle}` : `Window ${index + 1}`] as const];
    }),
  );

  const listed = tabs
    .filter(
      (tab) =>
        tab.id !== undefined &&
        tab.windowId !== chrome.windows.WINDOW_ID_NONE &&
        !(activationBenchmarkMode && isActivationBenchmarkDiagnosticsTab(tab)) &&
        !tab.url?.startsWith(ownExtensionUrlPrefix),
    )
    .map((tab) => {
      const saved = names[String(tab.id)];
      return {
        ...(tab as SplitAwareTab),
        customName: saved?.customName,
        originalTitle: saved?.originalTitle,
        windowTitle: windowTitles.get(tab.windowId) ?? 'Window',
      };
    })
    .sort(
      (a, b) =>
        Number(b.active && b.windowId === focusedWindowId) - Number(a.active && a.windowId === focusedWindowId) ||
        (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
    );

  return {
    writeGeneration,
    snapshot: {
      tabs: listed,
      currentTabId,
      currentWindowId,
    } satisfies PaletteTabsSnapshot,
  };
};

/** Returns a snapshot that survived invalidation, so overlay first paint cannot be stale mid-flight. */
const listTabs = async (): Promise<PaletteTabsSnapshot> => {
  let last: PaletteTabsSnapshot | null = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    const { snapshot, writeGeneration } = await listTabsOnce();
    last = snapshot;

    if (writeGeneration === paletteSnapshotWriteGeneration) {
      void chrome.storage.session.set({ [PALETTE_TABS_SNAPSHOT_KEY]: snapshot }).catch(() => undefined);
      return snapshot;
    }
  }

  return last!;
};

// Warm the overlay/popup snapshot after session name init so the first open is not empty.
void tabNameSessionInitialization.finally(() => {
  void listTabs().catch(() => undefined);
});

const activateTab = async (tabId: number, sourceTabId?: number): Promise<boolean> => {
  const tab = await chrome.tabs.get(tabId);

  if (tab.windowId !== undefined) {
    void clearTabSwitcher(tab.windowId).catch(() => undefined);
  }

  // Activate the destination first so releasing the shortcut switches immediately;
  // clean up the source overlay in parallel without blocking the tab switch.
  const closeSource =
    sourceTabId === undefined
      ? undefined
      : (async () => {
          const source = await chrome.tabs.get(sourceTabId).catch(() => undefined);

          if (source?.windowId !== undefined && source.windowId !== tab.windowId) {
            void clearTabSwitcher(source.windowId).catch(() => undefined);
          }

          await chrome.tabs
            .sendMessage(sourceTabId, { action: 'overlay:close', switching: true })
            .catch(() => undefined);
        })();

  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tabId, { active: true });
  void closeSource?.catch(() => undefined);
  return true;
};

const closeOverlayBeforeNavigation = async (sourceTabId?: number): Promise<void> => {
  if (sourceTabId === undefined) {
    return;
  }

  await chrome.tabs.sendMessage(sourceTabId, { action: 'overlay:close', switching: true }).catch(() => undefined);
};

const openUrl = async (url: string, sourceTabId?: number): Promise<void> => {
  const safeUrl = normalizeNavigationUrl(url);

  if (!safeUrl) {
    throw new Error('Only web addresses and supported Chrome pages can be opened.');
  }

  await closeOverlayBeforeNavigation(sourceTabId);
  await chrome.tabs.create({ url: safeUrl });
};

const createSplitWithActive = async (otherTabId: number): Promise<boolean> => {
  const tabsApi = chrome.tabs as typeof chrome.tabs & {
    createSplit?: (tabIds: [number, number]) => Promise<number>;
  };

  if (!tabsApi.createSplit) {
    throw new Error('Native split view requires a newer version of Chrome.');
  }

  const active = await getActiveTab();
  const other = (await chrome.tabs.get(otherTabId)) as SplitAwareTab;
  const activeId = active?.id;
  const otherId = other.id;

  if (
    !active ||
    activeId === undefined ||
    otherId === undefined ||
    activeId === otherId ||
    active.windowId !== other.windowId
  ) {
    throw new Error('Choose a different tab in the same window to create split view.');
  }

  if (isTabInSplitView(active) || isTabInSplitView(other)) {
    throw new Error('A tab in another Split View cannot be paired again.');
  }

  if (
    active.pinned !== other.pinned ||
    active.groupId !== other.groupId ||
    Math.abs(active.index - other.index) !== 1
  ) {
    throw new Error('Split view needs adjacent tabs with the same pin and group state.');
  }

  await tabsApi.createSplit([activeId, otherId]);
  return true;
};

const normalizeGroupColor = (value: unknown): chrome.tabGroups.Color => {
  const colors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  return colors.includes(String(value)) ? (String(value) as chrome.tabGroups.Color) : chrome.tabGroups.Color.BLUE;
};
