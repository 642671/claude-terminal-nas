'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
const demo = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '.shots', 'demo.json'), 'utf8'));
const OUT = path.resolve(__dirname, '..', '.shots', 'p5');
fs.mkdirSync(OUT, { recursive: true });

async function login(page) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => { localStorage.removeItem('cc_sidebar_collapsed'); localStorage.setItem('cc_archived_open', '1'); });
  await page.reload({ waitUntil: 'networkidle' });
  if (await page.locator('#login').isVisible().catch(() => false)) {
    await page.fill('#login-form input[name="password"]', PASS);
    await page.click('#login-form button[type="submit"]');
  }
  await page.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
  await page.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
  await page.waitForTimeout(1000);
}
async function shot(page, name, opts = {}) {
  await page.screenshot({ path: path.join(OUT, name), ...opts });
  console.log('shot', name);
}
async function openConv(page, id) {
  const item = page.locator(`#conv-list .conv-item[data-id="${id}"]`);
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await page.waitForTimeout(900);
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page);

  // 01 custom dropdown (sort) — checkmark + rotated arrow
  await page.locator('#sort-select .cs-trigger').click();
  await page.waitForTimeout(300);
  await shot(page, 'p5-01-dropdown.png');
  await page.keyboard.press('Escape');

  // 02 archive group with restore / permanent delete
  await page.waitForTimeout(300);
  await shot(page, 'p5-02-archive.png');

  // 03 bot template wall
  await page.click('#new-bot');
  await page.waitForTimeout(500);
  await shot(page, 'p5-03-bot-templates.png');
  await page.locator('.template-card[data-template="coder"]').click();
  await page.waitForTimeout(300);
  await shot(page, 'p5-03b-template-prefill.png');
  await page.locator('#bot-create-modal [data-close="bot-create-modal"]').first().click();
  await page.waitForTimeout(300);

  // 05 model picker grouped + search
  await page.click('#model-trigger');
  await page.waitForTimeout(400);
  await shot(page, 'p5-05-model-panel.png');
  await page.fill('#model-search', 'mini');
  await page.waitForTimeout(300);
  await shot(page, 'p5-05b-model-search.png');
  await page.fill('#model-search', '');
  await page.keyboard.press('Escape');

  // effort dropdown
  await page.click('#effort-trigger');
  await page.waitForTimeout(300);
  await shot(page, 'p5-08-effort.png');
  await page.keyboard.press('Escape');

  // 06 model manager
  await page.click('#open-settings');
  await page.waitForTimeout(700);
  await shot(page, 'p5-06-model-manager.png');

  // 07 add provider modal
  await page.click('#provider-add');
  await page.waitForTimeout(400);
  await page.fill('#provider-form input[name="name"]', '本地模型');
  await page.fill('#provider-form input[name="base_url"]', 'http://10.18.15.157:19190');
  await page.fill('#provider-form input[name="api_key"]', 'sk-demo-0000');
  await page.fill('#provider-form textarea[name="models"]', 'qwen2.5-32b\nqwen2.5-7b');
  await page.locator('#provider-type .cs-trigger').click();
  await page.waitForTimeout(250);
  await shot(page, 'p5-07-add-provider.png');
  await page.keyboard.press('Escape');
  await page.locator('#provider-modal [data-close="provider-modal"]').first().click();
  await page.locator('#models-modal [data-close="models-modal"]').click();
  await page.waitForTimeout(300);

  // normal chat with code block + tools (P4 baseline still intact)
  await openConv(page, demo.code);
  await shot(page, 'p5-09-chat-code.png');
  await openConv(page, demo.tool);
  const tool = page.locator('.tool').first();
  if (await tool.count()) { await tool.locator('summary').click(); await page.waitForTimeout(300); }
  await shot(page, 'p5-10-tool-expanded.png');

  // 04 running state: start a slow reply and capture while running
  await page.click('#new-chat');
  await page.waitForTimeout(500);
  await page.fill('#input', '慢速回复，顺便写一段 Python 代码示例');
  await page.click('#send-btn');
  await page.waitForTimeout(2600);
  await shot(page, 'p5-04-running.png');
  await page.click('#run-stop');
  await page.waitForTimeout(2500);

  // context usage bar with content
  await openConv(page, demo.code);
  await page.locator('#ctxbar').screenshot({ path: path.join(OUT, 'p5-11-context-usage.png') });
  console.log('shot p5-11-context-usage.png');

  // mobile
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  const mp = await mobile.newPage();
  await login(mp);
  await openConv(mp, demo.code);
  await shot(mp, 'p5-12-mobile-chat.png');
  await mp.click('#menu-btn');
  await mp.waitForTimeout(500);
  await shot(mp, 'p5-13-mobile-history.png');

  console.log('ERRORS', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });