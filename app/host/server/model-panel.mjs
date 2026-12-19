import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
export function policy({context,output,percent,auto,servers,level,format}) {
 const int=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
 if(!int(context,2048,10000000)||!int(output,1,context-1)||!int(percent,1,95)||typeof auto!=='boolean'||!['','Off','Low','Medium','High','Max'].includes(level)||!['auto','default','responses','effort','deepseek','strata','openrouter'].includes(format)||!servers||typeof servers!=='object'||Array.isArray(servers)||Object.entries(servers).some(([k,v])=>!/^[-\w.]{1,128}$/.test(k)||!['on','off','ask','auto'].includes(v))) throw Error('Проверьте окно, лимит ответа, долю и режимы.');
 return {context,output,percent,auto,servers,level,format};
}
export const size=x=>Math.ceil((JSON.stringify(x)||'').length/3.5);
export function project(tools,p,text,window){
 const tags=new Set(String(text).split(/\s+/));let used=0;const groups=new Map();
 const keep=new Set();for(const t of tools){const k=/^mcp__(.+?)__/.exec(t.name)?.[1];const mode=k&&Object.hasOwn(p.servers,k)?p.servers[k]:'auto';
 if(k&&(mode==='off'||(mode==='ask'&&!tags.has('@'+k))))continue;
 if(!k||!p.auto||mode!=='auto'||tags.has('@'+k)){keep.add(t);used+=size(t);continue}
 if(!groups.has(k))groups.set(k,[]);groups.get(k).push(t)}
 for(const group of [...groups.values()].sort((a,b)=>size(a)-size(b))){const cost=size(group);if(used+cost<=window*p.percent/100){used+=cost;group.forEach(t=>keep.add(t))}}
 return tools.filter(t=>keep.has(t));
}
export function panelStore(dir){
 const path=join(dir,'model-panel-v1.json');const key=(c,m)=>createHash('sha256').update(JSON.stringify([c.id,c.baseUrl,c.protocol,m.id])).digest('hex');
 let state=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{};
 const defaults=(c,m)=>{const sale=c.protocol==='openai-responses'&&/^https:\/\/codex\.sale\/v1\/?$/i.test(c.baseUrl);const context=m.contextMax||128000;return {context,output:Math.min(context-1,m.maxOutput||32768),level:sale&&m.id==='gpt-6.3-astra'?'Medium':'',format:'auto',auto:sale,percent:50,servers:{}}};
 function model(c,m){const id=key(c,m),custom=state[id],p=custom||defaults(c,m);if(!custom&&!p.auto)return m;
 return {...m,...(custom?{contextMax:p.context,maxOutput:p.output}:{}),panel:p,panelStats:join(dir,'model-use-'+id+'.json')};}
 function list(conns,names){return conns.flatMap(c=>c.models.map(m=>{const id=key(c,m),stats=join(dir,'model-use-'+id+'.json');let usage=null;try{const a=JSON.parse(readFileSync(stats,'utf8'));usage=Object.fromEntries(['system','history','tools','count','at'].map(k=>[k,Number(a[k])||0]))}catch{}return {connectionId:c.id,modelId:m.id,name:c.name,protocol:c.protocol,settings:state[id]||defaults(c,m),custom:!!state[id],names,usage,revision:JSON.stringify(state[id]||null)}}))}
 function save(c,m,b){const id=key(c,m);if(b.revision!==JSON.stringify(state[id]||null))throw Error('Настройки изменились. Откройте панель заново.');const next={...state};if(b.action==='reset')delete next[id];else{const p=policy(b.settings);if(!['auto','default',...({'openai-responses':['responses'],'openai-chat':['strata','deepseek','effort','openrouter']}[c.protocol]||[])].includes(p.format))throw Error('Несовместимый формат');next[id]=p}
 const tmp=path+'.'+randomUUID();writeFileSync(tmp,JSON.stringify(next,null,2),{mode:0o600});renameSync(tmp,path);state=next;}
 return {model,list,save};
}
