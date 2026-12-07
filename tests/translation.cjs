const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { launchBrowser, fixture, paragraphs, start, idle, change, inspect } = require('./browser.cjs');

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { if (browser) await browser.close(); });

test('a stale tab saves only its changed preferences and preserves other website rules', async () => {
  const first = await fixture(browser, '<p>First tab.</p>');
  const second = await fixture(browser, '<p>Second tab.</p>');
  try {
    await change(first.page, 'target', 'ja');
    const latest = await first.page.evaluate(() => {
      const stored = JSON.parse(window.__store['et:settings:v1']);
      stored.sites['other.example'] = { auto: true, exclude: '.comments' };
      return JSON.stringify(stored);
    });
    await second.page.evaluate(value => { window.__store['et:settings:v1'] = value; }, latest);
    await change(second.page, 'siteExclude', '.advertisement');
    const saved = await second.page.evaluate(() => JSON.parse(window.__store['et:settings:v1']));
    assert.equal(saved.targetLang, 'ja');
    assert.equal(saved.sites['other.example'].exclude, '.comments');
    assert.equal(saved.sites['pagelingo.test'].exclude, '.advertisement');
  } finally { await first.page.close(); await second.page.close(); }
});

check('remote language changes update controls and replace active translations',
  '<p>Hello from a synchronized tab.</p>', {}, async page => {
    await start(page);
    await page.evaluate(() => {
      const stored = JSON.parse(window.__store['et:settings:v1']);
      stored.targetLang = 'ja';
      window.__remoteStorage('et:settings:v1', JSON.stringify(stored));
    });
    await page.waitForFunction(() => document.querySelector('.et-translation')?.lang === 'ja');
    assert.equal(await page.evaluate(() => window.__TEST.getUi().target.value), 'ja');
    assert.equal((await inspect(page)).calls.at(-1).target, 'ja');
  });

check('remote settings preserve unsaved text drafts while updating clean controls',
  '<p>Settings draft example.</p>', {}, async page => {
    await page.evaluate(() => {
      const ui = window.__TEST.getUi();
      ui.fab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      ui.deeplKey.value = 'DRAFT_ONLY_FAKE_KEY:fx';
      ui.shortcutToggle.value = 'Alt+Y';
      ui.siteExclude.value = '.my-draft';
      const stored = JSON.parse(window.__store['et:settings:v1']);
      stored.showOriginal = false;
      stored.shortcuts = { ...window.__TEST.settings.shortcuts, panel: 'Alt+P' };
      window.__remoteStorage('et:settings:v1', JSON.stringify(stored));
    });
    assert.deepEqual(await page.evaluate(() => {
      const ui = window.__TEST.getUi();
      return [ui.deeplKey.value, ui.shortcutToggle.value, ui.siteExclude.value,
        ui.shortcutPanel.value, ui.showOriginal.checked, window.__TEST.settings.deeplKey];
    }), ['DRAFT_ONLY_FAKE_KEY:fx', 'Alt+Y', '.my-draft', 'Alt+P', false, '']);
    await page.evaluate(() => window.__TEST.getUi().deeplKey.dispatchEvent(new Event('change')));
    assert.equal(await page.evaluate(() => window.__TEST.getUi().deeplKey.value), '');
    assert.equal(await page.evaluate(() => window.__TEST.getUi().siteExclude.value), '.my-draft');
    await page.evaluate(() => window.__TEST.getUi().siteExclude.dispatchEvent(new Event('change')));
    assert.equal(await page.evaluate(() => JSON.parse(window.__store['et:settings:v1']).sites['pagelingo.test'].exclude), '.my-draft');
  });

test('cache writes merge translations saved by another tab', async () => {
  const first = await fixture(browser, '<p>Unique first-tab article.</p>');
  const second = await fixture(browser, '<p>Unique second-tab article.</p>');
  try {
    await start(first.page);
    await start(second.page);
    const latest = await first.page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      return window.__store['et:cache:v1'];
    });
    const entries = await second.page.evaluate(value => {
      window.__store['et:cache:v1'] = value;
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      return JSON.parse(window.__store['et:cache:v1']).entries;
    }, latest);
    assert.ok(entries.some(entry => entry[0].endsWith('Unique first-tab article.')));
    assert.ok(entries.some(entry => entry[0].endsWith('Unique second-tab article.')));
  } finally { await first.page.close(); await second.page.close(); }
});

check('remote cache clearing removes stale in-memory translations', '<p>Cache clearing across tabs.</p>',
  {}, async page => {
    await start(page);
    await page.evaluate(() => {
      window.__TEST.stopTranslation();
      window.__remoteStorage('et:cache:v1', undefined);
    });
    await start(page);
    assert.equal((await inspect(page)).calls.length, 2);
  });

check('numeric-only labels stay local while filenames and mixed foreign text are submitted',
  '<p>2026</p><p>$12.99</p><p>2026-11-01</p><p>README.md</p><p>Release v1.2.3!</p>' +
  '<p lang="zh-CN">这段已经是简体中文。</p><p lang="zh-CN">高级 Advanced settings</p>' +
  '<p lang="zh-Hant">這是一段需要轉換的繁體內容。</p><p>未標記的漢字內容</p>', {}, async page => {
    await start(page);
    assert.deepEqual((await inspect(page)).calls.flatMap(call => call.texts), [
      'README.md', 'Release v1.2.3!', '高级 Advanced settings',
      '這是一段需要轉換的繁體內容。', '未標記的漢字內容',
    ]);
  });

check('paragraph picking bypasses only the selected cached translation',
  '<main><p id="first">First translated paragraph.</p><p id="second">Second translated paragraph.</p></main>',
  { settings: { translationOnly: true } }, async page => {
    await start(page, 2);
    const before = await page.evaluate(() => {
      window.__keptTranslation = document.querySelector('#second .et-translation');
      return window.__TEST.session.generation;
    });
    await page.evaluate(() => window.__TEST.getUi().shadow.querySelector('[data-action="pick-paragraph"]')?.click());
    await page.locator('#first .et-translation').click();
    await page.waitForTimeout(400);
    const result = await inspect(page);
    assert.equal(result.calls.length, 2);
    assert.deepEqual(result.calls[1].texts, ['First translated paragraph.']);
    assert.equal(await page.evaluate(() => document.querySelector('#second .et-translation') === window.__keptTranslation), true);
    assert.equal(await page.evaluate(() => window.__TEST.session.generation), before);
    assert.equal(result.translated, 2);
  });

check('paragraph picking cannot translate protected content and Escape cancels picking',
  '<p>Ordinary page text.</p><pre id="code">PRIVATE_CODE</pre>' +
  '<div class="notranslate" id="protected">PRIVATE_OPT_OUT</div>', {}, async page => {
    await start(page);
    await page.evaluate(() => window.__TEST.getUi().shadow.querySelector('[data-action="pick-paragraph"]')?.click());
    await page.locator('#code').click();
    await page.locator('#protected').click();
    await page.keyboard.press('Escape');
    await page.locator('p').click();
    await page.waitForTimeout(300);
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.locator('html').getAttribute('data-et-picking'), null);
  });

check('visible rescan picks up previously missed text without replacing completed paragraphs',
  '<p id="finished">Already completed paragraph.</p><div id="late"></div>', {}, async page => {
    await start(page);
    await page.evaluate(() => {
      window.__keptTranslation = document.querySelector('#finished .et-translation');
      const observer = window.__TEST.session.mo;
      observer.disconnect();
      document.querySelector('#late').innerHTML = '<p id="missed">Previously missed readable text.</p>';
      observer.observe(document.body, {childList:true, subtree:true, characterData:true});
      window.__TEST.getUi().shadow.querySelector('[data-action="rescan-visible"]')?.click();
    });
    await page.waitForTimeout(450);
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Previously missed readable text.'));
    assert.equal(await page.evaluate(() => document.querySelector('#finished .et-translation') === window.__keptTranslation), true);
  });

check('open shadow content shares the page batch and restores original nodes',
  '<p>Ordinary page article.</p><x-article id="component"></x-article>',
  { settings: { translationOnly: true } }, async page => {
    await page.evaluate(() => {
      const root = document.querySelector('#component').attachShadow({mode:'open'});
      root.innerHTML = '<p id="inner">Readable component article.</p><button id="action">Component action</button>';
      window.__originalInner = root.querySelector('#inner').innerHTML;
      root.querySelector('button').addEventListener('click', () => { window.__componentClicked = true; });
    });
    await start(page);
    assert.equal(await page.evaluate(() => document.querySelector('#component').shadowRoot.querySelectorAll('.et-translation').length), 2);
    const calls = (await inspect(page)).calls;
    assert.equal(calls.length, 1);
    assert.deepEqual(new Set(calls[0].texts), new Set(['Ordinary page article.', 'Readable component article.', 'Component action']));
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#component').shadowRoot.querySelector('#inner .et-source-hidden')).display), 'none');
    await page.locator('#component').locator('button').click();
    assert.equal(await page.evaluate(() => window.__componentClicked), true);
    await change(page, 'translationOnly', false);
    assert.equal(await page.evaluate(() => document.querySelector('#component').shadowRoot.querySelectorAll('.et-source-hidden').length), 0);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.evaluate(() => document.querySelector('#component').shadowRoot.querySelector('#inner').innerHTML === window.__originalInner), true);
  });

check('shadow mutations translate new content without resubmitting completed paragraphs',
  '<p>Main article.</p><x-feed id="component"></x-feed>', {}, async page => {
    await page.evaluate(() => { document.querySelector('#component').attachShadow({mode:'open'}).innerHTML = '<p>Initial component text.</p>'; });
    await start(page);
    assert.equal((await inspect(page)).calls[0].texts.includes('Initial component text.'), true);
    await page.evaluate(() => document.querySelector('#component').shadowRoot.insertAdjacentHTML
      ? document.querySelector('#component').shadowRoot.insertAdjacentHTML('beforeend', '<p>New component text.</p>')
      : (() => { const p = document.createElement('p'); p.textContent = 'New component text.'; document.querySelector('#component').shadowRoot.append(p); })());
    await page.waitForFunction(() => document.querySelector('#component').shadowRoot.querySelectorAll('.et-translation').length === 2, null, {timeout:4000});
    assert.equal((await inspect(page)).calls.flatMap(call => call.texts).filter(text => text === 'Initial component text.').length, 1);
  });

check('shadow hosts respect outer exclusions and slotted fallback text is not submitted',
  '<p>Main article.</p><x-widget id="excluded" class="comments"></x-widget>' +
  '<x-widget id="slotted"><span>Visible slotted content.</span></x-widget>', {}, async page => {
    await change(page, 'siteExclude', '.comments');
    await page.evaluate(() => {
      document.querySelector('#excluded').attachShadow({mode:'open'}).innerHTML = '<p>PRIVATE_EXCLUDED_COMPONENT</p>';
      document.querySelector('#slotted').attachShadow({mode:'open'}).innerHTML = '<slot>PRIVATE_HIDDEN_FALLBACK</slot><p>Component footer.</p>';
    });
    await start(page);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(sent.includes('Component footer.'));
    assert.ok(sent.includes('Visible slotted content.'));
    assert.ok(!sent.some(text => text.includes('PRIVATE_')));
  });

check('same-origin iframe text and hints share the parent batch and restore correctly',
  '<p>Parent article.</p><iframe id="frame" srcdoc="<p id=inside>Embedded readable article.</p><input placeholder=Search value=PRIVATE_FORM>"></iframe>',
  {settings:{translationOnly:true}}, async page => {
    await start(page);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(sent.includes('Embedded readable article.'));
    assert.ok(sent.includes('Search'));
    assert.ok(!sent.some(text => text.includes('PRIVATE_FORM')));
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.locator('#frame').evaluate(frame => frame.contentDocument.querySelectorAll('.et-translation').length), 1);
    assert.equal(await page.locator('#frame').evaluate(frame => frame.contentWindow.getComputedStyle(frame.contentDocument.querySelector('.et-source-hidden')).display), 'none');
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#frame').evaluate(frame => frame.contentDocument.querySelector('input').getAttribute('placeholder')), 'Search');
    assert.equal(await page.locator('#frame').evaluate(frame => frame.contentDocument.querySelector('#inside').innerHTML), 'Embedded readable article.');
  });

check('iframe reloads and removals release the old document targets',
  '<p>Parent article.</p><iframe id="frame" srcdoc="<p>Old embedded article.</p>"></iframe>', {}, async page => {
    await start(page);
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Old embedded article.'));
    await page.locator('#frame').evaluate(frame => {
      window.__oldFrameDoc = frame.contentDocument;
      frame.srcdoc = '<p>Replacement embedded article.</p>';
    });
    await page.waitForFunction(() => document.querySelector('#frame').contentDocument.querySelector('.et-translation')?.textContent.includes('Replacement embedded article.'), null, {timeout:4000});
    assert.equal(await page.evaluate(() => Array.from(window.__TEST.session.elements).some(target =>
      (target.element || target).ownerDocument === window.__oldFrameDoc)), false);
    await page.locator('#frame').evaluate(frame => { window.__removedFrameDoc = frame.contentDocument; frame.remove(); });
    await page.waitForTimeout(1400);
    assert.equal(await page.evaluate(() => Array.from(window.__TEST.session.elements).some(target =>
      (target.element || target).ownerDocument === window.__removedFrameDoc)), false);
  });

check('nested regions outside a large page viewport are not submitted',
  paragraphs(180) + '<x-widget id="far"></x-widget><iframe id="frame" srcdoc="<p>Far embedded text.</p>"></iframe>',
  {}, async page => {
    await page.evaluate(() => { document.querySelector('#far').attachShadow({mode:'open'}).innerHTML = '<p>Far component text.</p>'; });
    await start(page);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(!sent.includes('Far component text.'));
    assert.ok(!sent.includes('Far embedded text.'));
    await page.locator('#frame').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('#frame').contentDocument.querySelector('.et-translation'), null, {timeout:4000});
  });

check('inaccessible frames and protected outer hosts are skipped safely',
  '<p>Public article.</p><iframe sandbox srcdoc="<p>PRIVATE_SANDBOX_TEXT</p>"></iframe>' +
  '<div hidden><x-widget id="hidden-component"></x-widget></div>', {}, async page => {
    await page.evaluate(() => { document.querySelector('#hidden-component').attachShadow({mode:'open'}).innerHTML = '<p>PRIVATE_HIDDEN_COMPONENT</p>'; });
    await start(page);
    assert.deepEqual((await inspect(page)).calls.flatMap(call => call.texts), ['Public article.']);
  });

check('components nested inside merged prose stay visible and share its batch',
  '<main><p id="merged">Surrounding prose. <span><x-widget id="component"></x-widget></span>' +
  '<iframe id="frame" srcdoc="<p>Nested embedded prose.</p>"></iframe></p></main>',
  {settings:{translationOnly:true}}, async page => {
    await page.evaluate(() => { document.querySelector('#component').attachShadow({mode:'open'}).innerHTML = '<p>Nested component prose.</p>'; });
    await start(page);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(sent.includes('Nested component prose.'));
    assert.ok(sent.includes('Nested embedded prose.'));
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.evaluate(() => document.querySelector('#component').shadowRoot.querySelector('.et-translation').getClientRects().length > 0), true);
    assert.equal(await page.locator('#frame').evaluate(frame => frame.getBoundingClientRect().width > 0), true);
  });

check('slotted prose translates independently without changing named slot assignment',
  '<p>Surrounding prose. <x-widget id="component">Slotted English content.' +
  '<span slot="caption" id="caption">Named caption.</span></x-widget> End.</p>',
  { settings: { translationOnly: true }, mock: { translations: {
    'Slotted English content.': '插槽正文。', 'Named caption.': '插槽标题。',
    'Component footer.': '组件页脚。',
  } } }, async page => {
    await page.evaluate(() => {
      const host = document.querySelector('#component');
      window.__componentBefore = host.innerHTML;
      host.attachShadow({ mode: 'open' }).innerHTML = '<slot></slot><slot name="caption"></slot><p>Component footer.</p>';
    });
    await start(page);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(sent.includes('Slotted English content.'));
    assert.ok(sent.includes('Named caption.'));
    assert.equal((await inspect(page)).calls.length, 1);
    assert.deepEqual(await page.evaluate(() => {
      const host = document.querySelector('#component');
      const slot = host.shadowRoot.querySelector('slot[name="caption"]');
      const source = host.querySelector('.et-source-hidden');
      return [slot.assignedElements()[0]?.id, getComputedStyle(source).display,
        host.querySelector('.et-translation')?.textContent, host.getClientRects().length > 0];
    }), ['caption', 'none', '插槽正文。', true]);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.evaluate(() => document.querySelector('#component').innerHTML === window.__componentBefore), true);
  });

check('nonempty custom hosts remain visible when their open root initializes later',
  '<p>Surrounding prose. <x-widget id="component">Initial light text.</x-widget></p>',
  { settings: { translationOnly: true } }, async page => {
    await start(page);
    await page.evaluate(() => {
      document.querySelector('#component').attachShadow({ mode: 'open' }).innerHTML = '<p>Late component readable text.</p>';
    });
    await page.waitForFunction(() => document.querySelector('#component').shadowRoot.querySelector('.et-translation'), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => document.querySelector('#component').shadowRoot.querySelector('.et-translation').getClientRects().length > 0), true);
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Late component readable text.'));
  });

check('late open roots on native hosts are found without a manual rescan',
  '<p>Main article.</p><div id="native-host"></div>', {}, async page => {
    await start(page);
    await page.evaluate(() => document.querySelector('#native-host').attachShadow({ mode: 'open' }).innerHTML = '<p>Late native component.</p>');
    await page.waitForFunction(() => document.querySelector('#native-host').shadowRoot.querySelector('.et-translation'), null, { timeout: 4000 });
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Late native component.'));
  });

check('late native roots are found quickly on pages with many HTML hosts',
  '<p>Main article.</p>' + Array.from({ length: 1999 }, (_, index) => '<div></div>').join('') +
    '<div id="late-native-host"></div>', {}, async page => {
    await start(page);
    await page.waitForTimeout(1300);
    await page.evaluate(() => {
      document.querySelector('#late-native-host').attachShadow({ mode: 'open' }).innerHTML = '<p>Late root in large page.</p>';
    });
    await page.waitForFunction(() => document.querySelector('#late-native-host').shadowRoot.querySelector('.et-translation'),
      null, { timeout: 5000 });
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Late root in large page.'));
  }, 30000);

check('late native roots inside hidden prose recover their host and slotted content',
  '<p>Surrounding prose. <span id="native-host">Initial native text.</span> End.</p>',
  { settings: { translationOnly: true } }, async page => {
    await start(page);
    await page.evaluate(() => document.querySelector('#native-host').attachShadow({ mode: 'open' }).innerHTML = '<slot></slot><p>Late native footer.</p>');
    await page.waitForFunction(() => document.querySelector('#native-host').shadowRoot.querySelector('.et-translation'), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => document.querySelector('#native-host').shadowRoot.querySelector('.et-translation').getClientRects().length > 0), true);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(sent.includes('Initial native text.'));
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('body > p').innerHTML(), 'Surrounding prose. <span id="native-host">Initial native text.</span> End.');
  });

check('paragraph picking works inside an iframe and Escape there cancels it',
  '<p>Parent paragraph.</p><iframe id="frame" srcdoc="<p>Embedded paragraph to retry.</p>"></iframe>', {}, async page => {
    await start(page);
    assert.ok((await inspect(page)).calls[0].texts.includes('Embedded paragraph to retry.'));
    await page.evaluate(() => window.__TEST.getUi().shadow.querySelector('[data-action="pick-paragraph"]').click());
    await page.frameLocator('#frame').locator('.et-translation').click();
    await page.waitForTimeout(400);
    assert.deepEqual((await inspect(page)).calls[1].texts, ['Embedded paragraph to retry.']);
    await page.evaluate(() => window.__TEST.getUi().shadow.querySelector('[data-action="pick-paragraph"]').click());
    await page.keyboard.press('Escape');
    await page.locator('body > p').click();
    await page.waitForTimeout(300);
    assert.equal((await inspect(page)).calls.length, 2);
  });

check('stopping nested work aborts the shared request and releases content roots',
  '<p>Parent pending paragraph.</p><x-widget id="component"></x-widget>' +
  '<iframe id="frame" srcdoc="<p>Pending embedded paragraph.</p>"></iframe>',
  {mock:{latencyMs:600}}, async page => {
    await page.evaluate(() => { document.querySelector('#component').attachShadow({mode:'open'}).innerHTML = '<p>Pending component paragraph.</p>'; window.__TEST.startTranslation(); });
    await page.waitForFunction(() => window.__calls.length > 0);
    assert.ok((await inspect(page)).calls[0].texts.includes('Pending component paragraph.'));
    await page.evaluate(() => window.__TEST.stopTranslation());
    await page.waitForTimeout(650);
    assert.equal(await page.evaluate(() => window.__TEST.session.contentRoots.size), 0);
    assert.equal(await page.evaluate(() => window.__TEST.session.contentFrames.size), 0);
    assert.equal(await page.evaluate(() => document.querySelector('#component').shadowRoot.querySelectorAll('.et-translation').length), 0);
    assert.equal(await page.locator('#frame').evaluate(frame => frame.contentDocument.querySelectorAll('.et-translation').length), 0);
    assert.equal((await inspect(page)).calls[0].aborted, true);
  });

