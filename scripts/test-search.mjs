import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const server = await createServer({
  configFile: path.join(projectRoot, 'vite.config.ts'),
  root: projectRoot,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
after(async () => server.close());

const manifest = JSON.parse(await readFile(path.join(projectRoot, 'src/manifest.json'), 'utf8'));
const artifacts = JSON.parse(await readFile(path.join(projectRoot, 'extension-artifacts.json'), 'utf8'));
const { searchItems, searchProviderItems } = await server.ssrLoadModule('/src/utils/fuzzySearch.ts');
const {
  createProviderSearchItem,
  findProviderQueryMatch,
  findSearchProvider,
  findSearchProviders,
  getSearchProviderSuggestions,
  normalizeSearchProviderSettings,
  detectProviderPrefixConflicts,
  isValidProviderTemplate,
  serializeSearchProviderSettings,
  parseProviderQuery,
  searchProviders,
} = await server.ssrLoadModule('/src/utils/searchProviders.ts');
const { ProviderGlyph } = await server.ssrLoadModule('/src/components/ProviderIcon/ProviderGlyph.tsx');
const { providerAccentStyle } = await server.ssrLoadModule('/src/components/ProviderIcon.tsx');
const { getEmptyState } = await server.ssrLoadModule('/src/components/CommandPalette/helpers.ts');
const { initialCommandItems, toTabItems } = await server.ssrLoadModule('/src/utils/tabItems.ts');
const {
  installTabSwitcherKeyReleaseMonitor,
  installTabSwitcherKeyReleaseMonitorInPage,
  getTabSwitcherReleaseKeyFromShortcut,
  isTabSwitcherModifierKey,
  wasTabSwitcherModifierReleasedAfter,
} = await server.ssrLoadModule('/src/utils/tabSwitcherKeyRelease.ts');
const { consumePopupLaunchIntent, parsePopupLaunchFallback, writePopupLaunchIntent } = await server.ssrLoadModule(
  '/src/utils/popupLaunchIntent.ts',
);
const { asPositiveInteger, formatShortcutAccessibleLabel, normalizeNavigationUrl, normalizeSavedNavigationUrl } =
  await server.ssrLoadModule('/src/utils/chromeHelpers.ts');
const { writeClipboardText } = await server.ssrLoadModule('/src/utils/clipboard.ts');
const { themeRegistry, themeTokenNames, defaultThemePreferences, normalizeThemePreferences } =
  await server.ssrLoadModule('/src/themes/index.ts');
const { markTabNameClosed, reconcileTabNames } = await server.ssrLoadModule('/src/utils/tabNamePersistence.ts');
const { OverlayTabRegistry } = await server.ssrLoadModule('/src/utils/overlayTabRegistry.ts');
const { SerialTaskQueue } = await server.ssrLoadModule('/src/utils/serialTaskQueue.ts');
const { TabPreviewCache } = await server.ssrLoadModule('/src/utils/tabPreviewCache.ts');
const { isOverlayPage } = await server.ssrLoadModule('/src/utils/pageSupport.ts');
const { displayDetails } = await server.ssrLoadModule('/src/components/ResultsList.tsx');
const { isTabInSplitView, SPLIT_VIEW_ID_NONE } = await server.ssrLoadModule('/src/utils/splitViews.ts');
const { getCommands } = await server.ssrLoadModule('/src/utils/commands.ts');

test('manifest requests and popup keyboard behavior', async () => {
  {
    const popupEscapeGuard = await readFile(path.join(projectRoot, 'public/escape-guard.js'), 'utf8');
    let escapeHandler;
    let popupCloses = 0;
    runInNewContext(popupEscapeGuard, {
      window: {
        addEventListener: (_, handler) => {
          escapeHandler = handler;
        },
        setTimeout: (callback) => callback(),
        close: () => {
          popupCloses++;
        },
      },
      document: { querySelector: () => null },
    });
    escapeHandler({ key: 'Escape', isTrusted: true, isComposing: true });
    escapeHandler({ key: 'Escape', isTrusted: false });
    assert.equal(popupCloses, 0, 'IME cancellation and synthetic Escape do not close the popup');
    escapeHandler({ key: 'Escape', isTrusted: true });
    assert.equal(popupCloses, 1, 'a real Escape still closes the popup');
    assert.ok(!manifest.permissions.includes('bookmarks'), 'bookmark access is optional');
    assert.ok(!manifest.permissions.includes('history'), 'history access is optional');
    assert.ok(!manifest.permissions.includes('clipboardWrite'), 'clipboard write access is optional');
    assert.ok(
      !manifest.content_scripts?.length,
      'the manifest does not automatically inject scripts; explicit activeTab injection is allowed',
    );
    assert.deepEqual(
      manifest.host_permissions ?? [],
      ['http://*/*', 'https://*/*'],
      'tab-strip renaming requires HTTP(S) host access like Tab Renamer',
    );
    assert.ok(
      !manifest.optional_host_permissions?.length,
      'website access is required at install, not requested optionally per site',
    );
    assert.ok(
      manifest.optional_permissions.includes('bookmarks'),
      'bookmark search requests access only when selected',
    );
    assert.ok(manifest.optional_permissions.includes('history'), 'history search requests access only when selected');
    assert.ok(
      manifest.optional_permissions.includes('clipboardWrite'),
      'copy commands request clipboard access only when selected',
    );
    assert.doesNotMatch(
      JSON.stringify(manifest.commands),
      /(?:Ctrl|Command)\+Tab/,
      'the extension does not request a shortcut key that Chrome reserves for tab switching',
    );
    const exposedResources = Object.values(artifacts.fonts.families).flatMap((family) =>
      family.faces.map((face) => face.path),
    );
    assert.equal(new Set(exposedResources).size, exposedResources.length, 'exposed extension assets are unique');
    assert.ok(
      exposedResources.every((resource) => resource.startsWith('assets/fonts/')),
      'host pages can access only bundled UI fonts',
    );
  }
});

test('overlay, cache, ID, and clipboard behavior', async () => {
  {
    assert.deepEqual(
      reconcileTabNames({ 7: null, 8: { customName: 2 }, 9: [] }, []),
      {},
      'corrupt stored names are discarded without breaking tab initialization',
    );
    assert.deepEqual(reconcileTabNames(null, []), {}, 'invalid storage containers recover to an empty name map');
    const savedOverlayTabIds = [];
    const notifiedOverlayTabIds = [];
    const notifiedOverlayMessages = [];
    const overlayRegistryPort = {
      load: async () => savedOverlayTabIds,
      save: async (tabIds) => {
        savedOverlayTabIds.splice(0, savedOverlayTabIds.length, ...tabIds);
      },
      notify: async (tabId, message) => {
        notifiedOverlayTabIds.push(tabId);
        notifiedOverlayMessages.push(message);
      },
    };
    const firstWorkerRegistry = new OverlayTabRegistry(overlayRegistryPort);
    await firstWorkerRegistry.register(17);
    const restartedWorkerRegistry = new OverlayTabRegistry(overlayRegistryPort);
    await restartedWorkerRegistry.broadcast();
    assert.deepEqual(
      notifiedOverlayTabIds,
      [17],
      'a new service-worker registry restores open overlay tabs and notifies them',
    );
    assert.deepEqual(
      notifiedOverlayMessages[0],
      { action: 'ui:tabs-changed' },
      'the overlay registry keeps its default tab-change message',
    );
    await restartedWorkerRegistry.broadcast({ action: 'ui:permissions-changed' });
    assert.deepEqual(
      notifiedOverlayMessages[1],
      { action: 'ui:permissions-changed' },
      'the overlay registry can broadcast permission changes',
    );

    assert.equal(asPositiveInteger(17), 17, 'positive integer Chrome IDs remain usable');
    assert.equal(asPositiveInteger(null), undefined, 'null is never coerced into Chrome ID zero');
    assert.equal(asPositiveInteger(undefined), undefined, 'missing IDs remain absent');
    assert.equal(asPositiveInteger(0), undefined, 'zero is rejected as an invalid Chrome window or tab ID');
    assert.equal(asPositiveInteger('17'), undefined, 'IDs must arrive as numbers instead of coercible strings');
    assert.equal(formatShortcutAccessibleLabel('⌃A'), 'Control plus A');
    assert.equal(formatShortcutAccessibleLabel('⌘T'), 'Command plus T');
    assert.equal(formatShortcutAccessibleLabel('⌃⌥⇧K'), 'Control plus Option plus Shift plus K');
    assert.equal(formatShortcutAccessibleLabel('Ctrl+Alt+K'), 'Control plus Alt plus K');

    const previewStorage = new Map();
    let blockPreviewRead = false;
    let signalPreviewRead;
    let releasePreviewRead;
    let previewReadStarted = new Promise((resolve) => {
      signalPreviewRead = resolve;
    });
    let previewReadGate = new Promise((resolve) => {
      releasePreviewRead = resolve;
    });
    const previewCache = new TabPreviewCache(
      {
        get: async (key) => {
          if (blockPreviewRead) {
            blockPreviewRead = false;
            signalPreviewRead();
            await previewReadGate;
          }
          return { [key]: previewStorage.get(key) };
        },
        set: async (values) => {
          for (const [key, value] of Object.entries(values)) previewStorage.set(key, value);
        },
        remove: async (keys) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) previewStorage.delete(key);
        },
      },
      'tabPreviewIds',
      'tabPreview:',
      5,
    );
    const previewRecord = (id) => ({
      url: `https://example.test/${id}`,
      dataUrl: `data:image/jpeg;base64,${id}`,
      capturedAt: id,
    });
    const initialPreviewGeneration = previewCache.captureGeneration();
    await Promise.all([
      previewCache.save(1, previewRecord(1), initialPreviewGeneration),
      previewCache.save(2, previewRecord(2), initialPreviewGeneration),
    ]);
    assert.deepEqual(
      previewStorage.get('tabPreviewIds'),
      [2, 1],
      'overlapping preview captures preserve both IDs in the serialized index',
    );
    assert.ok(
      previewStorage.has('tabPreview:1') && previewStorage.has('tabPreview:2'),
      'overlapping preview captures retain both screenshot records',
    );
    await previewCache.remove(1);
    assert.deepEqual(previewStorage.get('tabPreviewIds'), [2], 'removing one preview preserves the other tracked ID');
    assert.equal(previewStorage.has('tabPreview:1'), false, 'removing a preview deletes its image record');
    previewStorage.set('tabPreview:99', previewRecord(99));
    await previewCache.remove(99);
    assert.equal(
      previewStorage.has('tabPreview:99'),
      false,
      'removal also clears records missing from an inconsistent index',
    );

    const preRemoveGeneration = previewCache.captureGeneration();
    blockPreviewRead = true;
    const inFlightPreviewSave = previewCache.save(3, previewRecord(3), preRemoveGeneration);
    await previewReadStarted;
    const removeInFlightPreview = previewCache.remove(3);
    releasePreviewRead();
    assert.equal(await inFlightPreviewSave, false, 'removing a tab cancels its screenshot write already in flight');
    await removeInFlightPreview;
    assert.deepEqual(previewStorage.get('tabPreviewIds'), [2], 'removing a tab preserves other cached previews');
    assert.equal(previewStorage.has('tabPreview:3'), false, 'a stale screenshot cannot recreate a removed preview');

    let copiedValue = '';
    let removedFallback = false;
    let restoredFallbackFocus = false;
    const fallbackTextarea = {
      value: '',
      style: {},
      tabIndex: 0,
      setAttribute() {},
      focus() {},
      select() {
        copiedValue = this.value;
      },
      remove() {
        removedFallback = true;
      },
    };
    const previouslyFocused = {
      isConnected: true,
      focus(options) {
        restoredFallbackFocus = options?.preventScroll === true;
      },
    };
    const fallbackDocument = {
      activeElement: previouslyFocused,
      body: { appendChild() {} },
      createElement(tag) {
        assert.equal(tag, 'textarea');
        return fallbackTextarea;
      },
      execCommand(command) {
        assert.equal(command, 'copy');
        return true;
      },
    };
    await writeClipboardText(
      'copied from an HTTP page',
      {
        writeText: async () => {
          throw new Error('insecure context');
        },
      },
      fallbackDocument,
    );
    assert.equal(copiedValue, 'copied from an HTTP page', 'clipboard fallback selects the requested value');
    assert.equal(removedFallback, true, 'clipboard fallback removes its temporary textarea');
    assert.equal(restoredFallbackFocus, true, 'clipboard fallback restores the previously focused control');
  }
});

