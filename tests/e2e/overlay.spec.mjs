import { test, expect } from './fixtures.mjs';

test('real action injects isolated overlay, restores focus, reopens and executes a tab', async ({ extension }) => {
  const { context, id, worker } = extension;
  await context.route('https://release.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<title>${route.request().url().endsWith('target') ? 'Release target' : 'Release source'}</title><input id="page-input" aria-label="Page input"><button>Page button</button><script>window.pageKeyboardEvents = []; document.addEventListener('keydown', event => { if (event.isTrusted && event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) document.querySelector('#page-input').value += event.key }, true); document.addEventListener('keypress', event => { if (event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) window.pageKeyboardEvents.push('keypress') }, true); document.addEventListener('keyup', event => { if (event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) window.pageKeyboardEvents.push('keyup') }, true)</script>`,
    }),
  );
  const target = await context.newPage();
  await target.goto('https://release.test/target');
  const page = await context.newPage();
  await page.goto('https://release.test/source');
  await page.getByRole('textbox', { name: 'Page input' }).focus();
  const cdp = await context.newCDPSession(page);
  const browserCdp = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await browserCdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
  const targetInfo = targetInfos.find((target) => target.type === 'tab' && target.url === page.url());
  expect(targetInfo).toBeDefined();
  const open = () => browserCdp.send('Extensions.triggerAction', { id, targetId: targetInfo.targetId });
  const host = page.locator(`[id="${id}-command-center-surface"]`);
  const axNodes = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes;
  const hasActionMenu = async () =>
    (await axNodes()).some((node) => node.role?.value === 'menu' && node.name?.value === 'Actions for Release target');
  await open();
  await expect(host).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.inert)).toBe(true);
  await expect
    .poll(async () => (await axNodes()).some((node) => node.role?.value === 'combobox' && !node.ignored))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(host).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Page input' })).toBeFocused();
  expect(await page.evaluate(() => document.body.inert)).toBe(false);
  await page.evaluate(() => {
    window.pageKeyboardEvents = [];
  });
  await open();
  await expect(host).toBeVisible();
  await page.keyboard.type('Release target');
  await expect(page.getByRole('textbox', { name: 'Page input' })).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.pageKeyboardEvents)).toEqual([]);
  await expect
    .poll(async () =>
      (await axNodes()).some((node) => node.role?.value === 'option' && node.name?.value.includes('Release target')),
    )
    .toBe(true);
  await page.keyboard.press('Shift+F10');
  await expect.poll(hasActionMenu).toBe(true);
  await page.evaluate((hostId) => {
    document
      .getElementById(hostId)
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, composed: true }));
  }, `${id}-command-center-surface`);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await axNodes()).some((node) => node.name?.value === 'Destination')).toBe(true);
  await expect.poll(hasActionMenu).toBe(false);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await axNodes()).some((node) => node.name?.value === 'Destination')).toBe(false);
  await expect.poll(hasActionMenu).toBe(false);
  await page.keyboard.press('Shift+F10');
  await expect.poll(hasActionMenu).toBe(true);
  await page.keyboard.type('r');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await axNodes()).some((node) => node.name?.value === 'Custom tab name')).toBe(true);
  await expect(page.getByRole('textbox', { name: 'Page input' })).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.pageKeyboardEvents)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(host).toBeHidden();
  await expect
    .poll(() =>
      worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url),
    )
    .toBe('https://release.test/target');
  expect(await page.evaluate(() => document.body.inert)).toBe(false);
  await browserCdp.detach();
  await cdp.detach();
});