check('component language metadata keeps marked Chinese local but translates mixed labels',
  '<p>Main article.</p><x-widget id="component" lang="zh-CN"></x-widget>', {}, async page => {
    await page.evaluate(() => { document.querySelector('#component').attachShadow({mode:'open'}).innerHTML = '<p>已经是简体中文。</p><p>高级 Advanced settings</p>'; });
    await start(page);
    assert.deepEqual((await inspect(page)).calls.flatMap(call => call.texts), ['Main article.', '高级 Advanced settings']);
  });

check('unrelated remote changes do not restart a manually stopped automatic site',
  '<p>Automatic site article.</p>', {settings:{sites:{'pagelingo.test':{auto:true}}}}, async page => {
    await idle(page, 1);
    await page.evaluate(() => {
      window.__TEST.stopTranslation();
      const stored = JSON.parse(window.__store['et:settings:v1']);
      stored.sites['other.example'] = {auto:true, exclude:'.ads'};
      window.__remoteStorage('et:settings:v1', JSON.stringify(stored));
    });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__TEST.session.active), false);
    assert.equal((await inspect(page)).translated, 0);
  });

function check(name, html, config, callback, timeout = 15000) {
  test(name, { timeout }, async () => {
    const context = await fixture(browser, html, config);
    const { page, errors } = context;
    try {
      await callback(page, context);
      assert.deepEqual(errors, [], 'Browser errors');
    } finally {
      await page.close();
    }
  });
}

check('bilingual restore preserves links and excludes code, forms and editors',
  '<main><p>Hello <a href="/details">linked world</a>.</p><p>Another readable paragraph.</p>' +
  '<pre>SECRET_CODE</pre><input value="SECRET_INPUT"><div contenteditable="true">SECRET_EDITOR</div></main>',
  {}, async page => {
    const before = await page.locator('main').innerHTML();
    await start(page, 3);
    const result = await inspect(page);
    assert.equal(result.translated, 3);
    assert.equal(result.calls.length, 1);
    assert.equal(await page.locator('a').getAttribute('href'), '/details');
    assert.ok(!result.calls.flatMap(call => call.texts).some(text => text.includes('SECRET_')));
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('main').innerHTML(), before);
  });

check('visible navigation and interactive controls are translated',
  '<header><nav><a href="/home">Home</a><button type="button">Settings</button>' +
  '<span role="tab">Overview</span></nav></header>' +
  '<aside><details open><summary>More options</summary><p>Account preferences</p></details></aside>' +
  '<main><h1>Page title</h1></main>', {}, async page => {
    await start(page, 6);
    const result = await inspect(page);
    const sent = result.calls.flatMap(call => call.texts);
    for (const text of ['Home', 'Settings', 'Overview', 'More options', 'Account preferences', 'Page title']) {
      assert.ok(sent.some(value => value.includes(text)), `missing ${text}`);
    }
    assert.equal(result.translated, 6);
  });

check('inline labels, single letters and loose text around large blocks are all collected',
  'Loose body text.<section id="mixed">Surrounding introduction. ' +
  '<span>Inline sibling label</span><p>' + 'Long English paragraph. '.repeat(20) + '</p>' +
  '<p>Second paragraph.</p><p>Third paragraph.</p>Trailing explanation.</section>' +
  '<nav><span>I</span><span>A</span><span>Docs</span></nav>', {}, async page => {
    const before = await page.locator('body').innerHTML();
    await start(page);
    const sent = (await inspect(page)).calls.flatMap(call => call.texts);
    for (const text of ['Loose body text.', 'Surrounding introduction.', 'Inline sibling label',
      'Trailing explanation.', 'I', 'A', 'Docs']) {
      assert.ok(sent.some(value => value.includes(text)), `missing ${text}`);
    }
    assert.equal((await inspect(page)).calls.length, 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('body').innerHTML(), before);
  });

check('Chinese page metadata does not suppress foreign or mixed-language text',
  '<main lang="zh-CN"><p>Settings</p><p>高级 Advanced settings</p>' +
  '<p>アカウント設定</p><p>계정 설정</p><p>已经是中文</p></main>', {}, async page => {
    await start(page, 4);
    assert.deepEqual((await inspect(page)).calls[0].texts,
      ['Settings', '高级 Advanced settings', 'アカウント設定', '계정 설정']);
  });

check('site exclusion selectors keep custom regions untouched',
  '<main><p>Translate this article.</p><section class="comments"><p>Do not translate these comments.</p></section></main>',
  {}, async page => {
    await change(page, 'siteExclude', '.comments');
    await start(page, 1);
    assert.equal(await page.locator('.comments .et-translation').count(), 0);
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts)
      .some(text => text.includes('Do not translate these comments.')));
    assert.equal(await page.locator('.comments').innerText(), 'Do not translate these comments.');
  });

check('English page metadata does not suppress French content when targeting English',
  '<main lang="en"><p>Bonjour tout le monde.</p></main>',
  { settings: { targetLang: 'en' } }, async page => {
    await start(page);
    assert.deepEqual((await inspect(page)).calls[0].texts, ['Bonjour tout le monde.']);
  });

check('tooltips, placeholders, accessible labels and option captions share one text batch',
  '<main><p>Page introduction.</p>' +
  '<input id="search" placeholder="Search repositories" aria-label="Site search" value="PRIVATE_INPUT">' +
  '<input type="password" placeholder="PRIVATE_PASSWORD"><input hidden placeholder="PRIVATE_HIDDEN">' +
  '<input id="submit" type="submit" value="Save changes">' +
  '<textarea id="comment" placeholder="Write a comment">PRIVATE_COMMENT</textarea>' +
  '<img id="photo" alt="Profile picture">' +
  '<input id="image-submit" type="image" alt="Submit form">' +
  '<a id="help" href="/help" title="Read documentation">Help</a>' +
  '<button id="menu" aria-label="Open menu"><svg width="16" height="16"></svg></button>' +
  '<select id="visibility"><option value="public">Public</option><option>Private</option></select>' +
  '<div contenteditable="true" title="PRIVATE_EDITOR">PRIVATE_EDITOR</div></main>',
  { settings: { translationOnly: true } }, async page => {
    const before = await page.locator('main').innerHTML();
    await start(page);
    const result = await inspect(page);
    assert.equal(result.calls.length, 1);
    assert.ok(!result.calls[0].texts.some(text => text.includes('PRIVATE_')));
    for (const [selector, name, text] of [
      ['#search', 'placeholder', 'Search repositories'], ['#search', 'aria-label', 'Site search'],
      ['#submit', 'value', 'Save changes'], ['#comment', 'placeholder', 'Write a comment'],
      ['#photo', 'alt', 'Profile picture'], ['#image-submit', 'alt', 'Submit form'],
      ['#help', 'title', 'Read documentation'],
      ['#menu', 'aria-label', 'Open menu'],
    ]) assert.equal(await page.locator(selector).getAttribute(name), `microsoft/zh-Hans::${text}`);
    assert.equal(await page.locator('#search').inputValue(), 'PRIVATE_INPUT');
    assert.equal(await page.locator('#comment').inputValue(), 'PRIVATE_COMMENT');
    assert.deepEqual(await page.locator('option').evaluateAll(options => options.map(option =>
      ({ label: option.label, value: option.value }))), [
      { label: 'microsoft/zh-Hans::Public', value: 'public' },
      { label: 'microsoft/zh-Hans::Private', value: 'Private' },
    ]);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('main').innerHTML(), before);
  });

check('repeated attribute and visible text are deduplicated together',
  '<main><button title="Settings" aria-label="Settings">Settings</button>' +
  '<input placeholder="Settings"><input type="submit" value="Settings"></main>', {}, async page => {
    await start(page);
    assert.deepEqual((await inspect(page)).calls[0].texts, ['Settings']);
    assert.equal(await page.locator('input[type="submit"]').inputValue(), 'microsoft/zh-Hans::Settings');
  });

check('dynamic placeholders and newly added tooltips are translated without overwriting site changes',
  '<main><p id="intro">Page introduction.</p><input id="search" placeholder="Search repositories"></main>',
  {}, async page => {
    await start(page);
    await page.evaluate(() => {
      document.getElementById('search').placeholder = 'Search issues';
      document.getElementById('intro').title = 'Updated help';
    });
    await page.waitForFunction(() => document.getElementById('search').placeholder ===
      'microsoft/zh-Hans::Search issues' && document.getElementById('intro').title ===
      'microsoft/zh-Hans::Updated help');
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#search').getAttribute('placeholder'), 'Search issues');
    assert.equal(await page.locator('#intro').getAttribute('title'), 'Updated help');
  });

check('attribute results buffered before a site edit never overwrite the newer source',
  '<main><p>Page introduction.</p><input id="search" placeholder="Old search prompt"></main>',
  { mock: { latencyMs: 400 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => { document.getElementById('search').placeholder = 'New search prompt'; });
    await page.waitForFunction(() => document.getElementById('search').placeholder ===
      'microsoft/zh-Hans::New search prompt');
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#search').getAttribute('placeholder'), 'New search prompt');
  });

check('removed and untranslated attributes keep site edits when restoring',
  '<main><p>Page introduction.</p><input id="search" placeholder="Search repositories" title="Search help"></main>',
  {}, async page => {
    await start(page);
    await page.evaluate(() => {
      document.getElementById('search').removeAttribute('placeholder');
      document.getElementById('search').title = 'Latest site help';
      window.__TEST.stopTranslation();
    });
    assert.equal(await page.locator('#search').getAttribute('placeholder'), null);
    assert.equal(await page.locator('#search').getAttribute('title'), 'Latest site help');
  });

check('display and language changes preserve attribute sources and restore correctly',
  '<main><p>Page introduction.</p><input id="search" placeholder="Search repositories"></main>',
  {}, async page => {
    await start(page);
    const calls = (await inspect(page)).calls.length;
    await change(page, 'translationOnly', true);
    await change(page, 'translationOnly', false);
    assert.equal((await inspect(page)).calls.length, calls);
    await change(page, 'target', 'ja');
    await page.waitForFunction(() => document.getElementById('search').placeholder ===
      'microsoft/ja::Search repositories');
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).some(text => text.includes('::')));
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#search').getAttribute('placeholder'), 'Search repositories');
  });