const commands = [
  {
    id: 'reload',
    type: 'command',
    title: 'Reload current tab',
    subtitle: 'Reload the active page',
    keywords: ['refresh'],
    icon: '↻',
  },
  {
    id: 'tabs',
    type: 'command',
    title: 'Switch to a tab',
    subtitle: 'Search tabs',
    keywords: ['tab switcher'],
    icon: '▤',
  },
];

test('initial tab result ordering and presentation', async () => {
  {
    const initialTabs = [
      { id: 'unpinned-recent', type: 'tab', title: 'Recent tab', pinned: false, windowId: 1, index: 4, current: true },
      { id: 'pinned-second', type: 'tab', title: 'Pinned second', pinned: true, windowId: 1, index: 1 },
      { id: 'unpinned-second', type: 'tab', title: 'Second recent', pinned: false, windowId: 1, index: 5 },
      { id: 'pinned-first', type: 'tab', title: 'Pinned first', pinned: true, windowId: 1, index: 0 },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `unpinned-${index}`,
        type: 'tab',
        title: `Recent ${index}`,
        pinned: false,
        windowId: 1,
        index: index + 6,
      })),
    ];
    const initialResults = searchItems(initialCommandItems(commands, initialTabs), '');
    assert.deepEqual(
      initialResults.map((item) => item.id),
      [
        'pinned-first',
        'pinned-second',
        'unpinned-recent',
        'unpinned-second',
        'unpinned-0',
        'unpinned-1',
        'unpinned-2',
        'unpinned-3',
        'unpinned-4',
        'unpinned-5',
        'reload',
        'tabs',
      ],
      'expanded initial results show pinned and other open tabs before browser commands',
    );
    const tabsFromRecencyOrder = toTabItems(
      [
        {
          id: 41,
          title: 'Recent',
          url: 'https://recent.test',
          index: 3,
          windowId: 1,
          pinned: false,
          lastAccessed: 900,
        },
        {
          id: 43,
          title: 'Pinned second',
          url: 'https://second.test',
          index: 1,
          windowId: 1,
          pinned: true,
          lastAccessed: 800,
        },
        {
          id: 44,
          title: 'Other window pinned',
          url: 'https://other.test',
          index: 0,
          windowId: 2,
          pinned: true,
          lastAccessed: 700,
        },
        {
          id: 42,
          title: 'Pinned first',
          url: 'https://first.test',
          index: 0,
          windowId: 1,
          pinned: true,
          lastAccessed: 100,
        },
      ],
      41,
      1,
    );
    assert.deepEqual(
      tabsFromRecencyOrder.filter((item) => item.pinned).map((item) => item.tabId),
      [42, 43, 44],
      'pinned tabs keep tab-strip order within the active window before pinned tabs from other windows',
    );
    assert.equal(
      displayDetails({
        id: 'bookmark-clean',
        type: 'bookmark',
        title: 'Retool',
        subtitle: 'https://retool.com/',
        url: 'https://retool.com/',
      }),
      '',
      'bookmark rows hide their URL beneath the title',
    );
    assert.equal(
      displayDetails({
        id: 'action-clean',
        type: 'command',
        title: 'Reload current tab',
        description: 'Reload the active page',
        subtitle: 'Reload the active page',
      }),
      '',
      'browser action rows hide their redundant description',
    );
    assert.equal(
      displayDetails({
        id: 'chrome-page-clean',
        type: 'url',
        title: 'Open Chrome settings',
        subtitle: 'chrome://settings/',
        url: 'chrome://settings/',
      }),
      '',
      'direct browser-page rows hide their URL beneath the title',
    );
    assert.equal(
      isTabSwitcherModifierKey('Meta'),
      true,
      'Meta release completes the default Mac tab-switcher shortcut',
    );
    assert.equal(
      isTabSwitcherModifierKey('Control'),
      true,
      'Control release completes user-customized and Windows/Linux tab-switcher shortcuts',
    );
    assert.equal(isTabSwitcherModifierKey('Alt'), true, 'Alt release completes Alt-based user-customized shortcuts');
    assert.equal(isTabSwitcherModifierKey('Shift'), false, 'Shift release alone does not activate the selected tab');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('Ctrl+A'), 'Control');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('MacCtrl+A'), 'Control');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('Strg+A'), 'Control');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('Ktrl+A'), 'Control');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('I-Ctrl+A'), 'Control');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('I-Alt+K'), 'Alt');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('Command+T'), 'Meta');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('Alt+Shift+K'), 'Alt');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('⌃A'), 'Control');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('⌘T'), 'Meta');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('⌥K'), 'Alt');
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('⇧K'), null);
    assert.equal(getTabSwitcherReleaseKeyFromShortcut('K'), null);
  }
});

test('modifier release and popup launch behavior', async () => {
  {
    const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
    let releaseListener;
    const fakeWindow = {
      addEventListener: (type, listener) => {
        if (type === 'keyup') releaseListener = listener;
      },
      __keybarKeyReleaseState: undefined,
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    try {
      installTabSwitcherKeyReleaseMonitor();
      const switcherOpenedAt = Date.now() - 1000;
      releaseListener({ key: 'Control', isTrusted: false });
      assert.equal(
        wasTabSwitcherModifierReleasedAfter(switcherOpenedAt, 'Control'),
        false,
        'page-generated keyboard events cannot prime automatic tab activation',
      );
      releaseListener({ key: 'Alt', isTrusted: true });
      assert.equal(
        wasTabSwitcherModifierReleasedAfter(switcherOpenedAt, 'Control'),
        false,
        'releasing an unrelated modifier does not activate the selected tab',
      );
      releaseListener({ key: 'Control', isTrusted: true });
      assert.equal(wasTabSwitcherModifierReleasedAfter(switcherOpenedAt, 'Control'), true);
    } finally {
      if (originalWindowDescriptor) Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
      else delete globalThis.window;
    }
    const serializedWindow = {
      addEventListener: (_type, listener) => {
        releaseListener = listener;
      },
      __keybarKeyReleaseState: undefined,
    };
    runInNewContext(`(${installTabSwitcherKeyReleaseMonitorInPage.toString()})()`, { window: serializedWindow });
    releaseListener({ key: 'Alt', isTrusted: true });
    assert.ok(
      serializedWindow.__keybarKeyReleaseState.releaseAtByKey.Alt > 0,
      'the same modifier listener runs when serialized into Chrome’s isolated world',
    );

    assert.deepEqual(parsePopupLaunchFallback(new URLSearchParams('mode=tabs&openedAt=1234')), {
      mode: 'tabs',
      openedAt: 1234,
      autoSwitchOnRelease: false,
      releaseKey: null,
    });
    assert.equal(parsePopupLaunchFallback(new URLSearchParams('mode=permission-request&openedAt=1234')), null);
    const previousChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
    const sessionValues = {};
    let failSessionRemoval = false;
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          session: {
            set: async (values) => Object.assign(sessionValues, values),
            get: async (keys) =>
              Object.fromEntries(keys.flatMap((key) => (key in sessionValues ? [[key, sessionValues[key]]] : []))),
            remove: async (keys) => {
              if (failSessionRemoval) throw new Error('Session storage cleanup failed.');
              keys.forEach((key) => delete sessionValues[key]);
            },
          },
        },
      },
    });
    try {
      await writePopupLaunchIntent({ mode: 'tabs', autoSwitchOnRelease: true, openedAt: 4567, releaseKey: 'Control' });
      assert.deepEqual(await consumePopupLaunchIntent(), {
        mode: 'tabs',
        autoSwitchOnRelease: true,
        openedAt: 4567,
        releaseKey: 'Control',
      });
      assert.deepEqual(sessionValues, {}, 'consuming a launch intent clears its one-shot session values');
      await writePopupLaunchIntent({ mode: 'commands', autoSwitchOnRelease: false, openedAt: 5678 });
      failSessionRemoval = true;
      assert.deepEqual(
        await consumePopupLaunchIntent(),
        { mode: 'commands', autoSwitchOnRelease: false, openedAt: 5678, releaseKey: null },
        'a stored intent remains usable when one-shot cleanup fails',
      );
    } finally {
      if (previousChrome) Object.defineProperty(globalThis, 'chrome', previousChrome);
      else delete globalThis.chrome;
    }
  }
});

