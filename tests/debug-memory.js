'use strict';
const BASE='http://10.18.15.157:19180';let cookie='';
async function req(p,o={}){const h={...(o.body?{'content-type':'application/json'}:{})};if(cookie)h.cookie=cookie;const r=await fetch(BASE+p,{...o,headers:h});const t=r.headers.get('content-type')||'';const d=t.includes('json')?await r.json():await r.text();if(!r.ok)throw new Error(p+' '+r.status+' '+JSON.stringify(d));return d;}
async function chat(id,message){const r=await fetch(BASE+'/api/chat',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({conversation_id:id,message})});if(!r.ok)throw new Error(await r.text());const text=await r.text();const ev=text.split('\n').filter(Boolean).map(JSON.parse);return ev.find(e=>e.t==='saved')?.message;}
(async()=>{
 const r=await fetch(BASE+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:process.env.CC_PASS})});cookie=(r.headers.getSetCookie()||[]).map(x=>x.split(';')[0]).join('; ');
 const tag=Date.now().toString(36).slice(-4);
 const ws=(await req('/api/workspaces',{method:'POST',body:JSON.stringify({name:'记忆调试-'+tag})})).workspace;
 const bot=(await req('/api/bots',{method:'POST',body:JSON.stringify({name:'记忆助手-'+tag,default_workspace_id:ws.id,'agents.md':'AGENTS-MARKER','memory.md':'初始'})})).bot;
 const conv=await req('/api/conversations',{method:'POST',body:JSON.stringify({workspace_id:ws.id,bot_id:bot.id})});
 console.log('turn1', (await chat(conv.id,'第一轮')).content.slice(0,60));
 console.log('turn2', (await chat(conv.id,'记住：蓝色')).content.slice(0,80));
 console.log('memory', (await req('/api/bots/'+bot.id+'/files')).files['MEMORY.md']);
 console.log('turn3', (await chat(conv.id,'记忆里有什么')).content.slice(0,120));
 await req('/api/conversations/'+conv.id,{method:'DELETE'});await req('/api/bots/'+bot.id,{method:'DELETE'});await req('/api/workspaces/'+ws.id,{method:'DELETE'});
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});