import test from 'node:test';
import assert from 'node:assert/strict';
import * as view from '../lib/sections.js';

const row=(floor,journal)=>({floor,id:'r'+floor,memory:{events:[],journal},delta:{changes:[]}});
test('待确认只显示本分支仍未解决的疑问，可搜索，不显示为已发生',()=>{
    const a=row(2,{notes:[{text:'谁寄的<来信>？'},{text:'旗子是哪种颜色？'}]});
    const b=row(4,{notes:[{id:'Q2-1'}]});
    const result=view.pendingView([a,b],'');
    assert.match(result,/待确认.*1/u);
    assert.match(result,/谁寄的&lt;来信&gt;/u);
    assert.doesNotMatch(result,/旗子|<来信>|Q2-/u);
    assert.equal(view.pendingView([a,b],'蓝色'),'');
    assert.match(view.pendingView([a],'颜色'),/旗子/);
});
test('本楼只提示需要核对的记录，保留原句，模型文本不会被当作网页指令',()=>{
    const a=row(2,{raw:['+ 这行不用重复写','> <script>alert(1)</script>'],missing:['world'],unresolved:[2],invalid:['itemNotes']});
    const result=view.branchPage([a],new Set(['r2']),'当前路径',true,10);
    assert.match(result,/世界动向/);
    assert.match(result,/物品说明/);
    assert.match(result,/&lt;script&gt;/);
    assert.doesNotMatch(result,/<script>|这行不用重复写/);
    assert.match(view.branchPage([a],new Set(['r2']),'待补齐',true,10),/世界动向/);
});
test('补齐入口与异常日志区分联合整理和选取资料',async()=>{
    const {logText}=await import('../lib/run-log.js');
    const r=row(8,{missing:['world']});
    const page=view.branchPage([r],new Set(['r8']),'待补齐',true,10);
    assert.match(page,/data-act="fill8"/);
    const text=logText([{time:Date.now(),role:'joint',kind:'partial',count:0}]);
    assert.doesNotMatch(text,/返回选择/);
    assert.match(text,/部分完成/);
});

