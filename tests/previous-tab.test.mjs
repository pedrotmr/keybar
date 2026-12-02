import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

test('previous tab selection', { timeout: 15000 }, async (t) => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  t.after(() => server.close());
  const { selectPreviousTab } = await server.ssrLoadModule('/src/utils/previousTab.ts');

  await t.test('picks the most recently accessed tab other than the current one', () => {
    const tabs = [
      { id: 1, lastAccessed: 500 },
      { id: 2, lastAccessed: 900 },
      { id: 3, lastAccessed: 700 },
    ];
    assert.equal(selectPreviousTab(tabs, 1)?.id, 2);
  });
  await t.test('ignores the current tab even when it is the most recent', () => {
    const tabs = [
      { id: 1, lastAccessed: 900 },
      { id: 2, lastAccessed: 100 },
    ];
    assert.equal(selectPreviousTab(tabs, 1)?.id, 2);
  });
  await t.test('treats missing lastAccessed as oldest and skips tabs without ids', () => {
    const tabs = [{ id: 1, lastAccessed: 900 }, { id: 2 }, { lastAccessed: 999 }, { id: 3, lastAccessed: 10 }];
    assert.equal(selectPreviousTab(tabs, 1)?.id, 3);
  });
  await t.test('returns undefined when there is no other tab', () => {
    assert.equal(selectPreviousTab([{ id: 1, lastAccessed: 1 }], 1), undefined);
    assert.equal(selectPreviousTab([], 1), undefined);
  });
  await t.test('repeated switches toggle between the last two tabs', () => {
    let tabs = [
      { id: 1, lastAccessed: 300 },
      { id: 2, lastAccessed: 200 },
      { id: 3, lastAccessed: 100 },
    ];
    // Switching to tab 2 makes it the newest, so the previous tab becomes tab 1.
    tabs = tabs.map((tab) => (tab.id === 2 ? { ...tab, lastAccessed: 400 } : tab));
    assert.equal(selectPreviousTab(tabs, 2)?.id, 1);
  });
});
