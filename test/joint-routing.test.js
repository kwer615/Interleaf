import test from 'node:test';
import assert from 'node:assert/strict';
import { assignmentsHtml } from '../lib/model-settings.js';
import { migrateLegacyProfiles, removeScheme, resolveRoleConfig } from '../lib/schemes.js';
import { jointMode, includesWorld, writerRoles, roleFor, selectMode } from '../lib/writing-mode.js';
import { writeReceipt } from '../lib/receipt.js';

const testScheme={id:'one',name:'静海',model:'demo',url:'https://mock.invalid/v1'};
test('新用户只分配召回和联合整理，向量与重排独立',()=>{
 const cfg={schemes:[testScheme]};
 migrateLegacyProfiles(cfg);
 assert.ok(jointMode(cfg));
 assert.ok(includesWorld(cfg));
 assert.deepEqual(writerRoles(cfg),['joint']);
 const page=assignmentsHtml(cfg);
 assert.match(page,/data-writing-mode/);
 assert.match(page,/data-joint-world/);
 assert.deepEqual([...page.matchAll(/data-assign="(\w+)"/g)].map(x=>x[1]),['recall','joint','vector','rerank']);
 cfg.assignments.joint='one';
 assert.equal(resolveRoleConfig(cfg,{},'joint').model,'demo');
 assert.equal(roleFor(cfg,'modules'),'joint');
 assert.equal(roleFor(cfg,'author'),'joint');
 cfg.jointWorld=false;
 assert.equal(includesWorld(cfg),false);
 removeScheme(cfg,'one');
 assert.equal(cfg.assignments.joint,'');
});
test('原分配不偷偷改站或开启已停用的世界演化，来回切换各自保留',()=>{
 const cfg={schemes:[testScheme],assignments:{recall:'one',memory:'one',delta:'elsewhere',world:''}};
 migrateLegacyProfiles(cfg);
 assert.equal(jointMode(cfg),false);
 assert.equal(roleFor(cfg,'modules'),'delta');
 selectMode(cfg,'joint');
 assert.ok(jointMode(cfg));
 assert.equal(cfg.assignments.joint,'');
 assert.equal(includesWorld(cfg),false);
 cfg.assignments.joint='one';
 selectMode(cfg,'split');
 assert.deepEqual(writerRoles(cfg),['memory','delta']);
 assert.equal(cfg.assignments.delta,'elsewhere');
 assert.equal(cfg.assignments.memory,'one');
 assert.equal(cfg.assignments.world,'');
 assert.equal(cfg.assignments.joint,'one');
 selectMode(cfg,'joint');
 assert.equal(cfg.assignments.joint,'one');
});
test('联合写入断线后按两项核对，只有一项匹配不能报成功',async()=>{
 const packet={scope:'x',id:'r',version:1,memory:{events:[]},delta:{changes:[{field:'位置',value:'远处'}]}};
 const retry=(delta)=>writeReceipt(async type=>{
   if(type==='write')throw new TypeError('lost');
   return [{...packet,version:2,delta}];
 },packet,()=>{},()=>{},()=>{});
 await assert.rejects(retry(undefined),/变化/);
 await assert.rejects(retry({changes:[]}),/变化/);
 assert.equal((await retry(packet.delta)).version,2);
});
