import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { sendBackground } from '@/utils/chromeHelpers';
import { isActivationBenchmarkBuild, reportActivationBenchmarkStage } from '@/utils/coldActivationBenchmark';
import type { ManagedTab } from '@/utils/tabItems';
import { wasTabSwitcherModifierReleasedAfter } from '@/utils/tabSwitcherKeyRelease';
import { optionId } from './helpers';
import type { TabSwitcherProps } from './types';

const computeInitialSelectedIndex = (tabs: ManagedTab[], currentId: number | null, startAtCurrent: boolean): number => {
  if (!tabs.length) {
    return 0;
  }

  if (startAtCurrent) {
    return 0;
  }

  const previousTabIndex = tabs.findIndex((tab) => tab.id !== currentId);
  return previousTabIndex >= 0 ? previousTabIndex : 0;
};

export const useTabSwitcherModel = ({
  onClose,
  initialSnapshot = null,
  autoSwitchOnRelease = false,
  openedAt = 0,
  modifierReleasedAtOpen = false,
  releaseKey = null,
  surface = 'popup',
  cycleVersion = 0,
}: TabSwitcherProps) => {
  const initialSnapshotRef = useRef(initialSnapshot);
  const seededTabs = initialSnapshot?.tabs ?? [];
  const seededCurrentId = initialSnapshot?.currentTabId ?? null;
  const seededSelectedIndex = computeInitialSelectedIndex(
    seededTabs,
    seededCurrentId,
    Boolean(initialSnapshot?.startAtCurrent),
  );

  const onCloseRef = useRef(onClose);
  const [tabs, setTabs] = useState<ManagedTab[]>(seededTabs);
  const [selectedIndex, setSelectedIndex] = useState(seededSelectedIndex);
  const [loading, setLoading] = useState(!initialSnapshot);
  const [message, setMessage] = useState('');
  const [currentTabId, setCurrentTabId] = useState<number | null>(seededCurrentId);

  const listboxRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<HTMLParagraphElement>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  const previousCycleVersion = useRef(cycleVersion);
  const cycleVersionRef = useRef(cycleVersion);
  const selectedTabRef = useRef<ManagedTab | undefined>(seededTabs[seededSelectedIndex]);

  const currentTabIdRef = useRef<number | null>(seededCurrentId);
  const modifierReleasedRef = useRef(false);
  const autoActivationAttemptedRef = useRef(false);
  const activateAfterShortcutRef = useRef<(tab: ManagedTab | undefined) => void>(() => undefined);

  const activationInFlightRef = useRef(false);
  const windowIdRef = useRef<number | undefined>(initialSnapshot?.windowId ?? undefined);
  const switcherShownRef = useRef(false);
  const switcherShownReadyRef = useRef(false);
  const userNavigatedRef = useRef(false);
  const selectedIndexRef = useRef(seededSelectedIndex);

  const selectedTab = tabs[selectedIndex];
  const activeDescendant = selectedTab?.id === undefined ? undefined : optionId(selectedTab.id);
  const stateMessage = message || (loading ? 'Loading recent tabs…' : 'No recent tabs are available.');
  const cardCount = Math.max(1, tabs.length);
  const panelWidth = cardCount * 278 + (cardCount - 1) * 10 + 34;
  const hasTabs = tabs.length > 0;

  const hideSwitcher = (): void => {
    switcherShownRef.current = false;
    void sendBackground('tabs:switcher-hidden', { windowId: windowIdRef.current }).catch(() => undefined);
  };

  const closeSwitcher = (): void => {
    hideSwitcher();
    onCloseRef.current();
  };

  const refreshAfterFailedActivation = async (): Promise<void> => {
    setMessage('That tab may have closed. Refreshing recent tabs.');

    try {
      const [recentTabs, current] = await Promise.all([sendBackground('tabs:recent'), sendBackground('tabs:current')]);

      setTabs(recentTabs);
      setCurrentTabId(current?.id ?? null);
      currentTabIdRef.current = current?.id ?? null;

      const nextIndex = recentTabs.findIndex((tab) => tab.id !== current?.id);
      const resolvedIndex = nextIndex >= 0 ? nextIndex : 0;
      selectedTabRef.current = recentTabs[resolvedIndex];
      setSelectedIndex(resolvedIndex);
      setMessage(recentTabs.length ? 'Recent tabs updated. Choose a tab to switch.' : 'No recent tabs are available.');
    } catch {
      setMessage('Could not refresh recent tabs. Close and reopen the switcher to try again.');
    }
  };

  const selectIndex = (index: number): void => {
    if (!tabs.length) {
      return;
    }

    setMessage('');
    userNavigatedRef.current = true;

    const nextIndex = (index + tabs.length) % tabs.length;
    selectedIndexRef.current = nextIndex;
    selectedTabRef.current = tabs[nextIndex];
    setSelectedIndex(nextIndex);
  };

  const activate = async (tab: ManagedTab): Promise<boolean> => {
    if (tab.id === undefined || activationInFlightRef.current) {
      return false;
    }

    activationInFlightRef.current = true;
    setMessage('');

    try {
      await sendBackground('tabs:activate', { tabId: tab.id, sourceTabId: currentTabIdRef.current });
      closeSwitcher();
      return true;
    } catch {
      activationInFlightRef.current = false;
      await refreshAfterFailedActivation();
      return false;
    }
  };

  const activateAfterShortcut = (tab: ManagedTab | undefined): void => {
    if (!autoSwitchOnRelease || autoActivationAttemptedRef.current || !tab || tab.id === undefined) {
      return;
    }

    autoActivationAttemptedRef.current = true;

    void activate(tab).then((activated) => {
      if (!activated) {
        autoActivationAttemptedRef.current = false;
      }
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation?.();

    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }

    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        closeSwitcher();
        break;

      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        selectIndex(selectedIndex + 1);
        break;

      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        selectIndex(selectedIndex - 1);
        break;

      case 'Home':
        event.preventDefault();
        selectIndex(0);
        break;

      case 'End':
        event.preventDefault();
        selectIndex(tabs.length - 1);
        break;

      case 'Enter':
      case ' ':
        event.preventDefault();

        if (selectedTab) {
          void activate(selectedTab);
        }

        break;

      case 'Tab':
        event.preventDefault();
        (listboxRef.current ?? stateRef.current)?.focus({ preventScroll: true });
        break;
    }
  };

  useLayoutEffect(() => {
    const focusTarget = listboxRef.current ?? stateRef.current;
    focusTarget?.focus({ preventScroll: true });

    if (isActivationBenchmarkBuild && surface === 'overlay' && listboxRef.current?.matches(':focus')) {
      return reportActivationBenchmarkStage('surfaceFocused', 'tab-switcher', listboxRef.current);
    }
  }, [hasTabs, surface]);

  useLayoutEffect(() => {
    selectedIndexRef.current = selectedIndex;
    selectedTabRef.current = selectedTab;
  }, [selectedIndex, selectedTab]);

  useLayoutEffect(() => {
    const panel = listboxRef.current;
    const selectedCard = panel?.querySelector<HTMLElement>('[aria-selected="true"]');

    if (!panel || !selectedCard) {
      return;
    }

    const keepSelectedCardVisible = () => {
      // offsetLeft/offsetWidth stay in layout coordinates while the opening
      // animation applies a transform to the panel and its ancestors.
      // Reserve horizontal inset for the selected card's magnification scale (1.045x)
      // and focus ring so the scaled card stays fully inside the scroll viewport.
      const magnificationInset = Math.ceil(selectedCard.offsetWidth * 0.03) + 4;
      const cardLeft = selectedCard.offsetLeft - magnificationInset;
      const cardRight = selectedCard.offsetLeft + selectedCard.offsetWidth + magnificationInset;
      const maxScroll = Math.max(0, panel.scrollWidth - panel.clientWidth);
      const viewportLeft = panel.scrollLeft;
      const viewportRight = viewportLeft + panel.clientWidth;

      if (cardLeft < viewportLeft) {
        panel.scrollLeft = Math.max(0, cardLeft);
      } else if (cardRight > viewportRight) {
        panel.scrollLeft = Math.min(maxScroll, cardRight - panel.clientWidth);
      }
    };

    keepSelectedCardVisible();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const resizeObserver = new ResizeObserver(keepSelectedCardVisible);
    resizeObserver.observe(panel);
    resizeObserver.observe(selectedCard);

    return () => resizeObserver.disconnect();
  }, [selectedIndex, tabs]);

  useLayoutEffect(() => {
    cycleVersionRef.current = cycleVersion;
  }, [cycleVersion]);

  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    activateAfterShortcutRef.current = activateAfterShortcut;
  });

  useLayoutEffect(() => {
    if (!autoSwitchOnRelease) {
      return;
    }

    if (modifierReleasedAtOpen || wasTabSwitcherModifierReleasedAfter(openedAt, releaseKey)) {
      modifierReleasedRef.current = true;
    }

    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (!event.isTrusted || !releaseKey || event.key !== releaseKey) {
        return;
      }

      event.preventDefault();
      modifierReleasedRef.current = true;

      if (switcherShownReadyRef.current) {
        activateAfterShortcutRef.current(selectedTabRef.current);
      }
    };

    window.addEventListener('keyup', onKeyUp, true);
    return () => window.removeEventListener('keyup', onKeyUp, true);
  }, [autoSwitchOnRelease, openedAt, modifierReleasedAtOpen, releaseKey]);

  useEffect(() => {
    let mounted = true;
    const handlePageHide = () => hideSwitcher();
    window.addEventListener('pagehide', handlePageHide);

    const seeded = initialSnapshotRef.current;

    if (seeded) {
      const seededWindowId = seeded.windowId ?? undefined;
      windowIdRef.current = seededWindowId;
      switcherShownRef.current = true;
      switcherShownReadyRef.current = false;

      void sendBackground('tabs:switcher-shown', {
        windowId: seededWindowId,
        surface,
      })
        .catch(() => ({ pendingCycles: 0, startAtCurrent: seeded.startAtCurrent }))
        .then((opened) => {
          if (!mounted) {
            switcherShownRef.current = false;
            return;
          }

          const queuedCycles = Math.max(0, Number(opened.pendingCycles ?? 0));
          const unconsumedLiveCycles = Math.max(0, cycleVersionRef.current - previousCycleVersion.current);
          previousCycleVersion.current = cycleVersionRef.current;

          if (seeded.tabs.length > 0 && !userNavigatedRef.current) {
            const totalOffset = queuedCycles + unconsumedLiveCycles;

            if (totalOffset > 0) {
              const nextIndex = (selectedIndexRef.current + totalOffset) % seeded.tabs.length;
              selectedIndexRef.current = nextIndex;
              selectedTabRef.current = seeded.tabs[nextIndex];
              setSelectedIndex(nextIndex);
            }
          }

          switcherShownReadyRef.current = true;

          if (modifierReleasedRef.current) {
            activateAfterShortcutRef.current(selectedTabRef.current);
          }
        });

      return () => {
        mounted = false;
        window.removeEventListener('pagehide', handlePageHide);
        hideSwitcher();
      };
    }

    void Promise.all([sendBackground('tabs:recent'), sendBackground('tabs:current')])
      .then(async ([recentTabs, current]) => {
        if (!mounted) {
          return;
        }

        const currentId = current?.id ?? null;
        setCurrentTabId(currentId);
        currentTabIdRef.current = currentId;
        windowIdRef.current = current?.windowId;

        switcherShownRef.current = true;
        const opened = await sendBackground('tabs:switcher-shown', {
          windowId: current?.windowId,
          surface,
        }).catch(() => ({ pendingCycles: 0, startAtCurrent: false }));

        if (!mounted) {
          switcherShownRef.current = false;
          return;
        }

        // After a hop from a native page the current tab is already the one the user wants.
        const firstIndex = computeInitialSelectedIndex(recentTabs, currentId, Boolean(opened.startAtCurrent));
        const pendingCycles =
          Math.max(0, Number(opened.pendingCycles ?? 0)) +
          Math.max(0, cycleVersionRef.current - previousCycleVersion.current);

        previousCycleVersion.current = cycleVersionRef.current;
        const nextIndex = recentTabs.length ? (firstIndex + pendingCycles) % recentTabs.length : 0;
        selectedIndexRef.current = nextIndex;
        selectedTabRef.current = recentTabs[nextIndex];
        setTabs(recentTabs);
        setSelectedIndex(nextIndex);
        switcherShownReadyRef.current = true;

        if (modifierReleasedRef.current) {
          activateAfterShortcutRef.current(recentTabs[nextIndex]);
        }

        void sendBackground('tabs:recent-previews', {
          tabIds: recentTabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id])),
        })
          .then((previews) => {
            if (!mounted) {
              return;
            }

            setTabs((currentTabs) =>
              currentTabs.map((tab) => ({
                ...tab,
                previewDataUrl: tab.id === undefined ? undefined : previews[tab.id],
              })),
            );
          })
          .catch(() => undefined);
      })
      .catch((error: unknown) => {
        if (mounted) {
          console.error('Tab Switcher initialization failed.', error);
          setMessage('Could not load recent tabs. Close and reopen the switcher to try again.');
          hideSwitcher();
        }
      })
      .finally(() => {
        if (mounted) {
          setLoading(false);
        }
      });

    return () => {
      mounted = false;
      window.removeEventListener('pagehide', handlePageHide);
      hideSwitcher();
    };
  }, [surface]);

  useEffect(() => {
    if (cycleVersion === previousCycleVersion.current || tabs.length < 2) {
      return;
    }

    const cycles = cycleVersion - previousCycleVersion.current;
    previousCycleVersion.current = cycleVersion;
    const nextIndex = (((selectedIndexRef.current + cycles) % tabs.length) + tabs.length) % tabs.length;
    selectedIndexRef.current = nextIndex;
    selectedTabRef.current = tabs[nextIndex];
    setSelectedIndex(nextIndex);
  }, [cycleVersion, tabs]);

  const listLabel = 'Most recently used tabs in this window';

  const handleOverlayMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) {
      event.preventDefault();
      (listboxRef.current ?? stateRef.current)?.focus({ preventScroll: true });
    }
  };

  const handlePanelMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) {
      event.preventDefault();
      listboxRef.current?.focus({ preventScroll: true });
    }
  };

  const handleEmptyPanelMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    stateRef.current?.focus({ preventScroll: true });
  };

  const handleCardPointerMove = (event: PointerEvent<HTMLDivElement>, tab: ManagedTab, index: number): void => {
    const previous = lastPointerRef.current;
    lastPointerRef.current = { x: event.clientX, y: event.clientY };

    if (!previous || Math.hypot(event.clientX - previous.x, event.clientY - previous.y) > 2) {
      if (selectedIndex !== index) {
        setMessage('');
        userNavigatedRef.current = true;
        selectedIndexRef.current = index;
        selectedTabRef.current = tab;
        setSelectedIndex(index);
      }
    }
  };

  return {
    tabs,
    selectedIndex,
    currentTabId,
    message,
    listboxRef,
    stateRef,
    activeDescendant,
    stateMessage,
    cardCount,
    panelWidth,
    hasTabs,
    handleKeyDown,
    handleOverlayMouseDown,
    handlePanelMouseDown,
    handleEmptyPanelMouseDown,
    handleCardPointerMove,
    activate,
    listLabel,
  };
};
