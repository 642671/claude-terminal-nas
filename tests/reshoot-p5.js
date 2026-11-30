'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
const demo = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '.shots', 'demo.json'), 'utf8'));
const OUT = path.resolve(__dirname, '..', '.shots', 'p5');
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
  await page.waitForTimeout(900);
}
async function shot(page, name, opts = {}) { await page.screenshot({ path: path.join(OUT, name), ...opts }); console.log('shot', name); }
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  const page = await context.newPage();
  await login(page);

  // archive (sidebar only, scrolled to bottom)
  await page.locator('.side-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(400);
  await page.locator('.sidebar').screenshot({ path: path.join(OUT, 'p5-02-archive.png') });
  console.log('shot p5-02-archive.png');
  await page.locator('.side-scroll').evaluate((el) => { el.scrollTop = 0; });

  // bot templates with new blue default
  await page.click('#new-bot'); await page.waitForTimeout(400);
  await shot(page, 'p5-03-bot-templates.png');
  await page.locator('.template-card[data-template="coder"]').click(); await page.waitForTimeout(250);
  await shot(page, 'p5-03b-template-prefill.png');
  await page.locator('#bot-create-modal [data-close="bot-create-modal"]').first().click();
  await page.waitForTimeout(300);

  // add provider without open dropdown
  await page.click('#open-settings'); await page.waitForTimeout(600);
  await page.click('#provider-add'); await page.waitForTimeout(300);
  await page.fill('#provider-form input[name="name"]', '本地模型');
  await page.fill('#provider-form input[name="base_url"]', 'http://10.18.15.157:19190');
  await page.fill('#provider-form input[name="api_key"]', 'sk-demo-0000');
  await page.fill('#provider-form textarea[name="models"]', 'qwen2.5-32b\nqwen2.5-7b');
  await page.waitForTimeout(200);
  await shot(page, 'p5-07-add-provider.png');
  await page.locator('#provider-modal [data-close="provider-modal"]').first().click();
  await page.locator('#models-modal [data-close="models-modal"]').click();
  await page.waitForTimeout(300);

  // running, sidebar scrolled to top
  await page.click('#new-chat'); await page.waitForTimeout(500);
  await page.fill('#input', '慢速回复，顺便写一段 Python 代码示例');
  await page.click('#send-btn');
  await page.waitForTimeout(2500);
  await page.locator('.side-scroll').evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(600);
  await shot(page, 'p5-04-running.png');
  await page.click('#run-stop');
  await page.waitForTimeout(2500);

  // mobile
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  const mp = await mobile.newPage();
  await login(mp);
  await mp.click('#menu-btn');
  await mp.waitForTimeout(400);
  const item = mp.locator(`#conv-list .conv-item[data-id="${demo.code}"]`);
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await mp.waitForTimeout(900);
  await shot(mp, 'p5-12-mobile-chat.png');
  await mp.click('#menu-btn');
  await mp.waitForTimeout(500);
  await shot(mp, 'p5-13-mobile-history.png');
  await browser.close();
  console.log('done');
})().catch((e) => { console.error('FATAL', e); process.exit(2); });