for (const listenerPhase of ['bubble', 'capture']) {
  test(`overlay scrolls its results when the page hijacks wheel events in the ${listenerPhase} phase`, async ({
    extension,
  }) => {
    const { context, id, worker } = extension;
    const capture = listenerPhase === 'capture';
    await context.route('https://scroll-hijack.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<title>Hijack ${new URL(route.request().url()).pathname}</title><div style="height: 5000px">Tall page</div><script>window.hijackedWheelEvents = 0; window.addEventListener('wheel', event => { window.hijackedWheelEvents++; event.preventDefault(); window.scrollBy(0, event.deltaY) }, { passive: false, capture: ${capture} })</script>`,
      }),
    );
    for (let index = 0; index < 24; index++) {
      const tab = await context.newPage();
      await tab.goto(`https://scroll-hijack.test/tab-${index}`);
    }
    const page = await context.newPage();
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto('https://scroll-hijack.test/source');

    const root = await context.browser().newBrowserCDPSession();
    const { targetInfos } = await root.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
    const target = targetInfos.find((tab) => tab.url === page.url());
    expect(target).toBeDefined();
    await root.send('Extensions.triggerAction', { id, targetId: target.targetId });
    await expect(page.locator(`[id="${id}-command-center-surface"]`)).toBeVisible();

    const sourceId = await worker.evaluate(
      async () => (await chrome.tabs.query({})).find((tab) => tab.url === 'https://scroll-hijack.test/source').id,
    );
    const readResults = () =>
      worker.evaluate(
        async ({ sourceId, surfaceId }) => {
          const [result] = await chrome.scripting.executeScript({
            target: { tabId: sourceId },
            world: 'ISOLATED',
            func: (surfaceId) => {
              const surface = document.getElementById(surfaceId);
              const shadowRoot = surface ? chrome.dom.openOrClosedShadowRoot(surface) : null;
              const scroller = shadowRoot?.querySelector('.results-list-scroll');

              if (!(scroller instanceof HTMLElement)) {
                return null;
              }

              const bounds = scroller.getBoundingClientRect();
              const viewportBottom = bounds.top + scroller.clientTop + scroller.clientHeight;
              const rows = [...scroller.querySelectorAll('.result-row')];
              const lastFullyVisible = rows.findLast(
                (row) => row.getBoundingClientRect().bottom <= viewportBottom + 0.5,
              );
              const firstClipped = rows.find(
                (row) =>
                  row.getBoundingClientRect().top < viewportBottom - 0.5 &&
                  row.getBoundingClientRect().bottom > viewportBottom + 0.5,
              );
              const viewportTop = bounds.top + scroller.clientTop;
              const clippedAtTop = rows.some(
                (row) =>
                  row.getBoundingClientRect().top < viewportTop - 0.5 &&
                  row.getBoundingClientRect().bottom > viewportTop + 0.5,
              );
              return {
                clippedAtTop,
                rowCount: rows.length,
                opening: scroller.classList.contains('is-opening-list'),
                fullyVisibleRows: lastFullyVisible ? rows.indexOf(lastFullyVisible) + 1 : 0,
                hasClippedRow: Boolean(firstClipped),
                scrollTop: scroller.scrollTop,
                overflow: scroller.scrollHeight - scroller.clientHeight,
                bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
              };
            },
            args: [surfaceId],
          });
          return result?.result ?? null;
        },
        { sourceId, surfaceId: `${id}-command-center-surface` },
      );

    await expect.poll(async () => (await readResults())?.fullyVisibleRows).toBe(7);
    expect(await readResults()).toMatchObject({ rowCount: 7, overflow: 0, hasClippedRow: false });

    await page.keyboard.type('Hijack');
    await expect.poll(async () => (await readResults())?.opening).toBe(false);
    await expect.poll(async () => (await readResults())?.overflow ?? 0).toBeGreaterThan(100);
    expect(await readResults()).toMatchObject({ fullyVisibleRows: 7, hasClippedRow: false });
    const { bounds } = await readResults();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, 60);
    await expect.poll(async () => (await readResults())?.scrollTop).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.hijackedWheelEvents)).toBe(capture ? 1 : 0);
    if (!capture) {
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    }

    for (let index = 0; index < 30; index++) {
      await page.mouse.wheel(0, 200);
    }
    await expect.poll(async () => (await readResults())?.scrollTop).toBe((await readResults())?.overflow);
    expect(await readResults()).toMatchObject({ clippedAtTop: false, hasClippedRow: false });

    await page.mouse.move(5, 5);
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Hijack');
    await expect.poll(async () => (await readResults())?.scrollTop).toBe(0);
    for (let index = 0; index < 7; index++) {
      await page.keyboard.press('ArrowDown');
    }
    await expect.poll(async () => (await readResults())?.scrollTop).toBeGreaterThan(0);
    expect(await readResults()).toMatchObject({ fullyVisibleRows: 8, clippedAtTop: false, hasClippedRow: false });
    const { rowCount } = await readResults();
    for (let index = 8; index < rowCount; index++) {
      await page.keyboard.press('ArrowDown');
    }
    await expect.poll(async () => (await readResults())?.scrollTop).toBe((await readResults())?.overflow);
    expect(await readResults()).toMatchObject({ clippedAtTop: false, hasClippedRow: false });

    await root.detach();
  });
}