check('translation-only navigation preserves icons, click handlers and link destinations',
  '<nav style="display:flex;gap:12px"><a id="docs" href="/docs">Documentation</a>' +
  '<button id="settings" style="display:flex"><svg id="icon" width="16" height="16"></svg>' +
  '<span>Settings</span></button><span role="tab">Overview</span></nav>',
  { settings: { translationOnly: true } }, async page => {
    const before = await page.locator('nav').innerHTML();
    await page.evaluate(() => {
      window.__clicks = 0;
      document.getElementById('settings').addEventListener('click', () => { window.__clicks++; });
    });
    await start(page, 3);
    assert.equal(await page.locator('#icon').isVisible(), true);
    assert.equal(await page.locator('#docs').getAttribute('href'), '/docs');
    assert.equal(await page.locator('#docs > .et-translation').evaluate(el => getComputedStyle(el).display), 'inline');
    await page.locator('#settings').click();
    assert.equal(await page.evaluate(() => window.__clicks), 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('nav').innerHTML(), before);
  });

check('code and icons inside translated blocks stay visible and restore in order',
  '<main><p id="source">Run <code>npm install</code> before reading this guide.</p>' +
  '<button>Open <svg width="16" height="16"></svg> menu</button></main>',
  { settings: { translationOnly: true } }, async page => {
    const before = await page.locator('main').innerHTML();
    await start(page, 2);
    assert.equal(await page.locator('.et-translation code').isVisible(), true);
    assert.equal(await page.locator('svg').isVisible(), true);
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).some(text => text.includes('npm install')));
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('main').innerHTML(), before);
  });

check('missing inline-code placeholders never remove the original code nodes',
  '<main><p>Run <code>npm ci</code> then <code>npm test</code>.</p></main>',
  { settings: { translationOnly: true }, mock: { translations: {
    'Run [[PGL_CODE_0]] then [[PGL_CODE_1]].': '运行 [[PGL_CODE_0]]。',
  } } }, async page => {
    await start(page, 1);
    assert.deepEqual(await page.locator('.et-translation code').allTextContents(), ['npm ci', 'npm test']);
  });

check('opening a closed details menu translates its content once it is visible',
  '<main><p>Page introduction.</p><details id="more"><summary>More options</summary>' +
  '<p id="account">Account preferences</p></details></main>', {}, async page => {
    await start(page, 2);
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).includes('Account preferences'));
    await page.evaluate(() => { document.getElementById('more').open = true; });
    await page.waitForFunction(() => !!document.querySelector('#account .et-translation'));
    assert.equal((await inspect(page)).calls.flatMap(call => call.texts).filter(text =>
      text === 'Account preferences').length, 1);
  });

check('an attribute-only page translates and restores without adding visible text nodes',
  '<input id="search" placeholder="Search repositories"><select><option>Public</option></select>',
  {}, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => document.getElementById('search').placeholder ===
      'microsoft/zh-Hans::Search repositories' && document.querySelector('option').label ===
      'microsoft/zh-Hans::Public');
    assert.equal((await inspect(page)).translated, 0);
    assert.equal((await inspect(page)).calls.length, 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#search').getAttribute('placeholder'), 'Search repositories');
    assert.equal(await page.locator('option').getAttribute('label'), null);
  });

check('nested hidden or protected attributes never enter a merged text request',
  '<main><p>Read <span style="display:none"><span title="SECRET_TOOLTIP">SECRET_TEXT</span></span>' +
  '<span translate="no" title="SECRET_PROTECTED">PIN</span> this guide.</p>' +
  '<p>Run <span><code>npm install</code></span> before continuing.</p></main>',
  { settings: { translationOnly: true } }, async page => {
    const before = await page.locator('main').innerHTML();
    await start(page, 2);
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).some(text =>
      text.includes('SECRET_') || text.includes('npm install')));
    assert.equal(await page.locator('.et-translation code').isVisible(), true);
    assert.equal(await page.locator('[translate="no"]').isVisible(), true);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('main').innerHTML(), before);
  });

check('markdown headings, file names, punctuation and inline code keep their full context',
  '<article class="markdown-body"><h1>README.md</h1>' +
  '<p>Run <code>npm ci</code>; then read <code>package-lock.json</code>.</p>' +
  '<p>Version v0.8.0, C++ and 404: ready?</p></article>',
  { settings: { translationOnly: true } }, async page => {
    const before = await page.locator('article').innerHTML();
    await start(page, 3);
    const result = await inspect(page);
    const sent = result.calls.flatMap(call => call.texts);
    assert.ok(sent.some(text => text.includes('README.md')));
    assert.ok(sent.some(text => text.includes('Run [[PGL_CODE_0]]; then read [[PGL_CODE_1]].')));
    assert.ok(sent.some(text => text.includes('Version v0.8.0, C++ and 404: ready?')));
    assert.ok(!sent.some(text => text.includes('npm ci') || text.includes('package-lock.json')));
    assert.equal(await page.locator('.et-translation code').count(), 2);
    assert.deepEqual(await page.locator('.et-translation code').allTextContents(), ['npm ci', 'package-lock.json']);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('article').innerHTML(), before);
  });

check('GitHub file rows translate documentation names without changing links',
  '<table><tbody><tr><td class="react-directory-row-name-cell-large-screen">' +
  '<div class="react-directory-filename-column"><svg aria-hidden="true"></svg>' +
  '<div class="overflow-hidden"><div class="react-directory-filename-cell">' +
  '<div class="react-directory-truncate"><a title="README.md" aria-label="README.md, (File)" ' +
  'class="Link--primary" href="/qinmuran0316/PageLingo/blob/main/README.md">README.md</a>' +
  '</div></div></div></div></td></tr></tbody></table>',
  { settings: { translationOnly: true }, mock: { translations: {
    'README.md': 'README.md', 'README.md, (File)': 'README.md，（文件）',
  } } }, async page => {
    const before = await page.locator('table').innerHTML();
    await start(page, 1);
    assert.equal(await page.locator('.et-translation').textContent(), '说明文档.md');
    assert.equal(await page.locator('a.Link--primary').getAttribute('title'), '说明文档.md');
    assert.equal(await page.locator('a.Link--primary').getAttribute('aria-label'),
      '说明文档.md，（文件）');
    assert.equal(await page.locator('a.Link--primary').getAttribute('href'),
      '/qinmuran0316/PageLingo/blob/main/README.md');
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('table').innerHTML(), before);
  });

check('updating an option caption translates its label while preserving its new implicit value',
  '<main><p>Page introduction.</p><select><option id="caption">Public</option></select></main>',
  {}, async page => {
    await start(page);
    await page.evaluate(() => { document.getElementById('caption').textContent = 'Private'; });
    await page.waitForFunction(() => document.getElementById('caption').label === 'microsoft/zh-Hans::Private');
    assert.equal(await page.locator('#caption').evaluate(el => el.value), 'Private');
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#caption').getAttribute('label'), null);
    assert.equal(await page.locator('#caption').textContent(), 'Private');
  });

check('content added under a CSS-hidden ancestor waits until the ancestor becomes visible',
  '<main><p>Page introduction.</p><div id="hidden" style="display:none"><span id="later"></span></div></main>',
  {}, async page => {
    await start(page);
    await page.evaluate(() => {
      document.getElementById('later').textContent = 'New menu item';
      document.getElementById('later').title = 'New menu tooltip';
    });
    await page.waitForTimeout(400);
    assert.equal((await inspect(page)).calls.length, 1);
    await page.evaluate(() => { document.getElementById('hidden').style.display = 'block'; });
    await page.waitForFunction(() => document.getElementById('later').title ===
      'microsoft/zh-Hans::New menu tooltip' && !!document.querySelector('#hidden .et-translation'));
  });

check('root class and style changes reveal previously hidden content to translation',
  '<style>html.gated #root-hidden, html[style*="--pgl-hidden"] #style-hidden { display:none }</style>' +
    '<main><p>Visible introduction.</p><section id="root-hidden"><p>Revealed after root class change.</p></section>' +
    '<section id="style-hidden"><p>Revealed after root style change.</p></section></main>', {}, async page => {
    await page.evaluate(() => {
      document.documentElement.classList.add('gated');
      document.documentElement.style.setProperty('--pgl-hidden', '1');
    });
    await start(page);
    const initialTexts = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(!initialTexts.includes('Revealed after root class change.'));
    assert.ok(!initialTexts.includes('Revealed after root style change.'));
    await page.evaluate(() => document.documentElement.classList.remove('gated'));
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.et-translation'))
      .some(node => node.textContent.includes('Revealed after root class change.')), null, { timeout: 5000 });
    await page.evaluate(() => document.documentElement.style.removeProperty('--pgl-hidden'));
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.et-translation'))
      .some(node => node.textContent.includes('Revealed after root style change.')), null, { timeout: 5000 });
    const result = await inspect(page);
    assert.ok(result.calls.flatMap(call => call.texts).includes('Revealed after root class change.'));
    assert.ok(result.calls.flatMap(call => call.texts).includes('Revealed after root style change.'));
  }, 12000);

check('root direction changes reveal content styled by direction',
  '<style>html:dir(rtl) #direction-hidden { display:none }</style><main><p>Visible introduction.</p>' +
    '<section id="direction-hidden"><p>Revealed after direction change.</p></section></main>', {}, async page => {
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
    await start(page);
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).includes('Revealed after direction change.'));
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.et-translation'))
      .some(node => node.textContent.includes('Revealed after direction change.')), null, { timeout: 5000 });
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Revealed after direction change.'));
  }, 8000);

check('unrelated root attributes do not trigger a full page rescan', paragraphs(20), {}, async page => {
    await start(page, 20);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => window.__TEST.session.scanStats.slices);
    await page.evaluate(() => document.documentElement.setAttribute('aria-label', 'Page landmark'));
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => window.__TEST.session.scanStats.slices);
    assert.equal(after, before);
  });

check('large-page attribute translation follows the same viewport limit as ordinary text',
  paragraphs(170) + '<input id="distant" placeholder="Search distant content">', {}, async page => {
    await start(page);
    assert.equal((await inspect(page)).mode, 'viewport');
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).includes('Search distant content'));
    await page.locator('#distant').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.getElementById('distant').placeholder ===
      'microsoft/zh-Hans::Search distant content');
  });