test('search ranking and navigation behavior', async () => {
  {
    const renamedTab = {
      id: 'tab-4',
      type: 'tab',
      title: 'Design review',
      subtitle: 'Original roadmap title · https://example.com',
      keywords: ['Original roadmap title', 'https://example.com'],
      icon: '◉',
      tabId: 4,
    };

    assert.equal(searchItems(commands, 'refresh')[0].id, 'reload', 'command aliases remain searchable');
    assert.equal(
      searchItems([renamedTab], 'roadmap', true)[0].id,
      'tab-4',
      'tab search includes the original title after renaming',
    );
    assert.equal(
      searchItems([], 'yt lo-fi', false)[0].url,
      'https://www.youtube.com/results?search_query=lo-fi',
      'provider prefixes open the provider search page',
    );
    const renamedGithubBookmark = {
      id: 'bookmark-react',
      type: 'bookmark',
      title: 'React Docs',
      subtitle: 'https://github.com/facebook/react',
      icon: '☆',
      url: 'https://github.com/facebook/react',
    };
    assert.equal(
      searchItems([renamedGithubBookmark], 'github react')[0].id,
      'bookmark-react',
      'multi-word search can match title and URL together',
    );
    const localYtTab = {
      id: 'tab-yt-plan',
      type: 'tab',
      title: 'YT planning',
      subtitle: 'Lo-fi project notes',
      icon: '◉',
      tabId: 21,
    };
    const ytResults = searchItems([localYtTab], 'yt lo-fi');
    assert.equal(
      ytResults[0].url,
      'https://www.youtube.com/results?search_query=lo-fi',
      'an explicit provider prefix selects its search action first',
    );
    assert.equal(ytResults[1].id, 'tab-yt-plan', 'local results remain available beneath an explicit provider search');
    const localSettingsCommand = {
      id: 'open-chrome-settings',
      type: 'command',
      title: 'Open Chrome settings',
      description: 'Manage Chrome preferences',
      keywords: ['browser'],
      icon: '⚙',
    };
    const settingsProviderResults = searchItems([localSettingsCommand], 'g settings');
    assert.equal(
      settingsProviderResults[0].type,
      'search',
      'the provider handoff wins over single-letter prefix collisions',
    );
    assert.equal(
      settingsProviderResults[1].id,
      'open-chrome-settings',
      'local command matches remain accessible after a provider handoff',
    );
    const scatteredMatch = {
      id: 'bookmark-scattered',
      type: 'bookmark',
      title: `a${'x'.repeat(100)}b${'x'.repeat(100)}c`,
      subtitle: 'A long unrelated saved page',
      icon: '☆',
      url: 'https://example.com/other',
    };
    assert.equal(
      searchItems([scatteredMatch], 'abc')[0].type,
      'search',
      'weak matches across distant characters do not suppress web search',
    );
    const closeCommand = {
      id: 'close-tab',
      type: 'command',
      title: 'Close current tab',
      description: 'Close this page',
      keywords: ['close'],
      icon: '×',
    };
    assert.equal(
      searchItems([closeCommand], 'closet')[0].type,
      'search',
      'a loose misspelling cannot select a destructive command instead of web search',
    );
    const browsingCommand = {
      id: 'new-incognito-window',
      type: 'command',
      title: 'Create a private browsing window',
      description: 'Open a private window',
      keywords: ['private'],
      icon: '◉',
    };
    assert.equal(
      searchItems([browsingCommand], 'boing')[0].type,
      'search',
      'widely scattered letters cannot select an unrelated browser command',
    );
    const reopenCommand = {
      id: 'reopen-tab',
      type: 'command',
      title: 'Reopen closed tab',
      description: 'Restore the last closed tab',
      keywords: ['restore'],
      icon: '↶',
    };
    assert.equal(
      searchItems([reopenCommand], 'etab')[0].id,
      'reopen-tab',
      'fuzzy matching checks later character starts after an earlier weak match',
    );
    const historyItems = [
      {
        id: 'history-old',
        type: 'history',
        title: 'Project notes',
        subtitle: 'History result',
        icon: '◷',
        url: 'https://example.com/old',
        lastVisitTime: 100,
      },
      {
        id: 'history-new',
        type: 'history',
        title: 'Project notes',
        subtitle: 'History result',
        icon: '◷',
        url: 'https://example.com/new',
        lastVisitTime: 200,
      },
    ];
    const historyResults = searchItems(historyItems, 'project');
    assert.equal(
      historyResults[0]?.id,
      'search-google',
      'the unmatched-query Google fallback ranks above history matches',
    );
    assert.deepEqual(
      historyResults.slice(1, 3).map((item) => item.id),
      ['history-new', 'history-old'],
      'equally relevant history results preserve visit recency beneath Google',
    );
    const mixedLocalItems = [
      {
        id: 'tab-project',
        type: 'tab',
        title: 'Project board',
        subtitle: 'Open tab',
        icon: '◻',
        url: 'https://example.com/board',
        tabId: 1,
        windowId: 1,
      },
      {
        id: 'bookmark-project',
        type: 'bookmark',
        title: 'Project wiki',
        subtitle: 'Bookmark',
        icon: '☆',
        url: 'https://example.com/wiki',
      },
      {
        id: 'history-project',
        type: 'history',
        title: 'Project archive',
        subtitle: 'History result',
        icon: '◷',
        url: 'https://example.com/archive',
        lastVisitTime: 100,
      },
    ];
    const mixedResults = searchItems(mixedLocalItems, 'project').map((item) => item.id);
    const googleIndex = mixedResults.indexOf('search-google');
    assert.ok(googleIndex >= 0, 'Google fallback remains available beside local matches');
    const tabIndex = mixedResults.indexOf('tab-project');
    const bookmarkIndex = mixedResults.indexOf('bookmark-project');
    const historyIndex = mixedResults.indexOf('history-project');
    assert.ok(tabIndex >= 0, 'matching tab remains in the ranked results');
    assert.ok(bookmarkIndex >= 0, 'matching bookmark remains in the ranked results');
    assert.ok(historyIndex >= 0, 'matching history remains in the ranked results');
    assert.ok(tabIndex < googleIndex, 'matching tabs stay above the Google fallback');
    assert.ok(bookmarkIndex < googleIndex, 'matching bookmarks stay above the Google fallback');
    assert.ok(googleIndex < historyIndex, 'matching history stays below the Google fallback');
    const historyFlood = Array.from({ length: 120 }, (_, index) => ({
      id: `history-flood-${index}`,
      type: 'history',
      title: `Project notes ${index}`,
      subtitle: 'History result',
      icon: '◷',
      url: `https://example.com/flood/${index}`,
      lastVisitTime: 1000 - index,
    }));
    const floodedResults = searchItems(
      [
        {
          id: 'bookmark-project-notes',
          type: 'bookmark',
          title: 'Archive of project notes',
          subtitle: 'Bookmark',
          icon: '☆',
          url: 'https://example.com/notes',
        },
        ...historyFlood,
      ],
      'project notes',
    ).map((item) => item.id);
    assert.deepEqual(
      floodedResults.slice(0, 2),
      ['bookmark-project-notes', 'search-google'],
      'a weaker bookmark still leads Google when history would flood a shared cap',
    );
    assert.equal(floodedResults.length, 100, 'the ranked list still fills the result cap');
    assert.ok(floodedResults.includes('history-flood-0'), 'history still fills remaining slots beneath Google');
    const disabledGoogleResults = searchItems(
      [
        {
          id: 'bookmark-project-notes',
          type: 'bookmark',
          title: 'Archive of project notes',
          subtitle: 'Bookmark',
          icon: '☆',
          url: 'https://example.com/notes',
        },
        ...historyFlood,
      ],
      'project notes',
      false,
      true,
      searchProviders.filter((provider) => provider.id !== 'google'),
    ).map((item) => item.id);
    assert.equal(
      disabledGoogleResults[0],
      'bookmark-project-notes',
      'a disabled Google fallback keeps a matching bookmark ahead of history results',
    );
    assert.equal(
      findSearchProvider('YouTube')?.id,
      'youtube',
      'full provider names remain available through the Tab activation shortcut',
    );
    assert.equal(
      findSearchProvider('YT')?.id,
      'youtube',
      'short provider aliases remain available through the Tab activation shortcut',
    );
    assert.equal(findSearchProvider('go')?.id, 'google', 'the exact Google alias wins over the Maps name prefix');
    assert.equal(findSearchProvider('google')?.id, 'google', 'the exact Google name wins over the Maps name prefix');
    assert.deepEqual(
      getSearchProviderSuggestions('go').map((provider) => provider.id),
      ['google'],
      'an exact alias keeps the existing Google choice ahead of Maps name prefixes',
    );
    assert.deepEqual(
      findSearchProviders('g').map((provider) => provider.id),
      [
        'google',
        'google-maps',
        'chatgpt',
        'gemini',
        'grok',
        'google-shopping',
        'github',
        'gitlab',
        'rubygems',
        'go-packages',
        'google-scholar',
        'google-books',
        'giphy',
        'google-news',
      ],
      'the progressive g prefix returns the exact built-in candidate set',
    );
    assert.equal(findSearchProvider('g')?.id, 'google', 'an exact canonical prefix wins over an alias collision');
    assert.equal(parseProviderQuery('g weather')?.provider.id, 'google', 'canonical triggers resolve query collisions');
    for (const alias of ['yt', 'yo', 'you', 'yout', 'youtu', 'youtub', 'youtube']) {
      assert.equal(findSearchProvider(alias)?.id, 'youtube', `YouTube trigger prefix ${alias} is recognized`);
    }
    assert.equal(findSearchProvider('ya'), null, 'the shared Yahoo and Yandex prefix remains ambiguous until selected');
    assert.deepEqual(
      findSearchProviders('ya').map((provider) => provider.id),
      ['yahoo', 'yandex'],
      'the shared Yahoo and Yandex candidates are both shown',
    );
    for (const alias of ['yah', 'yaho', 'yahoo']) {
      assert.equal(findSearchProvider(alias)?.id, 'yahoo', `Yahoo trigger prefix ${alias} is recognized`);
    }
    for (const alias of ['ch', 'cha', 'chat', 'gp', 'gpt', 'chatgpt']) {
      assert.deepEqual(
        findSearchProviders(alias).map((provider) => provider.id),
        alias === 'ch'
          ? ['chatgpt', 'mistral-le-chat', 'chrome-web-store']
          : ['cha', 'chat'].includes(alias)
            ? ['chatgpt', 'mistral-le-chat']
            : ['chatgpt'],
        `ChatGPT trigger prefix ${alias} returns the exact candidate set`,
      );
    }
    for (const provider of searchProviders) {
      const aliases = [provider.prefix, ...provider.aliases, provider.name, ...provider.name.split(/\s+/)];

      for (const alias of aliases) {
        const normalizedAlias = alias.toLowerCase();
        const minimumLength = normalizedAlias.includes(' ')
          ? normalizedAlias.length
          : Math.min(2, normalizedAlias.length);

        for (let length = minimumLength; length <= normalizedAlias.length; length += 1) {
          const prefix = normalizedAlias.slice(0, length);
          assert.ok(
            findSearchProviders(prefix).some((candidate) => candidate.id === provider.id),
            `${provider.name} is suggested for progressive trigger ${prefix}`,
          );
        }
      }
    }
    const googleMaps = searchProviders.find((provider) => provider.id === 'google-maps');
    assert.ok(googleMaps, 'Google Maps is registered in the production provider registry');
    const appleMaps = {
      ...googleMaps,
      id: 'apple-maps',
      name: 'Apple Maps',
      prefix: 'amaps',
      aliases: ['amaps', 'ma', 'maps'],
      urlTemplate: 'https://maps.apple.com/?q=%s',
    };
    const mapsRegistry = searchProviders;
    const ambiguousMapsRegistry = [...searchProviders, appleMaps];
    const googleMapsGo = {
      ...googleMaps,
      id: 'google-maps-go',
      name: 'Google Maps Go',
      prefix: 'gmg',
      aliases: ['gmg'],
    };
    const compoundMapsRegistry = [...searchProviders, googleMapsGo];
    for (const alias of ['gm', 'ma', 'map', 'maps', 'google maps']) {
      const expectedCandidates = {
        gm: ['google-maps'],
        ma: [
          'google-maps',
          'mastodon',
          'apple-maps',
          'bing-maps',
          'naver-map',
          'baidu-maps',
          'mapquest',
          'maven-central',
        ],
        map: ['google-maps', 'apple-maps', 'bing-maps', 'naver-map', 'baidu-maps', 'mapquest'],
        maps: ['google-maps', 'apple-maps', 'bing-maps', 'baidu-maps'],
        'google maps': ['google-maps'],
      }[alias];
      assert.deepEqual(
        findSearchProviders(alias, mapsRegistry).map((provider) => provider.id),
        expectedCandidates,
        `Google Maps trigger ${alias} returns the exact candidate set`,
      );
      assert.equal(
        findSearchProvider(alias, mapsRegistry)?.id ?? null,
        ['gm', 'ma', 'maps', 'google maps'].includes(alias) ? 'google-maps' : null,
        `Google Maps trigger ${alias} keeps its unique or ambiguous resolution`,
      );
    }
    assert.equal(
      findSearchProvider('gm', mapsRegistry)?.id,
      'google-maps',
      'the dedicated Maps shortcut remains unambiguous',
    );
    assert.equal(
      findProviderQueryMatch('Google Maps', mapsRegistry),
      null,
      'a full compound provider name alone remains a suggestion rather than a query',
    );
    assert.equal(
      parseProviderQuery('Google Maps', mapsRegistry),
      null,
      'a standalone compound provider name never becomes a shorter provider search',
    );
    assert.equal(
      searchItems([], 'Google Maps', false, false).some((item) => item.id === 'search-google'),
      false,
      'a standalone Maps name does not create a Google search action for the word Maps',
    );
    for (const query of ['goog', 'ma', 'maps']) {
      assert.ok(
        searchItems([], query).some(
          (item) => item.id === 'search-google' && item.url.endsWith(encodeURIComponent(query)),
        ),
        `the full-query Google fallback remains available for standalone provider suggestion ${query}`,
      );
    }
    const partialMapsMatch = findProviderQueryMatch('Google Ma', mapsRegistry);
    assert.deepEqual(
      partialMapsMatch?.providers.map((provider) => provider.id),
      ['google-maps'],
      'partial compound names surface the matching provider while typing',
    );
    assert.equal(
      partialMapsMatch?.query,
      '',
      'partial compound names do not treat their typed trigger as the Maps query',
    );
    assert.equal(
      partialMapsMatch?.preserveFullQueryFallback,
      true,
      'partial compound names keep the full text available to ordinary search',
    );
    assert.equal(parseProviderQuery('Google Map lunch', mapsRegistry), null);
    assert.equal(
      findProviderQueryMatch('Google Map lunch', mapsRegistry)?.query,
      'lunch',
      'a partial compound trigger followed by a query keeps the remaining query available',
    );
    assert.equal(
      searchItems([], 'Google Ma', false, true).find((item) => item.id === 'search-google')?.title,
      'Search Google for “Google Ma”',
      'partial compound suggestions keep the normal full-query Google search',
    );
    const googleAliasQuery = findProviderQueryMatch('go lunch', mapsRegistry);
    assert.deepEqual(
      googleAliasQuery?.providers.map((provider) => provider.id),
      ['google'],
      'an exact Google alias keeps its choice when a query follows',
    );
    assert.equal(googleAliasQuery?.provider, null, 'a noncanonical Google alias still requires explicit selection');
    assert.equal(
      getEmptyState(googleMaps, null, '')?.detail,
      'Press Tab to search Google Maps.',
      'provider empty-state guidance only advertises the supported Tab activation',
    );
    const googleMapsLunchMatch = findProviderQueryMatch('google maps lunch', mapsRegistry);
    assert.equal(googleMapsLunchMatch?.providers[0]?.id, 'google-maps');
    assert.equal(
      googleMapsLunchMatch?.provider,
      null,
      'a full compound provider name remains a suggestion until the user selects it',
    );
    assert.equal(
      googleMapsLunchMatch?.query,
      'lunch',
      'selecting a full compound provider name can retain the remaining query',
    );
    assert.equal(
      parseProviderQuery('google maps lunch', mapsRegistry),
      null,
      'typing a full compound provider name alone does not commit a search',
    );
    assert.equal(
      searchItems([], 'google maps lunch').find((item) => item.id === 'search-google')?.url,
      'https://www.google.com/search?q=google%20maps%20lunch',
      'an unselected full compound name keeps the ordinary full-query web search',
    );
    const exactCompoundMatch = findProviderQueryMatch('Google Maps coffee', compoundMapsRegistry);
    assert.deepEqual(
      exactCompoundMatch?.providers.map((provider) => provider.id),
      ['google-maps'],
      'an exact compound provider name wins over a longer registered name that shares its prefix',
    );
    assert.equal(exactCompoundMatch?.provider, null, 'the exact compound name still needs explicit selection');
    assert.equal(exactCompoundMatch?.query, 'coffee');
    const shorterExactCompoundMatch = findProviderQueryMatch('Google Maps G lunch', compoundMapsRegistry);
    assert.deepEqual(
      shorterExactCompoundMatch?.providers.map((provider) => provider.id),
      ['google-maps'],
      'an exact shorter compound name wins over a longer name that only partially matches the query',
    );
    assert.equal(shorterExactCompoundMatch?.query, 'G lunch');
    const longerExactCompoundMatch = findProviderQueryMatch('Google Maps Go lunch', compoundMapsRegistry);
    assert.deepEqual(
      longerExactCompoundMatch?.providers.map((provider) => provider.id),
      ['google-maps-go'],
      'the longest exact compound name wins when multiple provider names match',
    );
    assert.equal(longerExactCompoundMatch?.query, 'lunch');
    const partialCompoundMatch = findProviderQueryMatch('Google Ma coffee', compoundMapsRegistry);
    assert.deepEqual(
      partialCompoundMatch?.providers.map((provider) => provider.id),
      ['google-maps', 'google-maps-go'],
      'a partial compound name remains an ambiguous suggestion',
    );
    assert.equal(partialCompoundMatch?.provider, null, 'a partial compound name never commits the provider');
    assert.equal(
      searchItems([], 'Google Ma coffee').find((item) => item.id === 'search-google')?.url,
      'https://www.google.com/search?q=Google%20Ma%20coffee',
      'a partial compound provider suggestion preserves the full-query fallback',
    );
    assert.equal(
      parseProviderQuery('google drive'),
      null,
      'a full provider name followed by ordinary words does not commit a provider handoff',
    );
    assert.equal(
      searchItems([], 'google drive').find((item) => item.id === 'search-google')?.url,
      'https://www.google.com/search?q=google%20drive',
      'ordinary Google queries keep their complete phrase',
    );
    assert.equal(
      searchItems([], 'youtube music').find((item) => item.id === 'search-google')?.url,
      'https://www.google.com/search?q=youtube%20music',
      'ordinary YouTube phrases keep their complete query until explicit selection',
    );
    assert.deepEqual(
      findSearchProviders('ma', ambiguousMapsRegistry).map((provider) => provider.id),
      [
        'google-maps',
        'mastodon',
        'apple-maps',
        'bing-maps',
        'naver-map',
        'baidu-maps',
        'mapquest',
        'maven-central',
        'apple-maps',
      ],
      'an ambiguous map prefix exposes the exact candidate set including the explicit duplicate test provider',
    );
    assert.equal(findProviderQueryMatch('ma lunch', mapsRegistry)?.query, 'lunch');
    assert.equal(
      findProviderQueryMatch('ma lunch', mapsRegistry)?.provider,
      null,
      'an alias remains a suggestion until the user explicitly selects it',
    );
    assert.equal(
      findProviderQueryMatch('ma lunch', ambiguousMapsRegistry)?.query,
      'lunch',
      'ambiguous triggers retain the typed query for an explicit provider choice',
    );
    assert.equal(
      parseProviderQuery('ma lunch', ambiguousMapsRegistry),
      null,
      'ambiguous provider triggers never silently select a provider',
    );
    assert.equal(
      parseProviderQuery('gm lunch spots', mapsRegistry)?.query,
      'lunch spots',
      'a unique Google Maps trigger preserves the full query',
    );
    assert.equal(
      createProviderSearchItem(googleMaps, 'coffee & tea').url,
      'https://www.google.com/maps/search/?api=1&query=coffee%20%26%20tea',
      'Google Maps handoff URLs encode the full query safely',
    );
    assert.equal(
      createProviderSearchItem(googleMaps, '..').url,
      'https://www.google.com/maps/search/?api=1&query=..',
      'Google Maps preserves dot queries in the query parameter instead of normalizing them as path segments',
    );
    const mapsGlyph = ProviderGlyph({ id: googleMaps.id });
    assert.equal(mapsGlyph.type.name, 'ProviderLogoImage', 'Google Maps uses its bundled SVG provider logo');
    assert.match(mapsGlyph.props.src, /google-maps.*\.svg/, 'Google Maps uses its own bundled SVG asset');
    assert.deepEqual(providerAccentStyle(googleMaps), {
      '--provider-accent-light': '#1a73e8',
      '--provider-accent-dark': '#8ab4f8',
    });
    assert.equal(
      findProviderQueryMatch('YoUt cats in hats')?.query,
      'cats in hats',
      'provider suggestions are case-insensitive and preserve the full query',
    );
    assert.equal(
      findProviderQueryMatch('YoUt cats in hats')?.provider,
      null,
      'a natural-language alias needs explicit selection before it can hand off',
    );
    assert.equal(
      parseProviderQuery('YT cats  in hats')?.query,
      'cats  in hats',
      'committed provider triggers preserve repeated whitespace inside the query',
    );
    assert.equal(
      parseProviderQuery('research notes'),
      null,
      'normal multi-word searches are not parsed as provider triggers',
    );
    assert.deepEqual(searchItems([], 'you music', true), [], 'provider triggers do not run in the Tab Switcher');
    assert.equal(
      searchItems([], 'chore list')[0].id,
      'search-google',
      'ordinary queries that only share a first letter remain normal web searches',
    );
    assert.equal(
      parseProviderQuery('t weather'),
      null,
      'a one-letter fragment of a longer alias does not commit a provider handoff',
    );
    assert.deepEqual(
      findProviderQueryMatch('t weather')?.providers.map((provider) => provider.id),
      ['x', 'twitch', 'tiktok', 'threads', 'tumblr', 'target', 'taobao'],
      'a one-letter fragment returns the exact provider suggestion set',
    );
    assert.equal(
      searchItems([], 't weather')[0].url,
      'https://www.google.com/search?q=t%20weather',
      'an uncommitted alias fragment keeps the full-query web fallback',
    );
    assert.deepEqual(
      findProviderQueryMatch('c programming')?.providers.map((provider) => provider.id),
      [
        'chatgpt',
        'claude',
        'c-c-c-c',
        'microsoft-copilot',
        'mistral-le-chat',
        'crates-io',
        'maven-central',
        'chrome-web-store',
      ],
      'ambiguous partial triggers return the exact provider candidate set',
    );
    assert.equal(
      searchItems([], 'c programming')[0].id,
      'search-google',
      'an unresolved provider choice keeps the full-query web fallback available',
    );
    assert.equal(
      searchItems([], 'you are here')[0].url,
      'https://www.google.com/search?q=you%20are%20here',
      'a natural-language sentence beginning with an alias is not rewritten as a provider query',
    );
    assert.equal(
      searchItems([], 'yt cats  in hats')[0].url,
      'https://www.youtube.com/results?search_query=cats%20%20in%20hats',
      'provider URLs preserve repeated whitespace in the query',
    );
    assert.equal(
      parseProviderQuery('yt cats\tin hats')?.query,
      'cats\tin hats',
      'provider parsing preserves tabs inside the query',
    );
    assert.equal(
      searchItems([], 'yt cats\tin hats')[0].url,
      'https://www.youtube.com/results?search_query=cats%09in%20hats',
      'provider URLs encode preserved tabs safely',
    );
    assert.deepEqual(
      searchItems([], 'yt', false, false),
      [],
      'a provider hint does not compete with a generic Google fallback before Tab is pressed',
    );
    assert.deepEqual(
      searchItems([], 'youtub', false, false),
      [],
      'a progressive standalone trigger offers a provider hint without searching',
    );
    assert.equal(
      createProviderSearchItem(findSearchProvider('youtube'), 'lo-fi music').url,
      'https://www.youtube.com/results?search_query=lo-fi%20music',
      'activated providers encode the typed query safely',
    );
    const googleDriveMatch = findProviderQueryMatch('google drive');
    assert.equal(googleDriveMatch?.provider, null, 'full provider names remain suggestions until selected');
    assert.equal(googleDriveMatch?.query, 'drive', 'explicitly selecting the suggestion can preserve the query');
    const githubBookmark = {
      id: 'bookmark-github',
      type: 'bookmark',
      title: 'GitHub project',
      subtitle: 'https://github.com/example/project',
      icon: '☆',
      url: 'https://github.com/example/project',
    };
    const githubAddressResults = searchItems([githubBookmark], 'github.com');
    assert.equal(githubAddressResults[0].type, 'url', 'a typed valid address opens before saved-page matches');
    assert.equal(
      githubAddressResults[0].url,
      'https://github.com/',
      'bare domains normalize to their canonical navigable URL',
    );
    assert.equal(
      githubAddressResults[1].id,
      'bookmark-github',
      'relevant saved pages remain available beneath direct navigation',
    );
    const savedExactAddress = {
      id: 'bookmark-google',
      type: 'bookmark',
      title: 'Google',
      subtitle: 'https://google.com/',
      icon: '☆',
      url: 'https://google.com/',
    };
    const bareGoogleResults = searchItems([savedExactAddress], 'google.com');
    assert.equal(bareGoogleResults[0].type, 'url', 'an exact bookmark cannot outrank direct address navigation');
    assert.equal(bareGoogleResults[0].url, 'https://google.com/', 'a bare domain uses the canonical trailing slash');
    assert.equal(bareGoogleResults[1].id, 'bookmark-google', 'an exact saved address remains a secondary result');
    const explicitGoogleResults = searchItems([savedExactAddress], 'https://google.com');
    assert.equal(
      explicitGoogleResults[0].type,
      'url',
      'a fully qualified address remains first when it exactly matches a bookmark',
    );
    assert.equal(
      explicitGoogleResults[1].id,
      'bookmark-google',
      'the matching bookmark remains available after direct navigation',
    );
    const youtubeGoogleResults = searchProviderItems([savedExactAddress], 'google.com', findSearchProvider('youtube'));
    assert.deepEqual(
      youtubeGoogleResults.slice(0, 2).map((item) => item.type),
      ['url', 'search'],
      'an active provider keeps direct navigation first and its search action immediately available',
    );
    assert.equal(
      youtubeGoogleResults[1].url,
      'https://www.youtube.com/results?search_query=google.com',
      'an active provider can still search a domain-shaped query',
    );
    assert.equal(
      youtubeGoogleResults[2].id,
      'bookmark-google',
      'saved pages remain accessible after direct navigation and provider search',
    );
    const chatgptNodeResults = searchProviderItems([], 'node.js', findSearchProvider('chatgpt'));
    assert.equal(
      chatgptNodeResults[0].type,
      'url',
      'dotted queries keep URL navigation first while a provider chip is active',
    );
    assert.equal(
      chatgptNodeResults[1].url,
      'https://chatgpt.com/?q=node.js',
      'dotted queries remain searchable with the active provider',
    );
    assert.equal(
      searchProviderItems([], 'how to prune a fig tree', findSearchProvider('chatgpt'))[0].url,
      'https://chatgpt.com/?q=how%20to%20prune%20a%20fig%20tree',
      'ordinary provider queries still select the provider action',
    );
    assert.equal(
      searchItems([], 'google.com?q=extensions')[0].url,
      'https://google.com/?q=extensions',
      'bare domains with a query string are recognized as addresses',
    );
    assert.equal(
      searchItems([], 'example.com/docs')[0].url,
      'https://example.com/docs',
      'bare URLs become navigation results',
    );
    assert.equal(
      searchItems([], 'chrome://flags/#enable-gpu-rasterization')[0].url,
      'chrome://flags/#enable-gpu-rasterization',
      'valid Chrome internal pages remain directly searchable',
    );
    assert.equal(
      searchItems([], 'chrome://settings')[0].url,
      'chrome://settings/',
      'common Chrome pages receive their canonical trailing slash',
    );
    assert.equal(
      normalizeNavigationUrl('chrome://new-tab-page'),
      'chrome://newtab/',
      'the newer Chrome new-tab alias resolves to canonical newtab',
    );
    assert.equal(
      normalizeNavigationUrl('chrome://new-tab-page/'),
      'chrome://newtab/',
      'the slash variant of the new-tab alias resolves to canonical newtab',
    );
    assert.deepEqual(
      searchItems([], 'javascript:alert(1)').map((item) => item.type),
      ['search'],
      'script URLs are treated as search text rather than navigable addresses',
    );
    assert.equal(
      normalizeSavedNavigationUrl('file:///Users/pedro/notes.html'),
      'file:///Users/pedro/notes.html',
      'saved local file URLs remain openable',
    );
    assert.equal(normalizeSavedNavigationUrl('javascript:alert(1)'), null, 'saved script URLs are rejected');
    assert.equal(
      searchItems([], 'localhost:3000/app')[0].url,
      'https://localhost:3000/app',
      'bare local development URLs with a port are recognized',
    );
    assert.equal(
      searchItems([], 'some words', false)[0].url,
      'https://www.google.com/search?q=some%20words',
      'unmatched queries offer a web search',
    );
    assert.deepEqual(
      searchItems([], 'nothing found', true),
      [],
      'tab mode never replaces no matches with an external search',
    );
  }
});

