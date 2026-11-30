const { chromium } = require('playwright');
(async()=>{
const b=await chromium.launch({channel:'msedge',headless:true});
const p=await b.newPage({viewport:{width:1280,height:800}});
p.on('pageerror',e=>console.log('PAGEERR',e.message));
await p.goto('http://10.18.15.157:19180');
await p.fill('#login-form input[name="password"]',process.env.CC_PASS);
await p.click('#login-form button[type="submit"]');
await p.waitForSelector('#app:not(.hidden)');
await p.click('#new-chat'); await p.waitForTimeout(400);
await p.fill('#input','慢速回复测试');
await p.click('#send-btn');
for(let i=0;i<7;i++){await p.waitForTimeout(1000);const r=await p.evaluate(async()=>{const x=await (await fetch('/api/running')).json();return {data:x.data, now:new Date().toISOString()};});console.log(i, JSON.stringify(r), await p.locator('#run-timer').textContent());}
await b.close();
})().catch(e=>{console.error(e);process.exit(1)});