check('stopping before a delayed attribute response preserves the original prompt',
  '<main><p>Page introduction.</p><input id="search" placeholder="Search repositories"></main>',
  { mock: { latencyMs: 600 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#search').getAttribute('placeholder'), 'Search repositories');
    assert.equal((await inspect(page)).translated, 0);
    assert.equal((await inspect(page)).calls[0].aborted, true);
  });

check('detaching translated controls releases attribute targets and source-run references',
  '<main><p>Page introduction.</p><nav>Menu heading <button title="Settings">Settings</button>' +
  '<input placeholder="Search repositories"></nav></main>', {}, async page => {
    await start(page);
    await page.evaluate(() => document.querySelector('nav').remove());
    await page.waitForFunction(() => window.__TEST.session.attributeTargets.size === 0 &&
      window.__TEST.session.textRuns.size === 0);
    assert.equal(await page.evaluate(() => Array.from(window.__TEST.session.elements).every(el => el.isConnected)), true);
  });

check('changing a submit control into a text field during a request preserves user input',
  '<main><p>Page introduction.</p><input id="control" type="submit" value="Save changes"></main>',
  { mock: { latencyMs: 500 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => {
      const input = document.getElementById('control');
      input.type = 'text';
      input.value = 'PRIVATE_USER_INPUT';
    });
    await idle(page, 1);
    assert.equal(await page.locator('#control').inputValue(), 'PRIVATE_USER_INPUT');
    assert.equal(await page.locator('#control').getAttribute('value'), 'Save changes');
    assert.ok(!(await inspect(page)).calls.flatMap(call => call.texts).includes('PRIVATE_USER_INPUT'));
  });

check('new translation opt-outs restore attribute hints and can be removed later',
  '<main><p>Page introduction.</p><input id="search" placeholder="Search repositories"></main>',
  {}, async page => {
    await start(page);
    await page.evaluate(() => document.getElementById('search').setAttribute('translate', 'no'));
    await page.waitForFunction(() => document.getElementById('search').placeholder === 'Search repositories');
    const calls = (await inspect(page)).calls.length;
    await page.evaluate(() => {
      document.getElementById('search').placeholder = 'Search issues';
      document.getElementById('search').removeAttribute('translate');
    });
    await page.waitForFunction(() => document.getElementById('search').placeholder ===
      'microsoft/zh-Hans::Search issues');
    assert.equal((await inspect(page)).calls.length, calls + 1);
  });

check('120 offscreen paragraphs are sent in one Microsoft request and shown together',
  paragraphs(120), {}, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.mode, 'all');
    assert.equal(result.calls.length, 1);
    assert.equal(result.calls[0].texts.length, 120);
    assert.equal(result.translated, 120);
    assert.deepEqual(result.renders.map(render => render.count), [120]);
    assert.ok(await page.locator('#p119 .et-translation').count());
  });

check('a large inline paragraph avoids a long DOM scan task',
  '<main><p id="many-inline">' + '<span></span>'.repeat(60000) + 'A short sentence for translation.</p></main>',
  {}, async page => {
    await start(page, 1);
    const result = await inspect(page);
    assert.equal(result.translated, 1);
    assert.deepEqual(result.calls.flatMap(call => call.texts), ['A short sentence for translation.']);
    const maxSliceMs = await page.evaluate(() => window.__TEST.session.scanStats.maxSliceMs);
    assert.ok(maxSliceMs < 100, `DOM scan slice took ${maxSliceMs.toFixed(1)}ms`);
  }, 60000);

check('multiple responses are held until the whole page can appear in one DOM update',
  paragraphs(150), { mock: { delays: [30, 650] } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.done >= 128);
    assert.equal(await page.locator('.et-translation').count(), 0);
    await idle(page, 150);
    const result = await inspect(page);
    assert.equal(result.calls.length, 2);
    assert.deepEqual(result.renders.map(render => render.count), [150]);
  });

check('only the current screen of a large document is requested, then scrolling continues',
  paragraphs(400), {}, async page => {
    const visible = await page.evaluate(() => Array.from(document.querySelectorAll('main p')).filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight;
    }).map(el => el.textContent.trim()));
    await start(page, visible.length);
    const first = await inspect(page);
    assert.equal(first.mode, 'viewport');
    const sent = first.calls.flatMap(call => call.texts);
    assert.deepEqual(new Set(sent), new Set(visible));
    assert.equal(await page.locator('#p399 .et-translation').count(), 0);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => !!document.querySelector('#p399 .et-translation'));
    const next = await inspect(page);
    assert.ok(next.translated > first.translated);
    assert.ok(next.translated < 400);
  });

check('opening translation while already near the bottom does not request the top',
  paragraphs(400), {}, async page => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await start(page);
    const result = await inspect(page);
    assert.equal(result.mode, 'viewport');
    assert.ok(result.calls.flatMap(call => call.texts).some(text => text.startsWith('Paragraph 399:')));
    assert.ok(!result.calls.flatMap(call => call.texts).some(text => text.startsWith('Paragraph 0:')));
  });

check('a large character count selects viewport scope even with few paragraphs',
  paragraphs(30, 'A longer sentence with useful context. '.repeat(60)), {}, async page => {
    await start(page);
    const result = await inspect(page);
    assert.equal(result.mode, 'viewport');
    assert.ok(result.translated > 0 && result.translated < 30);
  });

check('forced whole-page mode remains available for large documents',
  paragraphs(200), { settings: { fullPage: true } }, async page => {
    await start(page, 200);
    const result = await inspect(page);
    assert.equal(result.translated, 200);
    assert.deepEqual(result.renders.map(render => render.count), [200]);
  });

check('a growing page switches to viewport scope before sending new distant content',
  paragraphs(8), {}, async page => {
    await start(page, 8);
    await page.evaluate(() => {
      const container = document.createElement('section');
      container.innerHTML = Array.from({ length: 300 }, (_, index) =>
        `<p id="dynamic${index}">Dynamic paragraph ${index} with readable English.</p>`).join('');
      document.body.appendChild(container);
    });
    await page.waitForFunction(() => window.__TEST.session.scanMode === 'viewport');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#dynamic299 .et-translation').count(), 0);
  });

check('100 identical paragraphs are deduplicated and rendered in one update',
  '<main>' + '<p>Repeated text from the same document.</p>'.repeat(100) + '</main>', {}, async page => {
    await start(page, 100);
    const result = await inspect(page);
    assert.equal(result.calls.length, 1);
    assert.equal(result.calls[0].texts.length, 1);
    assert.equal(result.translated, 100);
    assert.deepEqual(result.renders.map(render => render.count), [100]);
  });

check('cached and new paragraphs still appear together', paragraphs(2), {}, async page => {
  await start(page, 2);
  await page.evaluate(() => {
    window.__TEST.stopTranslation();
    document.querySelector('main').insertAdjacentHTML('beforeend', '<p>One newly added English paragraph.</p>');
    window.__renders = [];
    window.__TEST.startTranslation();
  });
  await idle(page, 3);
  const result = await inspect(page);
  assert.equal(result.calls.length, 2);
  assert.equal(result.calls[1].texts.length, 1);
  assert.deepEqual(result.renders.map(render => render.count), [3]);
});

check('translation-only mode waits for the complete page before hiding originals',
  paragraphs(150), { settings: { translationOnly: true }, mock: { delays: [30, 550] } }, async page => {
    const before = await page.locator('main').innerHTML();
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.done >= 128);
    assert.equal(await page.locator('.et-source-hidden').count(), 0);
    await idle(page, 150);
    assert.equal(await page.locator('.et-source-hidden').count(), 150);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('main').innerHTML(), before);
  });

check('switching language during a request clears old batches and uses the new language',
  paragraphs(150), { mock: { delays: [30, 1500] } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.done >= 128 && window.__calls.length === 2);
    await change(page, 'target', 'ja');
    await idle(page, 150);
    const result = await inspect(page);
    assert.equal(result.failed, 0);
    assert.equal(result.translated, 150);
    assert.ok(result.translations.every(text => text.startsWith('microsoft/ja::')));
    assert.ok(result.calls.some(call => call.aborted));
    assert.deepEqual(result.renders.map(render => render.count), [150]);
  });

check('stopping with staged results cancels requests and prevents late DOM writes',
  paragraphs(150), { mock: { delays: [30, 1500] } }, async page => {
    const before = await page.locator('main').innerHTML();
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 2);
    await page.evaluate(() => window.__TEST.stopTranslation());
    await page.waitForTimeout(450);
    const result = await inspect(page);
    assert.equal(result.translated, 0);
    assert.equal(result.calls.length, 2);
    assert.ok(result.calls[1].aborted);
    assert.equal(await page.locator('main').innerHTML(), before);
  });

check('stopping during retry backoff prevents another request', paragraphs(1),
  { mock: { networkErrorFirst: true } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls[0]?.endedAt !== null);
    await page.evaluate(() => window.__TEST.stopTranslation());
    await page.waitForTimeout(950);
    assert.equal((await inspect(page)).calls.length, 1);
  });