test('configurable search-provider catalog behavior', async () => {
  assert.equal(isValidProviderTemplate('https://example.com/search?q=%s'), true, 'valid query templates are accepted');
  assert.equal(isValidProviderTemplate('https://example.com/catalog'), true, 'homepage-only HTTP routes are accepted');
  assert.equal(
    isValidProviderTemplate('https://example.com:invalid/search?q=%s'),
    false,
    'invalid URL ports are rejected before saving a provider',
  );
  assert.equal(searchProviders.length, 107, 'the complete researched catalog is loaded, including existing providers');
  assert.equal(
    searchProviders.find((provider) => provider.id === 'google-maps')?.urlTemplate,
    'https://www.google.com/maps/search/?api=1&query=%s',
    'the production Maps route stays registered',
  );
  assert.equal(searchProviders.find((provider) => provider.id === 'github')?.iconAsset, 'github');
  assert.equal(searchProviders.find((provider) => provider.id === 'bing')?.iconAsset, 'bing');
  assert.equal(searchProviders.find((provider) => provider.id === 'grok')?.iconAsset, 'grok');

  const google = searchProviders.find((provider) => provider.id === 'google');
  assert.ok(google, 'the existing production Google provider remains in the catalog');
  const configured = normalizeSearchProviderSettings({
    providers: [
      { ...google, enabled: false },
      {
        id: 'custom-example-search',
        name: 'Example Search',
        urlTemplate: 'https://example.com/search?q=%s',
        prefixes: ['ex', 'example'],
        enabled: true,
      },
    ],
  });
  assert.equal(
    configured.find((provider) => provider.id === 'google')?.enabled,
    false,
    'built-in providers can be disabled without being removed',
  );
  assert.ok(
    configured.some((provider) => provider.id === 'google'),
    'disabled built-ins remain in settings',
  );
  const enabledProviders = configured.filter((provider) => provider.enabled);
  assert.ok(
    getSearchProviderSuggestions('g', enabledProviders).every((provider) => provider.id !== 'google'),
    'disabled providers do not appear in Command Bar suggestions',
  );
  assert.equal(
    searchItems([], 'g cats', false, true, enabledProviders).some((item) => item.type === 'search'),
    false,
    'disabling the Google fallback removes unmatched-query handoffs',
  );
  const custom = configured.find((provider) => provider.id === 'custom-example-search');
  assert.equal(custom?.builtIn, false, 'custom providers are restored from settings');
  const damagedSettings = normalizeSearchProviderSettings({
    providers: [
      { ...google, prefixes: [], prefix: 'g', aliases: [] },
      { id: 'custom-no-prefix', name: 'Broken', urlTemplate: 'https://example.com?q=%s', prefixes: [] },
    ],
  });
  assert.equal(
    damagedSettings.find((provider) => provider.id === 'google')?.prefix,
    google.prefix,
    'empty built-in prefix overrides restore the catalog triggers',
  );
  assert.equal(
    damagedSettings.some((provider) => provider.id === 'custom-no-prefix'),
    false,
    'custom providers without prefixes are discarded safely',
  );
  assert.equal(
    serializeSearchProviderSettings(searchProviders).providers.length,
    0,
    'unchanged built-ins are not persisted as overrides',
  );
  assert.deepEqual(
    serializeSearchProviderSettings([{ ...google, enabled: false }]).providers.map(({ id }) => id),
    ['google'],
    'only changed built-in providers are persisted',
  );
  assert.equal(
    parseProviderQuery(
      'ex cats',
      configured.filter((provider) => provider.enabled),
    )?.provider.id,
    custom?.id,
    'custom prefixes can route queries',
  );
  assert.equal(
    parseProviderQuery(
      'g cats',
      configured.filter((provider) => provider.enabled),
    ),
    null,
    'disabled providers cannot receive a query handoff',
  );

  const editedGoogle = { ...google, prefixes: ['web'], prefix: 'web', aliases: ['web'] };
  assert.equal(
    parseProviderQuery('web cats', [editedGoogle])?.provider.id,
    google.id,
    'prefix edits apply to the progressive trigger matcher',
  );
  const conflicts = detectProviderPrefixConflicts([
    editedGoogle,
    { ...custom, prefixes: ['website'], prefix: 'website', aliases: ['website'] },
  ]);
  assert.ok(
    conflicts.some((conflict) => conflict.trigger === 'we'),
    'conflicts include generated progressive-prefix overlaps',
  );
  assert.ok(
    conflicts.some((conflict) => conflict.trigger === 'web'),
    'conflicts include exact prefix overlaps',
  );
  assert.equal(
    createProviderSearchItem(custom, 'a & b').url,
    'https://example.com/search?q=a%20%26%20b',
    'provider query URLs encode user input safely',
  );
});

