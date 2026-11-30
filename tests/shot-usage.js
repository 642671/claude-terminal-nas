'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
const demo = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '.shots', 'demo.json'), 'utf8'));
const OUT = path.resolve(__dirname, '..', '.shots', 'p4');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  if (await page.locator('#login').isVisible().catch(() => false)) {
    await page.fill('#login-form input[name="password"]', PASS);
    await page.click('#login-form button[type="submit"]');
    await page.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
  }
  await page.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
  const item = page.locator(`.conv-item[data-id="${demo.code}"]`);
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, 'p4-07-context-usage.png') });
  console.log('shot p4-07-context-usage.png');
  await browser.close();
})().catch((error) => { console.error('FATAL', error); process.exit(2); });
