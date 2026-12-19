import {mkdir,open,readFile,readdir,unlink,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';

const [rootArg,slug,name,publicUrl,botUsername,ownerIds,portText]=process.argv.slice(2);
const port=Number(portText), token=process.env.ASSOCIATION_BOT_TOKEN;
if(!rootArg||!slug||!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)||!name||name.length>100||
  !/^[A-Za-z0-9_]{5,32}$/.test(botUsername||'')||!/^\d+(,\d+)*$/.test(ownerIds||'')||
  !Number.isInteger(port)||port<1024||port>65535||!/^\d+:[A-Za-z0-9_-]+$/.test(token||''))
  throw Error('Usage: ASSOCIATION_BOT_TOKEN=... node scripts/provision-association.js <registry-directory> <slug> <name> <https-url> <bot-username> <owner-ids> <port>');
const url=new URL(publicUrl);
if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Provide a plain HTTPS origin.');
const root=resolve(rootArg),target=join(root,slug);
const env={
  ASSOCIATION_NAME:name,PUBLIC_EVENT_ORGANIZER:name,PUBLIC_EVENT_BOT_USERNAME:botUsername,
  ASSOCIATION_SUPPORT_CONTACT:process.env.ASSOCIATION_SUPPORT_CONTACT||'',
  BOT_TOKEN:token,OWNER_IDS:ownerIds,PUBLIC_URL:url.origin,WEBHOOK_SECRET:randomBytes(32).toString('hex'),
  HOST:'127.0.0.1',PORT:String(port),DB_PATH:join(target,'data','society.sqlite'),
  VERIFICATION_CHAT:process.env.ASSOCIATION_VERIFICATION_CHAT||'',FINANCE_ENABLED:'1',
};
for(const value of Object.values(env))if(/[\r\n"]/.test(value))throw Error('Configuration contains an unsupported line break or quote.');
await mkdir(root,{recursive:true});
const lockPath=join(root,'.provision.lock'),lock=await open(lockPath,'wx');
try{
  for(const entry of await readdir(root,{withFileTypes:true})){
    if(!entry.isDirectory())continue;
    let item;
    try{item=JSON.parse(await readFile(join(root,entry.name,'instance.json'),'utf8'));}
    catch(error){if(error.code==='ENOENT')continue;throw error;}
    if(item.public_url===url.origin||item.port===port||item.bot_username.toLowerCase()===botUsername.toLowerCase())throw Error('Domain, port or bot already assigned.');
  }
  await mkdir(target);
  await mkdir(join(target,'data'));
  await writeFile(join(target,'.env'),Object.entries(env).map(([key,value])=>key+'="'+value+'"').join('\n')+'\n',{mode:0o600,flag:'wx'});
  const instance={slug,name,public_url:url.origin,bot_username:botUsername,port,db_path:env.DB_PATH};
  await writeFile(join(target,'instance.json'),JSON.stringify(instance,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({created:true,config:join(target,'.env')}));
}finally{await lock.close();await unlink(lockPath);}