test('command availability and split-view behavior', async () => {
  {
    const actionCommands = getCommands({
      activeTab: { id: 1, windowId: 1, index: 1, pinned: false, groupId: -1, mutedInfo: { muted: false } },
      activeGroup: null,
      tabCountInWindow: 3,
      tabsToRightCount: 1,
      activeGroupTabCount: 0,
      canUnsplitTabs: false,
    });
    assert.equal(
      actionCommands.find((item) => item.id === 'close-other-tabs')?.flow,
      'confirm-close',
      'bulk close other tabs asks for confirmation',
    );
    assert.equal(
      actionCommands.find((item) => item.id === 'close-right-tabs')?.flow,
      'confirm-close',
      'bulk close to the right asks for confirmation',
    );
    const cacheRefresh = actionCommands.find((item) => item.id === 'hard-reload-tab');
    assert.equal(
      cacheRefresh?.title,
      'Clear cache and refresh',
      'the Arc-style cache refresh action follows sentence case',
    );
    assert.match(
      cacheRefresh?.description ?? '',
      /without using the local cache/,
      'the cache refresh description explains that the reload bypasses cache',
    );

    assert.equal(SPLIT_VIEW_ID_NONE, -1, 'Chrome uses -1 as its no-split sentinel');
    assert.equal(
      isTabInSplitView({ splitViewId: SPLIT_VIEW_ID_NONE }),
      false,
      'the no-split sentinel is not treated as a split',
    );
    assert.equal(isTabInSplitView({ splitViewId: 7 }), true, 'a real split ID is recognized');
    assert.equal(isTabInSplitView({}), false, 'missing split metadata is safe on older Chrome versions');
    assert.equal(
      actionCommands.some((item) => item.id === 'unsplit-current-view'),
      false,
      'unsplit is hidden for tabs with no active split',
    );
    const splitCommands = getCommands({
      activeTab: { id: 2, windowId: 1, index: 1, pinned: false, splitViewId: 7 },
      activeGroup: null,
      tabCountInWindow: 2,
      tabsToRightCount: 0,
      activeGroupTabCount: 0,
      canUnsplitTabs: false,
    });
    assert.equal(
      splitCommands.some((item) => item.id === 'unsplit-current-view'),
      false,
      'unsplit is hidden when Chrome has no unsplit API',
    );
    const splitCommandsWithApi = getCommands({
      activeTab: { id: 2, windowId: 1, index: 1, pinned: false, splitViewId: 7 },
      activeGroup: null,
      tabCountInWindow: 2,
      tabsToRightCount: 0,
      activeGroupTabCount: 0,
      canUnsplitTabs: true,
    });
    assert.equal(
      splitCommandsWithApi.some((item) => item.id === 'unsplit-current-view'),
      true,
      'unsplit is offered for an active Split View when Chrome exposes the API',
    );
  }
});

