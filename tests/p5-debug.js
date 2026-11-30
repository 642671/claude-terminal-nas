const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('pageerror', (e) => logs.push('pageerror ' + e.message + '\n' + e.stack));
  page.on('console', (m) => logs.push(m.type() + ' ' + m.text()));
  page.on('response', (r) => { if (r.status() >= 400) logs.push('HTTP ' + r.status() + ' ' + r.url()); });
  await page.goto('http://10.18.15.157:19180', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  console.log('phases', await page.evaluate(() => ['boot','setup','login','app'].map(id => id + ':' + !document.getElementById(id).classList.contains('hidden')).join(' ')));
  console.log('boottext', await page.locator('#boot').textContent().catch(()=>''));
  console.log('LOGS', logs.join('\n'));
  await page.screenshot({ path: path.resolve('.shots','p5-debug.png') });
  await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});