check('a rejected large payload falls back to smaller requests without losing paragraphs',
  paragraphs(120), { mock: { rejectLarge: true } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.calls[0].texts.length, 120);
    assert.ok(result.calls.slice(1).every(call => call.texts.length <= 32));
    assert.equal(result.translated, 120);
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('Microsoft to DeepL fallback respects the smaller DeepL batch size', paragraphs(120),
  { settings: { autoFallback: true, deeplKey: 'TEST_ONLY_FAKE_KEY:fx' }, mock: { microsoftDenied: true } },
  async page => {
    await start(page, 120);
    const result = await inspect(page);
    const deepl = result.calls.filter(call => call.provider === 'deepl');
    assert.equal(deepl.length, 3);
    assert.ok(deepl.every(call => call.texts.length <= 50));
    assert.ok(result.translations.every(text => text.startsWith('deepl/')));
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('a fixed DeepL provider batches 120 paragraphs and displays them together', paragraphs(120),
  { settings: { provider: 'deepl', deeplKey: 'TEST_ONLY_FAKE_KEY:fx' } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.calls.length, 3);
    assert.deepEqual(result.calls.map(call => call.texts.length), [50, 50, 20]);
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('source changes while results are buffered do not publish stale translations', paragraphs(150),
  { mock: { delays: [30, 850] } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.done >= 128);
    await page.evaluate(() => { document.getElementById('p0').firstChild.nodeValue = 'Updated English source after the first response.'; });
    await idle(page, 150);
    assert.equal(await page.locator('#p0 .et-translation').textContent(),
      'microsoft/zh-Hans::Updated English source after the first response.');
    assert.deepEqual((await inspect(page)).renders.map(render => render.count), [150]);
  });

check('backgrounding pauses queued requests and foregrounding resumes the complete display', paragraphs(150),
  { mock: { latencyMs: 200 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(500);
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.locator('.et-translation').count(), 0);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await idle(page, 150);
    assert.deepEqual((await inspect(page)).renders.map(render => render.count), [150]);
  });

check('permanent failure of one batch still reveals successful translations once',
  paragraphs(150), { mock: { statuses: [200, 400], delays: [30, 500] } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.failed > 0 && !window.__TEST.session.busy &&
      document.querySelectorAll('.et-translation').length === 128);
    const result = await inspect(page);
    assert.equal(result.calls.length, 2);
    assert.equal(result.failed, 22);
    assert.deepEqual(result.renders.map(render => render.count), [128]);
  });

check('selection requests get priority over a queued page batch', paragraphs(150),
  { mock: { latencyMs: 600 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => {
      window.__selectionTask = window.__TEST.translateTexts(['Translate my selected sentence.'], 'zh-CN', 'selection');
    });
    await idle(page, 150);
    const result = await inspect(page);
    assert.equal(result.calls[1].texts[0], 'Translate my selected sentence.');
    assert.equal(result.translated, 150);
  });

check('replacing the whole body keeps translation observation and controls alive',
  '<p>Initial body article.</p>', {}, async page => {
    await start(page);
    await page.evaluate(() => {
      const replacement = document.createElement('body');
      replacement.innerHTML = '<main><p id="replacement">Replacement article text.</p></main>';
      document.documentElement.replaceChild(replacement, document.body);
    });
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('.et-translation')).some(node =>
        node.textContent.includes('Replacement article text.')));
    const result = await inspect(page);
    assert.ok(result.calls.flatMap(call => call.texts).includes('Replacement article text.'));
    assert.equal(await page.evaluate(() => document.querySelector('#et-translator-host') === window.__TEST.getUi().host), true);
    await page.evaluate(() => {
      const paragraph = document.createElement('p');
      paragraph.textContent = 'Later content in replacement body.';
      document.querySelector('main').appendChild(paragraph);
    });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.et-translation'))
      .some(node => node.textContent.includes('Later content in replacement body.')));
    assert.ok((await inspect(page)).calls.flatMap(call => call.texts).includes('Later content in replacement body.'));
  });

check('429 retry-after wakes queued page work near the provider deadline', paragraphs(300),
  { settings: { fullPage: true }, mock: { statuses: [429, 429], headers: 'Retry-After: 3\r\n', latencyMs: 30 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length >= 2);
    const firstAt = await page.evaluate(() => Math.min(...window.__calls.map(call => call.at)));
    await page.waitForFunction(() => window.__calls.length >= 3, null, { timeout: 8000 });
    const retryAt = await page.evaluate(() => window.__calls[2].at);
    assert.ok(retryAt - firstAt >= 2500, 'must honor Retry-After');
    assert.ok(retryAt - firstAt < 8000, 'must not wait for the old fixed 15-second delay');
  });

check('cooling expiry during pump scheduling does not add a fallback delay', '<p>Scheduler fixture.</p>', {}, async page => {
    const delay = await page.evaluate(() => {
      const { session, providerStates, schedulePump } = window.__TEST;
      const oldNow = Date.now;
      const wasActive = session.active;
      const oldCoolingUntil = providerStates.microsoft.coolingUntil;
      let calls = 0;
      if (session.retryTimer) clearTimeout(session.retryTimer);
      session.retryTimer = 0;
      session.retryDueAt = 0;
      session.active = true;
      providerStates.microsoft.coolingUntil = 1001;
      Date.now = () => ++calls === 1 ? 1000 : 1001;
      let dueAt;
      try {
        schedulePump(0);
        dueAt = session.retryDueAt;
      } finally {
        if (session.retryTimer) clearTimeout(session.retryTimer);
        session.retryTimer = 0;
        session.retryDueAt = 0;
        session.active = wasActive;
        providerStates.microsoft.coolingUntil = oldCoolingUntil;
        Date.now = oldNow;
      }
      return dueAt - 1001;
    });
    assert.equal(delay, 0, 'an expired cooling window should trigger an immediate recheck');
  });

check('429 is honored without immediately retrying the same provider', paragraphs(1),
  { mock: { statuses: [429], headers: 'Retry-After: 3\r\n' } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.failed === 1);
    await page.waitForTimeout(500);
    assert.equal((await inspect(page)).calls.length, 1);
    const parsed = await page.evaluate(() => ({
      seconds: window.__TEST.parseRetryAfter('Retry-After: 3\r\n'),
      date: window.__TEST.parseRetryAfter('Retry-After: ' + new Date(Date.now() + 6000).toUTCString()),
    }));
    assert.equal(parsed.seconds, 3000);
    assert.ok(parsed.date > 4000 && parsed.date <= 6000);
  });

check('saved keys are not exposed and only DeepL Free keys are accepted', paragraphs(1),
  { settings: { deeplKey: 'TEST_ONLY_FAKE_KEY:fx' } }, async page => {
    const result = await page.evaluate(() => ({
      shadow: document.getElementById('et-translator-host').shadowRoot,
      input: window.__TEST.getUi().deeplKey.value,
    }));
    assert.deepEqual(result, { shadow: null, input: '' });
    await change(page, 'deeplKey', 'PAID_KEY_SHOULD_NOT_BE_ACCEPTED');
    assert.equal(await page.evaluate(() => window.__TEST.settings.deeplKey), 'TEST_ONLY_FAKE_KEY:fx');
  });

check('switching providers obtains that provider instead of reusing another cache', paragraphs(1),
  {}, async page => {
    await start(page);
    await change(page, 'provider', 'google');
    await idle(page, 1);
    const result = await inspect(page);
    assert.deepEqual(result.calls.map(call => call.provider), ['microsoft', 'google']);
    assert.ok(result.translations[0].startsWith('google/'));
  });

check('French is translated when English is the target',
  '<p lang="fr">Bonjour le monde, cette page parle de traduction.</p>',
  { settings: { targetLang: 'en' } }, async page => {
    await start(page);
    assert.equal((await inspect(page)).calls[0].target, 'en');
  });

check('Traditional Chinese can be translated into Simplified Chinese',
  '<p lang="zh-Hant">這是一段需要轉換的繁體中文內容。</p>', {}, async page => {
    await start(page);
    assert.equal((await inspect(page)).calls.length, 1);
  });

check('CSS-hidden and aria-hidden content stays out of requests',
  '<p>Hello <span style="display:none">SECRET_HIDDEN</span><span aria-hidden="true">SECRET_ARIA</span> world.</p>',
  {}, async page => {
    await start(page);
    assert.deepEqual((await inspect(page)).calls[0].texts, ['Hello world.']);
  });

check('opacity-hidden content waits for visibility before translation',
  '<style>.transparent { opacity: 0 }</style><main><p>Visible page introduction.</p>' +
  '<section id="transparent" class="transparent"><p>Hidden by opacity.</p>' +
  '<button title="Hidden opacity tooltip">Action</button></section></main>', {}, async page => {
    await start(page, 1);
    const initial = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(!initial.some(text => text.includes('Hidden by opacity.') || text.includes('Hidden opacity tooltip')));
    await page.evaluate(() => { document.querySelector('#transparent').style.opacity = '1'; });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.et-translation'))
      .some(node => node.textContent.includes('Hidden by opacity.')), null, { timeout: 5000 });
    const finalTexts = (await inspect(page)).calls.flatMap(call => call.texts);
    assert.ok(finalTexts.some(text => text.includes('Hidden by opacity.')));
    assert.ok(finalTexts.some(text => text.includes('Hidden opacity tooltip')));
  });

check('inline markup dividing a word does not add spaces',
  '<p>A <span>trans</span><span>lator</span> helps readers.</p>', {}, async page => {
    await start(page);
    assert.deepEqual((await inspect(page)).calls[0].texts, ['A translator helps readers.']);
  });

check('text added to an existing empty node is translated',
  '<main><p>Hello world.</p><p id="later"></p></main>', {}, async page => {
    await start(page);
    await page.evaluate(() => { document.getElementById('later').textContent = 'New English content arrived.'; });
    await page.waitForFunction(() => !!document.querySelector('#later .et-translation'));
    assert.equal((await inspect(page)).translated, 2);
  });

check('removing a source child updates its translation',
  '<p id="source">Hello <span id="old">from the old content</span> world.</p>', {}, async page => {
    await start(page);
    await page.evaluate(() => document.getElementById('old').remove());
    await page.waitForFunction(() => window.__calls.length === 2 &&
      document.querySelector('.et-translation')?.textContent === 'microsoft/zh-Hans::Hello world.');
  });

check('removed feed items release translation references', paragraphs(3), {}, async page => {
  await start(page, 3);
  await page.evaluate(() => document.querySelector('main').remove());
  await page.waitForFunction(() => window.__TEST.session.translations.size === 0);
  assert.equal(await page.evaluate(() => window.__TEST.session.renderQueue.size), 0);
});

check('frequently changing content pauses and remains manually retryable', paragraphs(1),
  {}, async page => {
    await start(page);
    for (let index = 1; index <= 5; index++) {
      await page.evaluate(value => { document.getElementById('p0').firstChild.nodeValue = `Changing English content ${value}.`; }, index);
      await page.waitForFunction(value => {
        const state = window.__TEST.getState(document.getElementById('p0'));
        return state && (state.status === 'paused' || (state.text.includes(`content ${value}.`) && state.status === 'done'));
      }, index);
    }
    assert.equal(await page.evaluate(() => window.__TEST.getState(document.getElementById('p0')).status), 'paused');
    assert.ok((await inspect(page)).calls.length <= 4);
    await page.evaluate(() => window.__TEST.getUi().retry.click());
    await page.waitForFunction(() => document.querySelector('.et-translation')?.textContent.includes('content 5.'));
  });

check('Google sends 120 paragraphs in a single POST and displays them together',
  paragraphs(120), { settings: { provider: 'google' } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.calls.length, 1);
    assert.equal(result.calls[0].method, 'POST');
    assert.equal(result.calls[0].texts.length, 120);
    assert.ok(result.translations.every(text => text.startsWith('google/zh-CN::')));
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('Google batches keep long text and reserved characters intact',
  '<p id="source">' + 'Symbols &amp; plus+equals= hash#question? 中文. '.repeat(30) + '</p>',
  { settings: { provider: 'google' } }, async page => {
    const original = await page.locator('#source').textContent();
    await start(page);
    const result = await inspect(page);
    assert.equal(result.calls.length, 1);
    assert.deepEqual(result.calls[0].texts, [original.trim()]);
  });

check('Google string-array responses are mapped in the original paragraph order',
  paragraphs(4), { settings: { provider: 'google' }, mock: { googleStringArray: true } }, async page => {
    await start(page, 4);
    const result = await inspect(page);
    assert.equal(result.calls.length, 1);
    for (let index = 0; index < 4; index++) assert.ok(result.translations[index].includes(`Paragraph ${index}:`));
  });

check('Google responses across two batches still display as a whole page',
  paragraphs(150), { settings: { provider: 'google' }, mock: { delays: [30, 550] } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.done >= 128);
    assert.equal(await page.locator('.et-translation').count(), 0);
    await idle(page, 150);
    const result = await inspect(page);
    assert.equal(result.calls.length, 2);
    assert.deepEqual(result.renders.map(render => render.count), [150]);
  });

