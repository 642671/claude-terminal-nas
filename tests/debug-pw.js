const { chromium } = require('playwright');
(async()=>{
 const b=await chromium.launch({channel:'msedge',headless:true});
 const c=await b.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
 const p=await c.newPage();
 p.on('pageerror',e=>console.log('PAGEERROR',e.message));
 p.on('requestfailed',r=>console.log('REQFAIL',r.url(),r.failure()?.errorText));
 p.on('response',r=>{if(r.url().includes('/api/'))console.log('API',r.status(),r.url())});
 await p.goto('http://10.18.15.157:19180',{waitUntil:'networkidle'});
 await p.waitForTimeout(3000);
 console.log('boot text',await p.locator('#boot').innerText().catch(()=>''));
 console.log('body', (await p.locator('body').innerText()).slice(0,300));
 await p.screenshot({path:'.shots/p4/debug2.png'});
 await b.close();
})().catch(e=>{console.error('FATAL',e);process.exit(1)});