test('tab-name persistence behavior', async () => {
  {
    const now = Date.now();
    const renamed = {
      12: {
        tabId: 12,
        customName: 'Research',
        originalTitle: 'Project notes',
        url: 'https://example.com/notes',
        updatedAt: now - 1000,
        closedAt: now - 500,
      },
    };
    const openNameBesideDuplicate = { 12: { ...renamed['12'], closedAt: undefined } };
    const duplicatePresentBeforeClose = reconcileTabNames(
      openNameBesideDuplicate,
      [{ id: 47, title: 'Project notes', url: 'https://example.com/notes' }],
      now + 1,
    );
    assert.equal(
      duplicatePresentBeforeClose['47'],
      undefined,
      'an open tab name is not reassigned while a close event is pending',
    );
    assert.equal(
      duplicatePresentBeforeClose['12']?.customName,
      'Research',
      'the open tab name remains attached to its original ID during reconciliation',
    );

    const serializedNames = { 12: { ...renamed['12'], closedAt: undefined } };
    const tabNameQueue = new SerialTaskQueue();
    const duplicateTab = [{ id: 47, title: 'Project notes', url: 'https://example.com/notes' }];
    let startListing;
    let releaseListing;
    const listingStarted = new Promise((resolve) => {
      startListing = resolve;
    });
    const waitForListing = new Promise((resolve) => {
      releaseListing = resolve;
    });
    const listOperation = tabNameQueue.enqueue(async () => {
      const snapshot = structuredClone(serializedNames);
      startListing();
      await waitForListing;
      const reconciled = reconcileTabNames(snapshot, duplicateTab, now + 1);
      for (const key of Object.keys(serializedNames)) delete serializedNames[key];
      Object.assign(serializedNames, reconciled);
    });
    await listingStarted;
    let closeOperationStarted = false;
    const closeOperation = tabNameQueue.enqueue(async () => {
      closeOperationStarted = true;
      assert.equal(markTabNameClosed(serializedNames, 12, now + 2, duplicateTab), true);
    });
    assert.equal(closeOperationStarted, false, 'the close mutation waits for the in-flight list reconciliation');
    releaseListing();
    await Promise.all([listOperation, closeOperation]);
    assert.equal(
      serializedNames['47'],
      undefined,
      'the overlapping list/close sequence does not rename the existing duplicate',
    );
    const serializedStaleName = Object.entries(serializedNames).find(([key]) => key.startsWith('stale:'))?.[1];
    assert.equal(serializedStaleName?.customName, 'Research', 'the overlapping sequence preserves the closed tab name');
    assert.deepEqual(
      serializedStaleName?.excludedTabIdsAtClose,
      [47],
      'the close-time candidate exclusion survives the overlapping list',
    );

    const closedTabName = { 12: { ...renamed['12'], closedAt: undefined } };
    assert.equal(
      markTabNameClosed(closedTabName, 12, now),
      true,
      'closing a named tab moves its record into the stale-key namespace',
    );
    assert.equal(
      closedTabName['12'],
      undefined,
      'a closed tab name is no longer kept under its reusable numeric tab ID',
    );
    const restoredAfterClose = reconcileTabNames(
      closedTabName,
      [{ id: 46, title: 'Project notes', url: 'https://example.com/notes' }],
      now + 1,
    );
    assert.equal(
      restoredAfterClose['46']?.customName,
      'Research',
      'a restored tab receives its unique custom name after the old tab closes',
    );

    const closedBesideDuplicate = { 12: { ...renamed['12'], closedAt: undefined } };
    markTabNameClosed(closedBesideDuplicate, 12, now, [
      { id: 47, title: 'Project notes', url: 'https://example.com/notes' },
    ]);
    const duplicateStillOpen = reconcileTabNames(
      closedBesideDuplicate,
      [{ id: 47, title: 'Project notes', url: 'https://example.com/notes' }],
      now + 1,
    );
    assert.equal(
      duplicateStillOpen['47'],
      undefined,
      'a tab that existed at closure does not inherit the closed tab name',
    );
    const originalRestoredBesideDuplicate = reconcileTabNames(
      duplicateStillOpen,
      [
        { id: 47, title: 'Project notes', url: 'https://example.com/notes' },
        { id: 48, title: 'Project notes', url: 'https://example.com/notes' },
      ],
      now + 2,
    );
    assert.equal(
      originalRestoredBesideDuplicate['47'],
      undefined,
      'the pre-existing duplicate remains unnamed after restoration',
    );
    assert.equal(
      originalRestoredBesideDuplicate['48']?.customName,
      'Research',
      'the restored tab receives the closed tab name',
    );
    const afterBrowserRestart = reconcileTabNames(
      duplicateStillOpen,
      [{ id: 47, title: 'Project notes', url: 'https://example.com/notes' }],
      now + 3,
      undefined,
      true,
    );
    assert.equal(
      afterBrowserRestart['47']?.customName,
      'Research',
      'close-time tab IDs are discarded when identity recovery spans a browser restart',
    );

    const restoredName = reconcileTabNames(
      renamed,
      [{ id: 44, title: 'Project notes', url: 'https://example.com/notes' }],
      now,
    );
    assert.equal(restoredName['44']?.customName, 'Research', 'a unique URL/title match restores a custom tab name');
    assert.equal(restoredName['12'], undefined, 'a restored name is removed from its stale tab ID');

    const restoredAfterDynamicTitle = reconcileTabNames(
      renamed,
      [{ id: 49, title: 'Project notes · updated', url: 'https://example.com/notes' }],
      now,
    );
    assert.equal(
      restoredAfterDynamicTitle['49']?.customName,
      'Research',
      'a unique URL restores a name when a page changes its title during restart',
    );
    assert.equal(
      restoredAfterDynamicTitle['49']?.originalTitle,
      'Project notes · updated',
      'the restored name records the page title after navigation',
    );

    const stripOverrideActive = {
      55: {
        tabId: 55,
        customName: 'Research',
        originalTitle: 'Project notes',
        url: 'https://example.com/notes',
        updatedAt: now,
        showInTabStrip: true,
        tabStripOrigin: 'https://example.com',
      },
    };
    const stripTitlePreserved = reconcileTabNames(
      stripOverrideActive,
      [{ id: 55, title: 'Research', url: 'https://example.com/notes' }],
      now,
    );
    assert.equal(
      stripTitlePreserved['55']?.originalTitle,
      'Project notes',
      'an active tab-strip override does not replace the stored page title with the custom name',
    );

    const stripRestoredByUrl = reconcileTabNames(
      {
        'stale:55:1:1': {
          ...stripOverrideActive[55],
          closedAt: now,
        },
      },
      [{ id: 56, title: 'Research', url: 'https://example.com/notes' }],
      now,
    );
    assert.equal(stripRestoredByUrl['56']?.customName, 'Research', 'URL-only restore still reattaches a strip name');
    assert.equal(
      stripRestoredByUrl['56']?.originalTitle,
      'Project notes',
      'URL-only restore keeps the real page title when Chrome still reports the custom strip title',
    );
    assert.equal(stripRestoredByUrl['56']?.showInTabStrip, true, 'strip opt-in survives unique reattachment');

    const ambiguousName = reconcileTabNames(
      renamed,
      [
        { id: 45, title: 'Project notes', url: 'https://example.com/notes' },
        { id: 46, title: 'Project notes', url: 'https://example.com/notes' },
      ],
      now,
    );
    assert.equal(ambiguousName['45'], undefined, 'ambiguous duplicate tabs do not receive a possibly incorrect name');
    assert.equal(
      ambiguousName['12']?.customName,
      'Research',
      'the original metadata is kept when reattachment is ambiguous',
    );

    const dualTitleAmbiguous = reconcileTabNames(
      {
        'stale:12:1:1': {
          tabId: 12,
          customName: 'Research',
          originalTitle: 'Project notes',
          url: 'https://example.com/notes',
          updatedAt: now,
          closedAt: now,
          showInTabStrip: true,
          tabStripOrigin: 'https://example.com',
        },
      },
      [
        { id: 45, title: 'Research', url: 'https://example.com/notes' },
        { id: 46, title: 'Project notes', url: 'https://example.com/notes' },
      ],
      now,
    );
    assert.equal(
      dualTitleAmbiguous['45'],
      undefined,
      'a tab reporting the custom strip title does not claim the name when another tab reports the original',
    );
    assert.equal(
      dualTitleAmbiguous['46'],
      undefined,
      'a tab reporting the original title does not claim the name when another tab reports the custom strip title',
    );
    assert.equal(
      dualTitleAmbiguous['stale:12:1:1']?.customName,
      'Research',
      'dual-title session restore leaves the name unattached when both tabs qualify',
    );

    const reverseDualTitleAmbiguous = reconcileTabNames(
      {
        'stale:12:1:1': {
          tabId: 12,
          customName: 'Research',
          originalTitle: 'Project notes',
          url: 'https://example.com/notes',
          updatedAt: now,
          closedAt: now,
          showInTabStrip: true,
          tabStripOrigin: 'https://example.com',
        },
        'stale:13:1:1': {
          tabId: 13,
          customName: 'Draft',
          originalTitle: 'Research',
          url: 'https://example.com/notes',
          updatedAt: now,
          closedAt: now,
          showInTabStrip: true,
          tabStripOrigin: 'https://example.com',
        },
      },
      [{ id: 45, title: 'Research', url: 'https://example.com/notes' }],
      now,
    );
    assert.equal(
      reverseDualTitleAmbiguous['45'],
      undefined,
      'a tab that matches one record’s custom title and another’s original title stays unattached',
    );
    assert.equal(
      reverseDualTitleAmbiguous['stale:12:1:1']?.customName,
      'Research',
      'the custom-title record remains when a tab also matches another record’s original title',
    );
    assert.equal(
      reverseDualTitleAmbiguous['stale:13:1:1']?.customName,
      'Draft',
      'the original-title record remains when a tab also matches another record’s custom title',
    );

    const distinctCustomSameOriginal = reconcileTabNames(
      {
        'stale:12:1:1': {
          tabId: 12,
          customName: 'Alpha',
          originalTitle: 'Project notes',
          url: 'https://example.com/notes',
          updatedAt: now,
          closedAt: now,
          showInTabStrip: true,
          tabStripOrigin: 'https://example.com',
        },
        'stale:13:1:1': {
          tabId: 13,
          customName: 'Beta',
          originalTitle: 'Project notes',
          url: 'https://example.com/notes',
          updatedAt: now,
          closedAt: now,
          showInTabStrip: true,
          tabStripOrigin: 'https://example.com',
        },
      },
      [
        { id: 45, title: 'Alpha', url: 'https://example.com/notes' },
        { id: 46, title: 'Beta', url: 'https://example.com/notes' },
      ],
      now,
    );
    assert.equal(
      distinctCustomSameOriginal['45']?.customName,
      'Alpha',
      'distinct custom titles reattach when they uniquely identify restored tabs that share an original title',
    );
    assert.equal(
      distinctCustomSameOriginal['46']?.customName,
      'Beta',
      'the second distinct custom title reattaches to its matching restored tab',
    );

    const customTitleOffStripOrigin = reconcileTabNames(
      {
        'stale:12:1:1': {
          tabId: 12,
          customName: 'Research',
          originalTitle: 'Project notes',
          url: 'https://other.example/notes',
          updatedAt: now,
          closedAt: now,
          showInTabStrip: true,
          tabStripOrigin: 'https://example.com',
        },
      },
      [
        { id: 45, title: 'Research', url: 'https://other.example/notes' },
        { id: 46, title: 'Unrelated', url: 'https://other.example/notes' },
      ],
      now,
    );
    assert.equal(
      customTitleOffStripOrigin['45'],
      undefined,
      'a custom title on a different origin than tabStripOrigin is not an exact-match candidate',
    );
    assert.equal(
      customTitleOffStripOrigin['46'],
      undefined,
      'URL-only remains ambiguous when an off-origin custom title coincides with one tab',
    );
    assert.equal(
      customTitleOffStripOrigin['stale:12:1:1']?.customName,
      'Research',
      'off-origin custom-title coincidence leaves the name unattached',
    );

    const ambiguousUrl = reconcileTabNames(
      renamed,
      [
        { id: 52, title: 'Project notes · updated', url: 'https://example.com/notes' },
        { id: 53, title: 'Project notes · another window', url: 'https://example.com/notes' },
      ],
      now,
    );
    assert.equal(ambiguousUrl['52'], undefined, 'a shared URL does not attach a name to one of multiple tabs');
    assert.equal(ambiguousUrl['53'], undefined, 'duplicate URLs remain unnamed when the match is ambiguous');
    assert.equal(
      ambiguousUrl['12']?.customName,
      'Research',
      'ambiguous URL metadata remains available for a later unique match',
    );

    const sameIdAfterRestart = reconcileTabNames(
      renamed,
      [{ id: 12, title: 'Different page', url: 'https://other.example/' }],
      now,
      undefined,
      true,
    );
    assert.equal(sameIdAfterRestart['12'], undefined, 'a reused tab ID cannot attach a stale name to a different page');
    assert.ok(
      Object.values(sameIdAfterRestart).some((name) => name.customName === 'Research'),
      'unmatched restart metadata remains available for a later unique match',
    );

    const sameIdExactRestore = reconcileTabNames(
      renamed,
      [{ id: 12, title: 'Project notes', url: 'https://example.com/notes' }],
      now,
      undefined,
      true,
    );
    assert.equal(
      sameIdExactRestore['12']?.customName,
      'Research',
      'same-ID restored tabs also require an exact identity match',
    );

    const activeName = reconcileTabNames(
      {
        12: { ...renamed['12'], tabId: 12 },
      },
      [{ id: 12, title: 'Updated page title', url: 'https://example.com/renamed' }],
      now,
    );
    assert.equal(activeName['12']?.url, 'https://example.com/renamed', 'active tab metadata follows navigation');
    assert.equal(
      activeName['12']?.originalTitle,
      'Updated page title',
      'active tab metadata follows dynamic page titles',
    );
    assert.equal(activeName['12']?.customName, 'Research', 'a long-lived active name is not discarded');

    const expired = reconcileTabNames(renamed, [], now + 91 * 24 * 60 * 60 * 1000);
    assert.equal(expired['12'], undefined, 'closed tab-name metadata expires after its retention period');

    const expiredBeforeRestore = reconcileTabNames(
      renamed,
      [{ id: 54, title: 'Project notes', url: 'https://example.com/notes' }],
      now + 91 * 24 * 60 * 60 * 1000,
    );
    assert.equal(
      expiredBeforeRestore['54'],
      undefined,
      'expired closed-tab names are not restored when the same page is opened later',
    );

    const longLivedTabClosedRecently = reconcileTabNames(
      {
        12: { ...renamed['12'], updatedAt: now - 120 * 24 * 60 * 60 * 1000, closedAt: now - 1000 },
      },
      [],
      now,
    );
    assert.equal(
      longLivedTabClosedRecently['12']?.customName,
      'Research',
      'closed-tab retention starts at closure, not last rename',
    );

    const longLivedOpenTabAmbiguous = reconcileTabNames(
      {
        12: { ...renamed['12'], updatedAt: now - 120 * 24 * 60 * 60 * 1000, closedAt: undefined },
      },
      [
        { id: 47, title: 'Project notes', url: 'https://example.com/notes' },
        { id: 48, title: 'Project notes', url: 'https://example.com/notes' },
      ],
      now,
      undefined,
      true,
    );
    assert.ok(
      Object.values(longLivedOpenTabAmbiguous).some((name) => name.customName === 'Research'),
      'an ambiguous open-tab name does not expire because it was created over 90 days ago',
    );
  }
});