check('a mismatched Google response falls back without shifting translations',
  paragraphs(120), { settings: { provider: 'google', autoFallback: true }, mock: { googleBadCount: true } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.deepEqual(result.calls.map(call => call.provider), ['google', 'microsoft']);
    assert.ok(result.translations.every(text => text.startsWith('microsoft/')));
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('empty Google translations leave the original content visible', paragraphs(3),
  { settings: { provider: 'google', translationOnly: true }, mock: { googleEmptyItem: true } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.failed === 3);
    assert.equal(await page.locator('.et-translation').count(), 0);
    assert.equal(await page.locator('.et-source-hidden').count(), 0);
  });

check('HTML-looking Google results remain literal text', paragraphs(1),
  { settings: { provider: 'google' }, mock: { googleLiteralHtml: true } }, async page => {
    await start(page);
    assert.equal(await page.locator('.et-translation img').count(), 0);
    assert.equal(await page.locator('.et-translation').textContent(), '<img src=x onerror="alert(1)">');
  });

check('a fast automatic primary does not start a backup request', paragraphs(120),
  { settings: { provider: 'auto', autoFallback: true } }, async page => {
    await start(page, 120);
    await page.waitForTimeout(500);
    assert.deepEqual((await inspect(page)).calls.map(call => call.provider), ['microsoft']);
  });

check('a slow automatic primary is overtaken by one batched backup and canceled', paragraphs(120),
  { settings: { provider: 'auto', autoFallback: true }, mock: { providerLatencies: { microsoft: 1800, google: 40 } } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.deepEqual(result.calls.map(call => call.provider), ['microsoft', 'google']);
    assert.equal(result.calls[1].texts.length, 120);
    assert.ok(result.calls[0].aborted);
    assert.ok(result.calls[1].at - result.calls[0].at >= 400);
    assert.ok(result.calls[1].at - result.calls[0].at < 1300);
    assert.ok(result.translations.every(text => text.startsWith('google/')));
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('automatic network failure changes route immediately without retrying the failed primary', paragraphs(2),
  { settings: { provider: 'auto', autoFallback: true }, mock: { microsoftNetworkError: true } }, async page => {
    await start(page, 2);
    const result = await inspect(page);
    assert.deepEqual(result.calls.map(call => call.provider), ['microsoft', 'google']);
    assert.ok(result.calls[1].at - result.calls[0].at < 400);
  });

check('automatic racing never probes DeepL and uses it only after both free routes fail', paragraphs(120),
  { settings: { provider: 'auto', autoFallback: true, deeplKey: 'TEST_ONLY_FAKE_KEY:fx' },
    mock: { microsoftDenied: true, googleBadCount: true } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.deepEqual(result.calls.map(call => call.provider), ['microsoft', 'google', 'deepl', 'deepl', 'deepl']);
    assert.ok(result.calls[2].at >= result.calls[1].endedAt);
    assert.ok(result.translations.every(text => text.startsWith('deepl/')));
  });

check('the selected manual provider does not start speculative requests', paragraphs(1),
  { settings: { provider: 'microsoft', autoFallback: true }, mock: { latencyMs: 550 } }, async page => {
    await start(page);
    assert.deepEqual((await inspect(page)).calls.map(call => call.provider), ['microsoft']);
  });

check('automatic routing can still shrink a rejected large request', paragraphs(120),
  { settings: { provider: 'auto', autoFallback: true }, mock: { rejectLarge: true } }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.failed, 0);
    assert.equal(result.translated, 120);
    assert.ok(result.calls.some(call => call.texts.length <= 32));
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('the next automatic round starts with the route that just won', paragraphs(2),
  { settings: { provider: 'auto', autoFallback: true }, mock: { providerLatencies: { microsoft: 1600, google: 30 } } }, async page => {
    await start(page, 2);
    await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend',
      '<p>New readable content after the faster route was selected.</p>'));
    await idle(page, 3);
    assert.deepEqual((await inspect(page)).calls.map(call => call.provider), ['microsoft', 'google', 'google']);
  });

check('stopping automatic work cancels both routes and staged display', paragraphs(120),
  { settings: { provider: 'auto', autoFallback: true }, mock: { providerLatencies: { microsoft: 1800, google: 1000 } } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 2);
    await page.evaluate(() => window.__TEST.stopTranslation());
    await page.waitForTimeout(150);
    const result = await inspect(page);
    assert.ok(result.calls.every(call => call.aborted));
    assert.equal(result.translated, 0);
  });

check('stopping before the backup timer prevents its request', paragraphs(1),
  { settings: { provider: 'auto', autoFallback: true }, mock: { latencyMs: 1800 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    await page.waitForTimeout(600);
    const result = await inspect(page);
    assert.equal(result.calls.length, 1);
    assert.ok(result.calls[0].aborted);
  });

check('reloading a translated page reuses persisted cache with zero requests', paragraphs(120),
  {}, async (page, { reload }) => {
    await start(page, 120);
    await reload();
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.calls.length, 0);
    assert.deepEqual(result.renders.map(render => render.count), [120]);
  });

check('disabling persistence leaves no saved translations for reload', paragraphs(2),
  {}, async (page, { reload }) => {
    await start(page, 2);
    await change(page, 'persistentCache', false);
    await reload();
    await start(page, 2);
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.evaluate(() => window.__store['et:cache:v1']), undefined);
  });

check('clearing cache also removes saved translations before reload', paragraphs(2),
  {}, async (page, { reload }) => {
    await start(page, 2);
    await page.evaluate(() => window.__TEST.getUi().clear.click());
    await reload();
    await start(page, 2);
    assert.equal((await inspect(page)).calls.length, 1);
  });

check('expired persisted translations are fetched again', paragraphs(2),
  {}, async (page, { reload }) => {
    await start(page, 2);
    await reload(stored => {
      const cache = JSON.parse(stored['et:cache:v1']);
      for (const entry of cache.entries) entry[3] = Date.now() - 1000;
      stored['et:cache:v1'] = JSON.stringify(cache);
      return stored;
    });
    await start(page, 2);
    assert.equal((await inspect(page)).calls.length, 1);
  });

check('corrupt persisted cache does not prevent translation', paragraphs(2),
  { storage: { 'et:cache:v1': '{bad json' } }, async page => {
    await start(page, 2);
    assert.equal((await inspect(page)).calls.length, 1);
  });

check('translation cache never falls back to page localStorage without GM storage', paragraphs(2),
  { mock: { noGMStorage: true } }, async page => {
    await start(page, 2);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    assert.equal(await page.evaluate(() => localStorage.getItem('et:cache:v1')), null);
  });

check('display switches reuse existing nodes without scans, requests or generation changes', paragraphs(4),
  {}, async page => {
    await start(page, 4);
    const generation = await page.evaluate(() => window.__TEST.session.generation);
    await change(page, 'translationOnly', true);
    assert.equal(await page.locator('.et-source-hidden').count(), 4);
    await change(page, 'translationOnly', false);
    assert.equal(await page.locator('.et-source-hidden').count(), 0);
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.evaluate(() => window.__TEST.session.generation), generation);
    assert.deepEqual((await inspect(page)).renders.map(render => render.count), [4]);
  });

check('switching display during requests preserves work and commits the chosen mode together', paragraphs(150),
  { mock: { latencyMs: 550 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 1);
    await change(page, 'translationOnly', true);
    await idle(page, 150);
    const result = await inspect(page);
    assert.equal(result.calls.length, 2);
    assert.ok(result.calls.every(call => !call.aborted));
    assert.equal(await page.locator('.et-source-hidden').count(), 150);
    assert.deepEqual(result.renders.map(render => render.count), [150]);
  });

