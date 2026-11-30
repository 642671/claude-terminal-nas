'use strict';
const { chromium } = require('playwright');
const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
let cookie = '';
const results = [];
function check(name, ok, detail = '') { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); }
async function req(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), cookie };
  const r = await fetch(BASE + path, { ...options, headers });
  const t = r.headers.get('content-type') || '';
  const d = t.includes('application/json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(`${path} -> ${r.status} ${JSON.stringify(d)}`);
  return d;
}
async function login() {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  if (!r.ok) throw new Error('login failed');
  cookie = r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
}

(async () => {
  await login();
  const info = await req('/api/state');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  if (await page.locator('#login').isVisible().catch(() => false)) {
    await page.fill('#login-form input[name="password"]', PASS);
    await page.click('#login-form button[type="submit"]');
  }
  await page.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => localStorage.removeItem('cc_archived_open'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(800);

  // 20. no native select
  const selects = await page.evaluate(() => document.querySelectorAll('select').length);
  check('20 no native <select>', selects === 0, `found ${selects}`);

  // 21. keyboard / esc / outside
  await page.click('#sort-select .cs-trigger');
  check('21a dropdown opens', await page.locator('#sort-select .cs-menu').isVisible());
  await page.keyboard.press('Escape');
  check('21b Esc closes dropdown', !(await page.locator('#sort-select .cs-menu').isVisible()));
  await page.click('#sort-select .cs-trigger');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const sortValue = await page.evaluate(() => document.getElementById('sort-select')._cs.value);
  check('21c keyboard selects option', ['recent', 'created', 'group'].includes(sortValue), sortValue);
  await page.click('#sort-select .cs-trigger');
  await page.mouse.click(900, 300);
  check('21d outside click closes', !(await page.locator('#sort-select .cs-menu').isVisible()));
  await page.click('#effort-trigger');
  check('21e effort panel opens', await page.locator('#effort-menu').isVisible());
  await page.keyboard.press('Escape');
  check('21f effort panel Esc closes', !(await page.locator('#effort-menu').isVisible()));

  // 22. archive -> restore -> delete only in archive
  const temp = await req('/api/conversations', { method: 'POST', body: JSON.stringify({ workspace_id: info.default_workspace_id }) });
  await req(`/api/chat`, { method: 'POST', body: JSON.stringify({ conversation_id: temp.id, message: '归档测试' }) });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  const item = page.locator(`.conv-item[data-id="${temp.id}"]`);
  await item.scrollIntoViewIfNeeded();
  await item.locator('[data-conv-menu]').click({ force: true });
  await item.locator('[data-conv-menu-panel] [data-action="archive"]').click();
  await page.waitForTimeout(900);
  const activeCount = await page.locator(`#conv-list .conv-item[data-id="${temp.id}"]`).count();
  const archivedCount = await page.locator(`#archived-list .conv-item[data-id="${temp.id}"]`).count();
  check('22a archive removes from history', activeCount === 0, `active=${activeCount}`);
  check('22b archive appears in archived list', archivedCount === 1, `archived=${archivedCount}`);
  await page.locator('#archive-toggle').click();
  await page.waitForTimeout(300);
  const restoreBtn = page.locator(`#archived-list .conv-item[data-id="${temp.id}"] [data-action="restore"]`);
  check('22c archived item has restore', await restoreBtn.isVisible());
  check('22d active item had no delete action', await page.locator('#conv-list [data-action="destroy"]').count() === 0);
  await restoreBtn.click();
  await page.waitForTimeout(900);
  check('22e restore returns to history', await page.locator(`#conv-list .conv-item[data-id="${temp.id}"]`).count() === 1);
  // archive again and permanently delete (two confirms)
  await req(`/api/conversations/${temp.id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  if (!(await page.locator('#archived-list').isVisible())) await page.locator('#archive-toggle').click();
  let dialogs = 0;
  page.on('dialog', async (d) => { dialogs += 1; await d.accept(); });
  await page.locator(`#archived-list .conv-item[data-id="${temp.id}"] [data-action="destroy"]`).click();
  await page.waitForTimeout(900);
  check('22f permanent delete needs two confirms', dialogs >= 2, `dialogs=${dialogs}`);
  check('22g deleted from archived', await page.locator(`#archived-list .conv-item[data-id="${temp.id}"]`).count() === 0);

  // 23. bot template wall
  await page.click('#new-bot');
  await page.waitForTimeout(300);
  const templates = await page.locator('.template-card').count();
  check('23a template wall has 5 templates + blank', templates === 6, `count=${templates}`);
  await page.locator('.template-card[data-template="coder"]').click();
  const pref = await page.evaluate(() => {
    const f = document.getElementById('bot-create-form');
    return { name: f.elements.name.value, soul: f.elements.soul.value, model: f.elements.default_model.value, effort: document.getElementById('bot-create-effort')._cs.value };
  });
  check('23b template prefills name/instruction/model', pref.name === '代码工程师' && pref.soul.includes('软件工程师') && Boolean(pref.model), JSON.stringify(pref));
  await page.locator('#bot-create-modal [data-close="bot-create-modal"]').first().click();

  // 24. collapse persists
  await page.click('#collapse-sidebar');
  await page.waitForTimeout(300);
  const collapsed = await page.evaluate(() => document.body.classList.contains('sidebar-collapsed'));
  const sidebarVisible = await page.locator('#sidebar').isVisible();
  check('24a collapse hides sidebar and fills main', collapsed && !sidebarVisible);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  check('24b collapse state survives reload', await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')));
  await page.click('#menu-btn');
  await page.waitForTimeout(300);
  check('24c can expand again', !(await page.evaluate(() => document.body.classList.contains('sidebar-collapsed'))));

  // 25. running indicator + stop
  await page.click('#new-chat');
  await page.waitForTimeout(600);
  await page.fill('#input', '慢速回复，测试执行状态与停止按钮');
  await page.click('#send-btn');
  await page.waitForTimeout(1800);
  const runningItem = await page.locator('.conv-item.is-running').count();
  const bannerVisible = await page.locator('#run-banner').isVisible();
  const timer1 = await page.locator('#run-timer').textContent();
  await page.waitForTimeout(1200);
  const timer2 = await page.locator('#run-timer').textContent();
  check('25a sidebar shows running item', runningItem >= 1, `count=${runningItem}`);
  check('25b message area shows running banner + timer', bannerVisible && /\d\d:\d\d/.test(timer1), timer1);
  check('25c timer advances', timer1 !== timer2, `${timer1} -> ${timer2}`);
  await page.click('#run-stop');
  await page.waitForTimeout(3500);
  const stillRunning = await page.locator('.conv-item.is-running').count();
  check('25d/11 stop interrupts generation', stillRunning === 0, `still running=${stillRunning}`);

  // 26. model panel grouping/search/config + manager CRUD
  await page.click('#model-trigger');
  await page.waitForTimeout(300);
  const groups = await page.locator('.model-group').count();
  check('26a model panel grouped by provider', groups >= 2, `groups=${groups}`);
  await page.fill('#model-search', 'mini');
  await page.waitForTimeout(200);
  const filtered = await page.locator('.model-option').count();
  const filteredText = await page.locator('.model-option').first().textContent();
  check('26b model search filters', filtered === 1 && filteredText.includes('mini'), `count=${filtered}`);
  await page.click('#model-config-open');
  await page.waitForTimeout(600);
  check('26c config jumps to model manager', await page.locator('#models-modal').isVisible() && (await page.locator('.provider-card').count()) >= 2);
  await page.click('#provider-add');
  await page.waitForTimeout(300);
  await page.fill('#provider-form input[name="name"]', '验收临时');
  await page.fill('#provider-form input[name="base_url"]', 'http://10.18.15.157:19190');
  await page.fill('#provider-form input[name="api_key"]', 'sk-accept-1234');
  await page.fill('#provider-form textarea[name="models"]', 'accept-model');
  await page.locator('#provider-form button[type="submit"]').click();
  await page.waitForTimeout(1200);
  const card = page.locator('.provider-card', { hasText: '验收临时' });
  check('26d provider add', await card.count() === 1);
  await card.locator('[data-provider-action="test"]').click();
  await page.waitForTimeout(1500);
  const statusText = await card.textContent();
  check('26e provider test connection', statusText.includes('已连接'), statusText.slice(0, 80));
  await card.locator('[data-provider-action="edit"]').click();
  await page.waitForTimeout(300);
  await page.fill('#provider-form input[name="name"]', '验收临时改');
  await page.locator('#provider-form button[type="submit"]').click();
  await page.waitForTimeout(1000);
  check('26f provider edit', await page.locator('.provider-card', { hasText: '验收临时改' }).count() === 1);
  await page.locator('.provider-card', { hasText: '验收临时改' }).locator('[data-provider-action="delete"]').click();
  await page.waitForTimeout(1000);
  check('26g provider delete', await page.locator('.provider-card', { hasText: '验收临时改' }).count() === 0);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
