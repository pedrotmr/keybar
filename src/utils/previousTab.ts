type PreviousTabCandidate = Pick<chrome.tabs.Tab, 'id' | 'lastAccessed'>;

// Returns the most recently accessed tab other than the current one, so repeated presses toggle between the last two.
export const selectPreviousTab = <Tab extends PreviousTabCandidate>(
  tabs: readonly Tab[],
  currentTabId: number,
): Tab | undefined => {
  let previous: Tab | undefined;

  for (const tab of tabs) {
    if (tab.id === undefined || tab.id === currentTabId) {
      continue;
    }

    if (!previous || (tab.lastAccessed ?? 0) > (previous.lastAccessed ?? 0)) {
      previous = tab;
    }
  }

  return previous;
};