test('theme registry and presentation behavior', async () => {
  {
    const luminance = (hex) => {
      const channels = hex
        .match(/[a-f\d]{2}/gi)
        .map((part) => parseInt(part, 16) / 255)
        .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const contrast = (first, second) => {
      const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
      return (values[0] + 0.05) / (values[1] + 0.05);
    };
    for (const palette of themeRegistry) {
      assert.equal(
        typeof Object.getOwnPropertyDescriptor(palette, 'light')?.get,
        'function',
        `${palette.name} light tokens are generated on demand`,
      );
      assert.equal(
        typeof Object.getOwnPropertyDescriptor(palette, 'dark')?.get,
        'function',
        `${palette.name} dark tokens are generated on demand`,
      );
      assert.deepEqual(
        Object.keys(palette.light).sort(),
        [...themeTokenNames].sort(),
        `${palette.name} light theme includes exactly the shared tokens`,
      );
      assert.deepEqual(
        Object.keys(palette.dark).sort(),
        [...themeTokenNames].sort(),
        `${palette.name} dark theme includes exactly the shared tokens`,
      );
      for (const appearance of ['light', 'dark']) {
        assert.equal(
          palette.preview[appearance].background,
          palette[appearance]['--cc-bg'],
          `${palette.name} ${appearance} swatch matches its rendered background`,
        );
        assert.equal(
          palette.preview[appearance].accent,
          palette[appearance]['--cc-accent'],
          `${palette.name} ${appearance} swatch matches its contrast-corrected accent`,
        );
      }
      for (const scheme of [palette.light, palette.dark]) {
        assert.ok(
          contrast(scheme['--cc-border-strong'], scheme['--cc-bg']) >= 3,
          `${palette.name} scrollbar thumb meets WCAG 1.4.11 against the settings surface`,
        );
        const textSurfaces = [
          scheme['--cc-bg'],
          scheme['--cc-panel'],
          scheme['--cc-panel-raised'],
          scheme['--cc-input'],
          scheme['--cc-selection'],
          scheme['--cc-accent-soft'],
        ];
        for (const surface of textSurfaces) {
          for (const foreground of [scheme['--cc-text'], scheme['--cc-muted'], scheme['--cc-subtle']]) {
            assert.ok(
              contrast(foreground, surface) >= 4.5,
              `${palette.name} ${foreground} contrast is at least WCAG AA on ${surface}`,
            );
          }
        }
        assert.ok(
          contrast(scheme['--cc-accent-contrast'], scheme['--cc-accent']) >= 4.5,
          `${palette.name} action contrast is at least WCAG AA`,
        );
        assert.ok(
          contrast(scheme['--cc-accent'], scheme['--cc-panel']) >= 4.5,
          `${palette.name} accent text contrasts on its panel`,
        );
        assert.ok(
          contrast(scheme['--cc-accent'], scheme['--cc-accent-soft']) >= 4.5,
          `${palette.name} selected accent text contrasts on its surface`,
        );
        assert.ok(
          contrast(scheme['--cc-accent'], scheme['--cc-selection']) >= 4.5,
          `${palette.name} selected icon accent contrasts on its selection`,
        );
        assert.ok(
          contrast(scheme['--cc-danger'], scheme['--cc-panel']) >= 4.5,
          `${palette.name} destructive text contrasts on its panel`,
        );
        assert.ok(
          contrast(scheme['--cc-success'], scheme['--cc-panel']) >= 4.5,
          `${palette.name} success text contrasts on its panel`,
        );
        for (const surface of [
          scheme['--cc-bg'],
          scheme['--cc-panel'],
          scheme['--cc-selection'],
          scheme['--cc-accent-soft'],
        ]) {
          assert.ok(
            contrast(scheme['--cc-focus'], surface) >= 3,
            `${palette.name} focus indicator meets WCAG 1.4.11 on ${surface}`,
          );
        }
        for (const surface of [scheme['--cc-panel'], scheme['--cc-panel-raised'], scheme['--cc-input']]) {
          assert.ok(
            contrast(scheme['--cc-control-border'], surface) >= 3,
            `${palette.name} control border meets WCAG 1.4.11 on ${surface}`,
          );
        }
      }
    }
    assert.equal(
      new Set(themeRegistry.map((palette) => palette.id)).size,
      themeRegistry.length,
      'palette IDs are unique',
    );
    assert.equal(defaultThemePreferences.palette, 'plain', 'Plain is the default black-and-white palette');
    assert.equal(
      defaultThemePreferences.windowMode,
      'expanded',
      'Expanded preserves the existing results-first opening behavior',
    );
    assert.equal(
      normalizeThemePreferences({ palette: 'plain', windowMode: 'compact' }).windowMode,
      'compact',
      'Compact window mode persists through preference normalization',
    );
    assert.equal(
      normalizeThemePreferences({ palette: 'plain' }).windowMode,
      'expanded',
      'older preferences default to Expanded',
    );
    const oceanPalette = themeRegistry.find((palette) => palette.id === 't3-ocean');
    assert.equal(
      oceanPalette.preview.light.background,
      '#f5f7f8',
      'Ocean light surfaces use the T3 Code palette colors',
    );
    assert.equal(oceanPalette.preview.dark.background, '#17212b', 'Ocean dark surfaces use the T3 Code palette colors');
    assert.equal(
      oceanPalette.preview.light.accent,
      oceanPalette.light['--cc-accent'],
      'Ocean light swatch matches its contrast-corrected accent',
    );
    assert.equal(
      oceanPalette.preview.dark.accent,
      oceanPalette.dark['--cc-accent'],
      'Ocean dark swatch matches its contrast-corrected accent',
    );
    for (const paletteId of [
      'tobacco',
      'cursor-dark',
      'cursor-midnight',
      'vscode-dark-vs',
      'dracula',
      'catppuccin',
      'aurora',
      'gruvbox',
      'nordic',
      't3-code',
      't3-ocean',
    ]) {
      assert.ok(
        themeRegistry.some((palette) => palette.id === paletteId),
        `${paletteId} is available in the theme picker`,
      );
    }
    for (const removedPalette of [
      'abyss',
      'night-blue',
      'claude',
      'brutalist',
      'sakura',
      'chalk',
      'parchment',
      'solarized-dark',
      'solarized-light',
      'cursor-light',
      'vscode-dark-modern',
      'raycast',
    ]) {
      assert.equal(
        themeRegistry.some((palette) => palette.id === removedPalette),
        false,
        `${removedPalette} has been removed from the theme picker`,
      );
    }
    assert.equal(
      normalizeThemePreferences({ palette: 'slate' }).palette,
      'plain',
      'legacy Slate preferences migrate to Plain',
    );
    for (const [oldPalette, replacement] of Object.entries({
      clay: 'tobacco',
      claude: 'tobacco',
      abyss: 'aurora',
      'night-blue': 't3-ocean',
      'solarized-dark': 't3-ocean',
      'solarized-light': 'tobacco',
      'cursor-light': 't3-code',
      'vscode-dark-modern': 'vscode-dark-vs',
      brutalist: 'plain',
      sakura: 'catppuccin',
      chalk: 't3-code',
      parchment: 'tobacco',
    })) {
      assert.equal(
        normalizeThemePreferences({ palette: oldPalette }).palette,
        replacement,
        `${oldPalette} preference migrates to ${replacement}`,
      );
    }
    assert.equal(isOverlayPage('https://example.com'), true, 'regular websites support the injected command surfaces');
    assert.equal(isOverlayPage('chrome://settings/'), false, 'Chrome settings cannot host an injected surface');
    assert.equal(
      isOverlayPage('https://chromewebstore.google.com/'),
      false,
      'Chrome Web Store pages cannot host an injected surface',
    );
    assert.equal(
      isOverlayPage('https://chrome.google.com/webstore/category/extensions'),
      false,
      'legacy Chrome Web Store pages cannot host an injected surface',
    );
    assert.equal(
      displayDetails({
        type: 'command',
        id: 'reload',
        title: 'Reload tab',
        description: 'Reload page',
        category: 'Browser',
        action: 'tabs:reload',
        icon: '↻',
      }),
      '',
      'browser actions show their title without a description',
    );
    assert.equal(
      displayDetails({
        type: 'bookmark',
        id: 'bookmark',
        title: 'Saved page',
        subtitle: 'https://example.com/path',
        url: 'https://example.com/path',
        icon: '☆',
      }),
      '',
      'bookmarks omit their full address from the secondary line',
    );
    assert.equal(
      displayDetails({ type: 'url', id: 'url', title: 'example.com', url: 'https://example.com/', icon: '↗' }),
      '',
      'direct navigation does not repeat the address',
    );
    for (const token of themeTokenNames) {
      assert.ok(themeRegistry[0].dark[token], `${token} has a default dark-palette value`);
    }
  }
});

test('background message and command contracts', async () => {
  {
    const makeEvent = () => ({
      listeners: [],
      addListener(listener) {
        this.listeners.push(listener);
      },
      removeListener(listener) {
        this.listeners = this.listeners.filter((candidate) => candidate !== listener);
      },
    });
    const localStore = {};
    const sessionStore = {};
    const localWrites = [];
    const readStore = (store, keys) => {
      const requested = typeof keys === 'string' ? [keys] : keys;
      return structuredClone(Object.fromEntries(requested.map((key) => [key, store[key]])));
    };
    const writeStore = (store, values) => {
      Object.assign(store, structuredClone(values));
      if (store === localStore) localWrites.push(values);
      return Promise.resolve();
    };
    const browserEvents = {
      onActivated: makeEvent(),
      onRemoved: makeEvent(),
      onUpdated: makeEvent(),
      onCreated: makeEvent(),
      onMoved: makeEvent(),
      onAttached: makeEvent(),
      onDetached: makeEvent(),
    };
    const permissionEvents = { onAdded: makeEvent(), onRemoved: makeEvent() };
    const runtimeMessages = makeEvent();
    const installedEvents = { onInstalled: makeEvent(), onStartup: makeEvent() };
    const actionCalls = [];
    const waitForFallbackPopupRoute = async (tabId, popup) => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const fallbackIndex = actionCalls.findIndex((call) => call.type === 'createWindow');
        if (
          fallbackIndex >= 0 &&
          actionCalls
            .slice(fallbackIndex + 1)
            .some((call) => call.type === 'setPopup' && call.tabId === tabId && call.popup === popup)
        ) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      assert.fail(`Toolbar popup route ${JSON.stringify(popup)} was not restored after fallback window creation`);
    };
    let activeTabQuery;
    const privilegedMutations = [];
    let permissionWindowOptions;
    let overlayOpenResponse = { success: true };
    let failPopupOpen = false;
    let activeBackgroundTab = { id: 42, title: 'Shortcut settings', url: 'chrome://extensions/shortcuts', windowId: 1 };
    const startupTabs = [
      activeBackgroundTab,
      { id: 9, title: 'Example tab', url: 'https://example.test/', windowId: 1 },
    ];
    globalThis.chrome = {
      action: {
        onClicked: makeEvent(),
        openPopup: async () => {
          actionCalls.push({ type: 'openPopup' });
          if (failPopupOpen) throw new Error('Native popup unavailable');
        },
        setPopup: async (details) => {
          actionCalls.push({ type: 'setPopup', ...details });
        },
      },
      commands: { onCommand: makeEvent() },
      runtime: {
        ...installedEvents,
        id: 'test',
        onMessage: runtimeMessages,
        getURL: (url) => `chrome-extension://test/${url}`,
        sendMessage: async () => undefined,
      },
      storage: {
        local: { get: async (keys) => readStore(localStore, keys), set: (values) => writeStore(localStore, values) },
        session: {
          get: async (keys) => readStore(sessionStore, keys),
          set: (values) => writeStore(sessionStore, values),
          remove: async () => undefined,
        },
      },
      tabs: {
        ...browserEvents,
        update: async (...args) => {
          privilegedMutations.push(args);
        },
        remove: async (...args) => {
          privilegedMutations.push(args);
        },
        get: async (id) =>
          id === activeBackgroundTab.id
            ? activeBackgroundTab
            : { id, url: 'https://example.test/old', title: 'Old title', windowId: 1, index: 0 },
        sendMessage: async (tabId, message) => {
          if (message.action === 'overlay:open') {
            actionCalls.push({ type: 'overlayOpen', tabId, mode: message.mode });
            return overlayOpenResponse;
          }
          if (message.action === 'overlay:surface-status') return { open: false };
          return undefined;
        },
        query: async (queryInfo) => {
          if (queryInfo?.active) {
            activeTabQuery = queryInfo;
            return [activeBackgroundTab];
          }
          return startupTabs;
        },
      },
      permissions: { ...permissionEvents, getAll: async () => ({ permissions: [] }) },
      scripting: { executeScript: async () => undefined },
      windows: {
        getLastFocused: async (filter) => {
          assert.deepEqual(filter, { windowTypes: ['normal'] }, 'active-tab lookup excludes extension popup windows');
          return { id: 1, type: 'normal' };
        },
        create: async (options) => {
          permissionWindowOptions = options;
          actionCalls.push({ type: 'createWindow', options });
          return { id: 99 };
        },
        getAll: async () => [{ id: 1 }],
      },
    };
    await server.ssrLoadModule(`/${artifacts.background.entry}`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
      actionCalls.filter((call) => call.type === 'setPopup'),
      [],
      'a cold worker activation does not configure the toolbar action across every open tab',
    );

    for (const [event, name] of [
      [installedEvents.onInstalled, 'installation'],
      [installedEvents.onStartup, 'browser startup'],
    ]) {
      actionCalls.length = 0;
      event.listeners[0]();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const configuredPopups = actionCalls
        .filter((call) => call.type === 'setPopup')
        .map(({ tabId, popup }) => ({ tabId, popup }))
        .sort((left, right) => left.tabId - right.tabId);
      assert.deepEqual(
        configuredPopups,
        [
          { tabId: activeBackgroundTab.id, popup: artifacts.popupHtml },
          { tabId: 9, popup: '' },
        ].sort((left, right) => left.tabId - right.tabId),
        `${name} configures the popup for each restricted and ordinary tab`,
      );
    }

    actionCalls.length = 0;
    browserEvents.onActivated.listeners[0]({ tabId: activeBackgroundTab.id });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      actionCalls.some(
        (call) =>
          call.type === 'setPopup' && call.tabId === activeBackgroundTab.id && call.popup === artifacts.popupHtml,
      ),
      'Chrome-native pages configure the extension action to open the Command Bar popup',
    );

    actionCalls.length = 0;
    const commandListener = globalThis.chrome.commands.onCommand.listeners[0];
    commandListener('open-tab-switcher', activeBackgroundTab);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      !actionCalls.some((call) => call.type === 'openPopup' || call.type === 'createWindow'),
      'the Tab Switcher shortcut does not open a popup on Chrome-native pages',
    );
    assert.deepEqual(
      actionCalls.filter((call) => call.type === 'overlayOpen'),
      [{ type: 'overlayOpen', tabId: 9, mode: 'tabs' }],
      'the Tab Switcher shortcut on Chrome-native pages sends overlay:open to the previous injectable tab',
    );
    assert.deepEqual(
      actionCalls.filter((call) => call.type === 'setPopup').map(({ tabId, popup }) => ({ tabId, popup })),
      [{ tabId: 9, popup: '' }],
      'the Tab Switcher shortcut on Chrome-native pages clears the popup on the previous injectable tab',
    );
    assert.deepEqual(
      privilegedMutations.splice(0),
      [[9, { active: true }]],
      'the Tab Switcher shortcut on Chrome-native pages switches to the previous injectable tab',
    );
    assert.equal(
      sessionStore.nextPaletteMode,
      undefined,
      'a blocked native-page Tab Switcher launch does not queue a popup',
    );

    commandListener('open-command-palette', activeBackgroundTab);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      actionCalls.some((call) => call.type === 'openPopup'),
      'the Command Bar shortcut opens its popup on Chrome-native pages',
    );
    assert.equal(sessionStore.nextPaletteMode, 'commands', 'the native-page popup receives Command Bar mode');

    actionCalls.length = 0;
    globalThis.chrome.action.onClicked.listeners[0](activeBackgroundTab);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      actionCalls.some(
        (call) =>
          call.type === 'setPopup' && call.tabId === activeBackgroundTab.id && call.popup === artifacts.popupHtml,
      ),
      'a warm toolbar click on a Chrome-native page restores its popup route',
    );
    assert.ok(actionCalls.some((call) => call.type === 'openPopup'));
    assert.equal(sessionStore.nextPaletteMode, 'commands');
    assert.equal(
      actionCalls.filter((call) => call.type === 'setPopup' && call.tabId === activeBackgroundTab.id).at(-1)?.popup,
      artifacts.popupHtml,
      'the restricted-page popup route remains configured after opening the fallback',
    );

    activeBackgroundTab.url = 'https://example.test/current';
    overlayOpenResponse = { success: false };
    failPopupOpen = true;
    actionCalls.length = 0;
    globalThis.chrome.action.onClicked.listeners[0](activeBackgroundTab);
    await waitForFallbackPopupRoute(activeBackgroundTab.id, '');
    assert.ok(actionCalls.some((call) => call.type === 'openPopup'));
    assert.ok(actionCalls.some((call) => call.type === 'createWindow'));
    assert.equal(
      actionCalls.filter((call) => call.type === 'setPopup' && call.tabId === activeBackgroundTab.id).at(-1)?.popup,
      '',
      'an eligible page restores toolbar-click routing after the popup fallback fails',
    );
    activeBackgroundTab.url = 'chrome://extensions/shortcuts';
    overlayOpenResponse = { success: true };
    failPopupOpen = false;

    const updatedListener = browserEvents.onUpdated.listeners.at(-1);
    updatedListener(
      9,
      { title: 'Unrenamed tab changed' },
      { id: 9, title: 'Unrenamed tab changed', url: 'https://example.test/' },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(localWrites.length, 0, 'unrenamed tab title changes do not write extension storage');

    const messageHandler = runtimeMessages.listeners[0];
    const currentTabResponse = await new Promise((resolve) => {
      messageHandler({ action: 'tabs:current' }, { id: 'test' }, resolve);
    });
    assert.equal(
      currentTabResponse.success && currentTabResponse.data.id,
      activeBackgroundTab.id,
      'the active-tab lookup reads from the last normal browser window',
    );
    assert.deepEqual(
      activeTabQuery,
      { active: true, windowId: 1 },
      'the active-tab query is scoped to the normal browser window',
    );

    for (const [action, field] of [
      ['tabs:copy-url', 'url'],
      ['tabs:copy-title', 'title'],
    ]) {
      const copyResponse = await new Promise((resolve) => messageHandler({ action }, { id: 'test' }, resolve));
      assert.equal(copyResponse.success, true, `${action} accepts the active-tab command without an ID`);
      assert.equal(copyResponse.data, activeBackgroundTab[field] ?? '', `${action} resolves the active tab`);
      const explicitCopyResponse = await new Promise((resolve) =>
        messageHandler({ action, tabId: 7 }, { id: 'test' }, resolve),
      );
      assert.equal(explicitCopyResponse.success, true, `${action} still supports an explicit tab`);
      assert.equal(explicitCopyResponse.data, field === 'url' ? 'https://example.test/old' : 'Old title');
      const invalidCopyResponse = await new Promise((resolve) =>
        messageHandler({ action, tabId: '7' }, { id: 'test' }, resolve),
      );
      assert.equal(invalidCopyResponse.success, false, `${action} rejects invalid explicit IDs`);
    }

    const permissionPromptResponse = await new Promise((resolve) => {
      messageHandler({ action: 'permissions:open-request', permissions: ['history'] }, { id: 'test' }, resolve);
    });
    assert.equal(
      permissionPromptResponse.success && permissionPromptResponse.data,
      true,
      'overlay permission requests open an extension-owned prompt',
    );
    const permissionPromptUrl = new URL(permissionWindowOptions.url);
    assert.equal(permissionPromptUrl.searchParams.get('mode'), 'permission-request');
    assert.deepEqual(
      permissionPromptUrl.searchParams.getAll('permissions'),
      ['history'],
      'the permission prompt receives only the requested optional permissions',
    );

    for (const [payload, sender] of [
      [null, { id: 'test' }],
      [[], { id: 'test' }],
      [{ action: 'tabs:current' }, { id: 'other' }],
      [{ action: 'tabs:current' }, { id: 'test', tab: { id: 7 }, frameId: 1 }],
      [{ action: 'tabs:rename', tabId: '7', name: 'Bad' }, { id: 'test' }],
      [{ action: 'tabs:rename', tabId: -1, name: 'Bad' }, { id: 'test' }],
      [{ action: 'tabs:pin', tabId: 7, pinned: 'false' }, { id: 'test' }],
      [{ action: 'permissions:open-request', permissions: ['tabs'] }, { id: 'test' }],
      [{ action: 'unsupported:action' }, { id: 'test' }],
    ]) {
      const response = await new Promise((resolve) => messageHandler(payload, sender, resolve));
      assert.equal(response.success, false, 'invalid messages are rejected before any privileged operation');
    }

    assert.equal(privilegedMutations.length, 0, 'rejected payloads never reach tab mutations');

    const renameResponse = await new Promise((resolve) => {
      messageHandler({ action: 'tabs:rename', tabId: 7, name: 'Research' }, { id: 'test' }, resolve);
    });
    assert.equal(renameResponse.success, true, 'the background accepts a tab rename');
    assert.equal(localStore.renamedTabs['7'].customName, 'Research', 'custom names are stored as extension metadata');

    chrome.tabs.get = async (id) =>
      id === 7
        ? { id: 7, title: 'Updated title', url: 'https://example.test/new', windowId: 1, index: 0 }
        : id === activeBackgroundTab.id
          ? activeBackgroundTab
          : { id, url: 'https://example.test/old', title: 'Old title', windowId: 1, index: 0 };
    updatedListener(
      7,
      { title: 'Updated title', url: 'https://example.test/new' },
      {
        id: 7,
        title: 'Updated title',
        url: 'https://example.test/new',
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(localStore.renamedTabs['7'].customName, 'Research', 'navigation keeps the custom tab name');
    assert.equal(
      localStore.renamedTabs['7'].originalTitle,
      'Updated title',
      'navigation updates the stored original title',
    );
    assert.equal(
      localStore.renamedTabs['7'].url,
      'https://example.test/new',
      'navigation updates the stored original URL',
    );

    const browserCalls = [];
    const recordBrowserCall = async (...args) => {
      browserCalls.push(args);
      return true;
    };
    Object.assign(chrome.tabs, {
      create: recordBrowserCall,
      reload: recordBrowserCall,
      goBack: recordBrowserCall,
      goForward: recordBrowserCall,
      getZoom: async () => 1,
      setZoom: recordBrowserCall,
      duplicate: async () => ({ id: 100 }),
      unsplit: recordBrowserCall,
      ungroup: recordBrowserCall,
    });
    chrome.windows.update = recordBrowserCall;
    chrome.sessions = { restore: recordBrowserCall };
    chrome.tabGroups = { update: recordBrowserCall };
    const dispatchedCommands = new Set();
    for (const toggled of [false, true]) {
      activeBackgroundTab = {
        id: 42,
        title: 'Contract tab',
        url: 'https://contract.test/',
        windowId: 1,
        index: 0,
        groupId: 3,
        splitViewId: 4,
        pinned: toggled,
        mutedInfo: { muted: toggled },
      };
      const group = { id: 3, windowId: 1, title: 'Contract group', color: 'blue', collapsed: toggled };
      const registeredCommands = getCommands({
        activeTab: activeBackgroundTab,
        activeGroup: group,
        tabCountInWindow: 2,
        tabsToRightCount: 1,
        activeGroupTabCount: 2,
        canUnsplitTabs: true,
      });
      for (const item of registeredCommands.filter((item) => item.action)) {
        assert.ok(!item.flow || item.flow === 'confirm-close', `${item.id}: add a contract for its new flow`);
        const payload = item.id === 'toggle-tab-group' ? { groupId: group.id, collapsed: !group.collapsed } : {};
        const response = await new Promise((resolve) =>
          messageHandler({ action: item.action, ...payload }, { id: 'test' }, resolve),
        );
        assert.equal(response.success, true, `${item.id} reaches its background handler: ${response.error ?? ''}`);
        dispatchedCommands.add(item.action);
      }
    }
    assert.ok(browserCalls.length > 0, 'registered commands exercise Chrome API adapters');
    assert.ok(dispatchedCommands.size > 0, 'the command registry covers background actions');

    const contextualTabs = toTabItems(
      [
        { id: 1, title: 'Current', url: 'https://current.test/', windowId: 1, index: 0, active: true, groupId: -1 },
        {
          id: 2,
          title: 'Grouped',
          url: 'https://grouped.test/',
          windowId: 1,
          index: 1,
          active: false,
          groupId: 4,
          groupTitle: '   ',
        },
        {
          id: 3,
          title: 'Other window',
          url: 'https://other.test/',
          windowId: 2,
          index: 0,
          active: true,
          groupId: -1,
          windowTitle: 'Window · Other window',
        },
      ],
      1,
    );
    assert.equal(contextualTabs[0].windowTitle, undefined, 'tabs in the current window do not repeat the window label');
    assert.equal(contextualTabs[1].groupTitle, 'Tab group', 'unnamed tab groups keep a visible, searchable label');
    assert.equal(
      contextualTabs[2].windowTitle,
      'Window · Other window',
      'tabs in another window retain their window context',
    );
    const extensionPageTabs = toTabItems(
      [
        {
          id: 2,
          title: 'Grouped',
          url: 'https://grouped.test/',
          windowId: 1,
          index: 0,
          active: false,
          groupId: -1,
          windowTitle: 'Window · Extension page',
        },
      ],
      99,
      1,
    );
    assert.equal(
      extensionPageTabs[0].windowTitle,
      undefined,
      'an active extension page does not mislabel same-window tabs as external-window tabs',
    );
  }
});
