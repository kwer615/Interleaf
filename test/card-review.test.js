import test from 'node:test';
import assert from 'node:assert/strict';
import {channelFrame,channelResult} from '../lib/kcat.js';
import {readTurn} from '../lib/turn-recall.js';

const review={candidates:[{id:'example#1',text:'维修完成后清点工具。'}],last:'桌上还剩把扳手。'};
const cardMatches=[{id:'example#1',kind:'ongoing',source:'last',quote:'桌上还剩把扳手'}];
test('角色卡可随首次召回核对上下文；普通卡协议保持不变',()=>{
    for(const mode of ['json','required','auto']){
        const plain=channelFrame('recall',mode,'输入', {query:'好',directory:[]});
        assert.ok(!JSON.stringify(plain).includes('cardMatches'));
        const frame=channelFrame('recall',mode,'输入',{query:'好',directory:[],cardReview:review});
        assert.ok(JSON.stringify(frame).includes('cardMatches'));
        const json=JSON.stringify({picks:[],cardMatches});
        const msg=mode==='json'?{content:json}:{tool_calls:[{function:{name:'kmiao_reply',arguments:JSON.stringify({game_content:json})}}]};
        assert.deepEqual(channelResult('recall',mode,msg).cardMatches,cardMatches);
    }
});
test('普通目录为空时卡片也能复用本轮召回，不为无任务的卡另发请求',async()=>{
    const requests=[];
    const run=review=>readTurn({data:{active:[],events:[],state:[]},chat:[],query:'继续',world:[],visible:[],recent:[],last:'',
        player:'我',budget:4000,history:[],timeline:{route:{nodes:[],nearest:[]},world:[],preview:{},original:[],covered:new Set(),
            topic:'',arriving:[],subject:'',query:'继续',recent:'',calendarStage:''},
        archive:{sync(){return false;},reader(){return {};}},
        check(){},makeStatus(){return '';},find:async()=>({selected:[]}),
        task:async(_,data)=>{requests.push(data);return {picks:[],cardMatches};},review});
    await run();
    assert.equal(requests.length,0);
    const result=await run(review);
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].cardReview,review);
    assert.deepEqual(result.cardMatches,cardMatches);
});