check('one mouse click translates, right clicks toggle settings, and another click restores', paragraphs(2),
  {}, async page => {
    const rect = await page.evaluate(() => {
      const rect = window.__TEST.getUi().fab.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.click(rect.x, rect.y);
    await idle(page, 2);
    await page.mouse.click(rect.x, rect.y, { button: 'right' });
    assert.equal(await page.evaluate(() => window.__TEST.getUi().panel.hidden), false);
    assert.equal(await page.evaluate(() => window.__TEST.getUi().fab.getAttribute('aria-expanded')), 'true');
    assert.equal((await inspect(page)).calls.length, 1);
    await page.mouse.click(rect.x, rect.y, { button: 'right' });
    assert.equal(await page.evaluate(() => window.__TEST.getUi().panel.hidden), true);
    assert.equal(await page.evaluate(() => window.__TEST.getUi().fab.getAttribute('aria-expanded')), 'false');
    await page.mouse.click(rect.x, rect.y);
    assert.equal(await page.locator('.et-translation').count(), 0);
  });

check('translation-only prose keeps original links and buttons clickable in one batch',
  '<main><p>Read <a id="docs" href="/docs"><strong>documentation</strong></a> before installing. ' +
  '<button id="launch"><span>Launch</span></button></p></main>',
  { settings: { translationOnly: true }, mock: { translations: {
    Read: '阅读', documentation: '说明文档', 'before installing.': '后再安装。', Launch: '启动',
  } } }, async page => {
    const before = await page.locator('main').innerHTML();
    await page.evaluate(() => {
      window.__originalLink = document.getElementById('docs');
      window.__clicks = [];
      for (const id of ['docs', 'launch']) document.getElementById(id).addEventListener('click', event => {
        event.preventDefault(); window.__clicks.push(id);
      });
    });
    await start(page, 4);
    assert.equal((await inspect(page)).calls.length, 1);
    assert.equal(await page.locator('#docs .et-translation').textContent(), '说明文档');
    assert.equal(await page.locator('#launch .et-translation').textContent(), '启动');
    assert.equal(await page.locator('#docs').getAttribute('href'), '/docs');
    await page.locator('#docs').click();
    await page.locator('#launch').click();
    assert.deepEqual(await page.evaluate(() => window.__clicks), ['docs', 'launch']);
    assert.equal(await page.evaluate(() => window.__originalLink === document.getElementById('docs')), true);
    await change(page, 'translationOnly', false);
    await change(page, 'translationOnly', true);
    assert.equal(await page.locator('#docs').isVisible(), true);
    assert.equal((await inspect(page)).calls.length, 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('main').innerHTML(), before);
  });

const treeNames = ['README.md', 'PLAN.md', 'REVIEW.md', 'package.json', '.gitignore', 'edge-translator.user.js'];
const fileTreeHtml = '<aside><ul role="tree">' + treeNames.map((name, index) =>
  `<li role="treeitem"><a id="file${index}" title="${name}" aria-label="${name}，（文件）" ` +
  `href="/owner/repo/blob/main/${index === 0 ? '%52EADME.md' : name}?plain=1#L1"><span>${name}</span></a></li>`
).join('') + '</ul></aside>';
const unchangedFilenames = Object.fromEntries(treeNames.map(name => [name, name]));

check('GitHub sidebar file trees translate names with Chinese labels and preserve technical filenames',
  fileTreeHtml, { settings: { translationOnly: true }, mock: { translations: unchangedFilenames } }, async page => {
    const before = await page.locator('aside').innerHTML();
    await start(page, 6);
    assert.deepEqual(await page.locator('a .et-translation').allTextContents(),
      ['说明文档.md', '计划.md', '审查.md', 'package.json', '.gitignore', 'edge-translator.user.js']);
    assert.equal(await page.locator('#file0').getAttribute('href'), '/owner/repo/blob/main/%52EADME.md?plain=1#L1');
    await change(page, 'translationOnly', false);
    await change(page, 'translationOnly', true);
    assert.equal(await page.locator('#file0 .et-translation').textContent(), '说明文档.md');
    assert.equal((await inspect(page)).calls.length, 1);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('aside').innerHTML(), before);
  });

check('GitHub documentation filename aliases follow Traditional Chinese targets',
  fileTreeHtml, { settings: { translationOnly: true, targetLang: 'zh-TW' }, mock: { translations: unchangedFilenames } },
  async page => {
    await start(page, 6);
    assert.deepEqual((await page.locator('a .et-translation').allTextContents()).slice(0, 3),
      ['說明文件.md', '計畫.md', '審查.md']);
  });

check('filename aliases do not rewrite ordinary prose links',
  '<p>Open <a href="/owner/repo/blob/main/README.md">README.md</a>.</p>',
  { settings: { translationOnly: true }, mock: { translations: unchangedFilenames } }, async page => {
    await start(page, 2);
    assert.equal(await page.locator('a .et-translation').textContent(), 'README.md');
  });

check('fresh installations translate a normal page completely in one batch', paragraphs(120),
  { freshInstall: true }, async page => {
    await start(page, 120);
    const result = await inspect(page);
    assert.equal(result.mode, 'all');
    assert.equal(result.calls.length, 1);
    assert.deepEqual(result.renders.map(render => render.count), [120]);
    assert.equal(await page.locator('.et-source-hidden').count(), 120);
    assert.equal(await page.evaluate(() => window.__TEST.settings.fullPage), false);
  });

check('fresh installations request only the viewport on large pages', paragraphs(400),
  { freshInstall: true }, async page => {
    const visible = await page.locator('main p').evaluateAll(nodes => nodes.filter(el => {
      const rect = el.getBoundingClientRect(); return rect.bottom > 0 && rect.top < innerHeight;
    }).map(el => el.textContent.trim()));
    await start(page, visible.length);
    const result = await inspect(page);
    assert.equal(result.mode, 'viewport');
    assert.equal(result.calls.length, 1);
    assert.deepEqual(new Set(result.calls[0].texts), new Set(visible));
    assert.equal(await page.locator('#p399 .et-translation').count(), 0);
  });

check('legacy defaults migrate scope once and preserve a new explicit whole-page choice', paragraphs(200),
  { freshInstall: true, storage: { 'et:settings:v1': JSON.stringify({ schemaVersion: 4,
    fullPage: true, targetLang: 'ja', selection: false, persistentCache: true }) } }, async (page, context) => {
    assert.deepEqual(await page.evaluate(() => ({
      scope: window.__TEST.settings.fullPage, language: window.__TEST.settings.targetLang,
      selection: window.__TEST.settings.selection, cache: window.__TEST.settings.persistentCache,
    })), { scope: false, language: 'ja', selection: false, cache: true });
    await change(page, 'fullPage', true);
    await context.reload();
    assert.equal(await page.evaluate(() => window.__TEST.settings.fullPage), true);
    await start(page, 200);
    assert.equal((await inspect(page)).mode, 'all');
  });

check('partially failed long paragraphs retain their complete source until retry succeeds',
  '<p id="source">' + Array.from({ length: 20 }, (_, index) =>
    'Paragraph part ' + index + ': ' + 'readable context '.repeat(100) + '. ').join('') + 'END_OF_LONG_PARAGRAPH</p>',
  { settings: { fullPage: true, translationOnly: true }, mock: { statuses: [200, 400, 200] } }, async page => {
    const before = await page.locator('#source').innerHTML();
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.failed > 0 && !window.__TEST.session.busy &&
      !!document.querySelector('#source .et-translation'));
    const state = await page.evaluate(() => {
      const state = window.__TEST.getState(document.getElementById('source'));
      return { parts: state.chunks.length, failed: state.failedParts.size };
    });
    assert.equal(state.parts, 20);
    assert.equal(state.failed, 7);
    assert.equal(await page.locator('#source .et-source-hidden').count(), 0);
    assert.ok((await page.locator('#source').innerText()).includes('END_OF_LONG_PARAGRAPH'));
    await change(page, 'translationOnly', false);
    await change(page, 'translationOnly', true);
    assert.equal(await page.locator('#source .et-source-hidden').count(), 0);
    await page.evaluate(() => window.__TEST.getUi().retry.click());
    await page.waitForFunction(() => window.__TEST.getState(document.getElementById('source')).status === 'done' &&
      !!document.querySelector('#source .et-source-hidden'));
    assert.ok((await page.locator('#source .et-translation').innerText()).includes('END_OF_LONG_PARAGRAPH'));
    assert.equal((await inspect(page)).calls.length, 3);
    await page.evaluate(() => window.__TEST.stopTranslation());
    assert.equal(await page.locator('#source').innerHTML(), before);
  });

check('continuous feed additions cannot postpone the complete initial translation round', paragraphs(150),
  { settings: { fullPage: true }, mock: { latencyMs: 450, delays: [30, 650] } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__TEST.session.stats.done >= 128);
    assert.equal(await page.locator('.et-translation').count(), 0);
    await page.evaluate(() => {
      window.__feedIndex = 0;
      window.__feedTimer = setInterval(() => document.querySelector('main').insertAdjacentHTML('beforeend',
        `<p id="feed${++window.__feedIndex}">Live update ${window.__feedIndex}.</p>`), 80);
    });
    try {
      await page.waitForFunction(() => !!document.querySelector('#p149 .et-translation'), null, { timeout: 3500 });
      assert.deepEqual((await inspect(page)).renders[0].count, 150);
      assert.ok(await page.evaluate(() => window.__feedIndex > 0));
      assert.equal(await page.locator('#p0 .et-translation').count(), 1);
      assert.ok(await page.evaluate(() => window.__TEST.session.inFlight > 0 || window.__TEST.session.queue.length > 0));
    } finally { await page.evaluate(() => clearInterval(window.__feedTimer)); }
    const last = await page.evaluate(() => window.__feedIndex);
    await page.waitForFunction(index => !!document.querySelector(`#feed${index} .et-translation`), last);
    await idle(page, 150 + last);
  });

async function selectAndOpen(page, selector) {
  await page.evaluate(selector => {
    const range = document.createRange(); range.selectNodeContents(document.querySelector(selector));
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, selector);
  await page.waitForFunction(() => !window.__TEST.getUi().selBtn.hidden);
  await page.evaluate(() => window.__TEST.getUi().selBtn.click());
}

check('a source edit in the final animation frame keeps the original round atomic', paragraphs(150),
  {}, async page => {
    await page.evaluate(() => {
      window.__frameEdited = false;
      const watch = () => {
        if (window.__TEST.session.stats.done >= 150 && !window.__frameEdited) {
          window.__frameEdited = true;
          document.getElementById('p0').firstChild.nodeValue = 'Edited immediately before display.';
        } else if (!window.__frameEdited) requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
      window.__TEST.startTranslation();
    });
    await page.waitForFunction(() => document.querySelector('#p0 .et-translation')?.textContent ===
      'microsoft/zh-Hans::Edited immediately before display.');
    await idle(page, 151);
    assert.equal(await page.evaluate(() => window.__frameEdited), true);
    assert.deepEqual((await inspect(page)).renders.map(render => render.count), [150]);
  });

check('closing a selection card aborts its active request without late results',
  '<p id="selection">Select this readable phrase.</p>', { mock: { latencyMs: 900 } }, async page => {
    await selectAndOpen(page, '#selection');
    await page.waitForFunction(() => window.__calls.length === 1);
    await page.evaluate(() => window.__TEST.getUi().selClose.click());
    await page.waitForFunction(() => window.__calls[0].aborted);
    assert.equal(await page.evaluate(() => window.__TEST.getUi().selCard.hidden), true);
    await page.waitForTimeout(950);
    assert.equal(await page.evaluate(() => window.__TEST.getUi().selCard.hidden), true);
    assert.equal((await inspect(page)).calls.length, 1);
  });

check('a new selection cancels the old one and only the new result is displayed',
  '<p id="first">First selected phrase.</p><p id="second">Second selected phrase.</p>',
  { mock: { delays: [1200, 30] } }, async page => {
    await selectAndOpen(page, '#first');
    await page.waitForFunction(() => window.__calls.length === 1);
    await selectAndOpen(page, '#second');
    await page.waitForFunction(() => window.__TEST.getUi().selResult.dataset.state === 'done');
    assert.equal((await inspect(page)).calls[0].aborted, true);
    assert.equal(await page.evaluate(() => window.__TEST.getUi().selResult.textContent),
      'microsoft/zh-Hans::Second selected phrase.');
  });

check('closing a queued selection removes it without interrupting page translation', paragraphs(150),
  { mock: { latencyMs: 1000 } }, async page => {
    await page.evaluate(() => window.__TEST.startTranslation());
    await page.waitForFunction(() => window.__calls.length === 2);
    await selectAndOpen(page, '#p0');
    await page.evaluate(() => window.__TEST.getUi().selClose.click());
    await idle(page, 150);
    assert.equal((await inspect(page)).calls.length, 2);
    assert.ok((await inspect(page)).calls.every(call => !call.aborted));
  });
