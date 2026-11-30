'use strict';
const BASE='http://10.18.15.157:19180';
let cookie='';
async function req(p,o={}){const h={...(o.body?{'content-type':'application/json'}:{})};if(cookie)h.cookie=cookie;const r=await fetch(BASE+p,{...o,headers:h});const t=r.headers.get('content-type')||'';const d=t.includes('json')?await r.json():await r.text();if(!r.ok)throw new Error(p+' '+r.status+' '+JSON.stringify(d));return d;}
async function chat(id,message){const r=await fetch(BASE+'/api/chat',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({conversation_id:id,message})});if(!r.ok)throw new Error(await r.text());const ev=r.text?null:null;const text=await r.text();return text.split('\n').filter(Boolean).map(JSON.parse);}
(async()=>{
 let r=await fetch(BASE+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:process.env.CC_PASS})});cookie=(r.headers.getSetCookie()||[]).map(x=>x.split(';')[0]).join('; ');
 const tag=Date.now().toString(36).slice(-4);
 const ws=(await req('/api/workspaces',{method:'POST',body:JSON.stringify({name:'调试-'+tag})})).workspace;
 const conv=await req('/api/conversations',{method:'POST',body:JSON.stringify({workspace_id:ws.id})});
 let events=await chat(conv.id,'普通消息一');
 console.log('plain reply', events.find(e=>e.t==='saved')?.message?.content?.slice(0,60));
 const bot=(await req('/api/bots',{method:'POST',body:JSON.stringify({name:'调试助手-'+tag,default_workspace_id:ws.id,'soul.md':'SOUL-MARKER','agents.md':'AGENTS-MARKER','memory.md':'MEM'})})).bot;
 console.log('bot files', (await req('/api/bots/'+bot.id+'/files')).files);
 const assigned=await req('/api/conversations/'+conv.id,{method:'PATCH',body:JSON.stringify({bot_id:bot.id})});
 console.log('assigned', assigned.bot_id, assigned.bot_name);
 events=await chat(conv.id,'现在我是谁');
 console.log('after assign reply', events.find(e=>e.t==='saved')?.message?.content?.slice(0,120));
 console.log('conv bot after', (await req('/api/conversations/'+conv.id+'/messages')).conversation.bot_id);
 await req('/api/conversations/'+conv.id,{method:'DELETE'});
 await req('/api/bots/'+bot.id,{method:'DELETE'});
 await req('/api/workspaces/'+ws.id,{method:'DELETE'});
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});