'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = 'http://10.18.15.157:19180';
const PASS = process.env.CC_PASS || '';
const demo = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '.shots', 'demo.json'), 'utf8'));
const OUT = path.resolve(__dirname, '..', '.shots', 'p4');
fs.mkdirSync(OUT, { recursive: true });

async function loginPage(page) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  if (await page.locator('#login').isVisible().catch(() => false)) {
    await page.fill('#login-form input[name="password"]', PASS);
    await page.click('#login-form button[type="submit"]');
    await page.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
  }
  await page.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
  await page.waitForTimeout(300);
}

async function openConversation(page, id) {
  const item = page.locator(`.conv-item[data-id="${id}"]`);
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await page.waitForTimeout(900);
}

async function shot(page, name, opts = {}) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, ...opts });
  console.log('shot', name);
}

(async () => {
  const login = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  const cookie = (login.headers.getSetCookie() || []).map((v) => v.split(';')[0]).join('; ');
  const list = await (await fetch(BASE + '/api/conversations', { headers: { cookie } })).json();
  for (const conv of list.data.filter((item) => item.message_count === 0)) {
    await fetch(BASE + '/api/conversations/' + conv.id, { method: 'DELETE', headers: { cookie } });
  }

  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  const page = await context.newPage();
  await loginPage(page);

  await page.click('#new-chat');
  await page.waitForTimeout(500);
  await shot(page, 'p4-01-empty.png');

  await openConversation(page, demo.code);
  await shot(page, 'p4-02-chat-code.png');
  await shot(page, 'p4-07-context-usage.png');

  await openConversation(page, demo.tool);
  const tool = page.locator('.tool').first();
  if (await tool.count()) {
    await tool.locator('summary').click();
    await page.waitForTimeout(300);
  }
  await shot(page, 'p4-03-tool-expanded.png');

  await openConversation(page, demo.code);
  await page.locator('.sidebar').screenshot({ path: path.join(OUT, 'p4-04-history.png') });
  console.log('shot p4-04-history.png');

  await page.click('#model-trigger');
  await page.waitForTimeout(250);
  await shot(page, 'p4-05-model-menu.png');
  await page.keyboard.press('Escape');

  await page.click('#effort-trigger');
  await page.waitForTimeout(250);
  await shot(page, 'p4-06-effort-menu.png');
  await page.keyboard.press('Escape');

  await page.click('#new-workspace');
  await page.waitForTimeout(300);
  await shot(page, 'p4-10-workspace-modal.png');
  await page.locator('#workspace-modal [data-close="workspace-modal"]').first().click();

  await page.selectOption('#sort-select', 'group');
  await page.waitForTimeout(500);
  await shot(page, 'p4-11-group-list.png');
  await page.selectOption('#sort-select', 'recent');
  await page.waitForTimeout(300);

  await page.locator(`.bot-item[data-bot="${demo.bot}"]`).click();
  await page.waitForTimeout(700);
  await shot(page, 'p4-12-bot-chat.png');
  await page.locator('.bot-tabs button[data-bot-tab="files"]').click();
  await page.waitForTimeout(300);
  await shot(page, 'p4-13-bot-files.png');
  await page.locator('#bot-modal [data-close="bot-modal"]').click();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  const mp = await mobile.newPage();
  await loginPage(mp);
  await mp.click('#menu-btn');
  await mp.waitForTimeout(300);
  const mItem = mp.locator(`.conv-item[data-id="${demo.code}"]`);
  await mItem.scrollIntoViewIfNeeded();
  await mItem.click();
  await mp.waitForTimeout(900);
  await shot(mp, 'p4-08-mobile-chat.png');
  await mp.click('#menu-btn');
  await mp.waitForTimeout(300);
  await shot(mp, 'p4-09-mobile-history.png');

  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
