import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseEnv} from 'node:util';

test('association provisioning separates secrets and database paths and prevents collisions',t=>{
  const root=mkdtempSync(join(tmpdir(),'robotics-society-registry-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../scripts/provision-association.js',import.meta.url));
  const create=(slug,host,bot,port)=>spawnSync(process.execPath,[script,root,slug,'Association '+slug,host,bot,'99',String(port)],{encoding:'utf8',env:{...process.env,ASSOCIATION_BOT_TOKEN:'123456789:fixtureABC'}});
  assert.equal(create('first','https://first.example.test','FirstBot',18787).status,0);
  assert.equal(create('second','https://second.example.test','SecondBot',18788).status,0);
  const first=parseEnv(readFileSync(join(root,'first','.env'),'utf8')),second=parseEnv(readFileSync(join(root,'second','.env'),'utf8'));
  assert.notEqual(first.WEBHOOK_SECRET,second.WEBHOOK_SECRET);
  assert.notEqual(first.DB_PATH,second.DB_PATH);
  assert.equal(first.PUBLIC_EVENT_BOT_USERNAME,'FirstBot');
  assert.ok(!readFileSync(join(root,'first','instance.json'),'utf8').includes(first.BOT_TOKEN));
  assert.notEqual(create('third','https://first.example.test','ThirdBot',18789).status,0);
  assert.notEqual(create('third','https://third.example.test','ThirdBot',18787).status,0);
  assert.notEqual(create('third','https://third.example.test','FirstBot',18789).status,0);
});
