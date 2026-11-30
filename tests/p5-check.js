const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  await p.goto('http://10.18.15.157:19180');
  await p.fill('#login-form input[name="password"]', process.env.CC_PASS);
  await p.click('#login-form button[type="submit"]');
  await p.waitForSelector('#app:not(.hidden)');
  await p.click('#model-trigger'); await p.waitForTimeout(300);
  console.log(await p.evaluate(() => {
    const o = document.querySelector('.model-option.selected');
    const c = o && o.querySelector('.cs-check');
    const r = c && getComputedStyle(c);
    const box = c && c.getBoundingClientRect();
    return JSON.stringify({ selected: !!o, text: o && o.textContent.trim(), opacity: r && r.opacity, color: r && r.color, box: box && {x:box.x,y:box.y,w:box.width,h:box.height}, display: r && r.display });
  }));
  await b.close();
})();