const { chromium } = require('playwright');
(async()=>{
const b=await chromium.launch({channel:'msedge',headless:true});
const p=await b.newPage({viewport:{width:1280,height:800}});
p.on('pageerror',e=>console.log('PAGEERR',e.message));
await p.goto('http://10.18.15.157:19180');
await p.fill('#login-form input[name="password"]',process.env.CC_PASS);
await p.click('#login-form button[type="submit"]');
await p.waitForSelector('#app:not(.hidden)');
await p.click('#new-chat'); await p.waitForTimeout(500);
await p.fill('#input','慢速回复测试');
await p.click('#send-btn');
for(let i=0;i<8;i++){await p.waitForTimeout(1000);console.log(i, await p.locator('#run-timer').textContent(), await p.locator('.conv-item.is-running [data-run-timer]').textContent().catch(()=>'-'));}
await b.close();
})().catch(e=>{console.error(e);process.exit(1)});