import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProductEngine,productQuery} from '../src/product-bot-engine.mjs';
import {snapshot,now} from './fixtures.mjs';
test('natural price questions keep product identity and grades',()=>{
 assert.equal(productQuery('丹东草莓成本价多钱，售价多钱'),'丹东草莓');
 assert.equal(productQuery('帮我查3a榴莲配店价和售价'),'3a榴莲');
 assert.equal(productQuery('维纳斯'),'维纳斯');
});
test('historical exact variety beats newer semantic neighbour; both prices stay visible',async()=>{
 const s=snapshot();s.startDate='2026-10-29';
 s.products.push({num:99,code:'X99',name:'丹东草莓（盒）',aliases:[],category:'草莓'});
 s.products.push({num:98,code:'X98',name:'红颜草莓',aliases:[],category:'草莓'});
 s.shipments.push({num:99,date:'2026-11-12'},{num:98,date:'2026-11-27'});
 s.prices.push({num:99,date:'2026-11-12',quantity:1,basicPrice:20,basicUnit:'盒',time:'2026-11-11 23:00:00',order:'S100'});
 s.retail.rows.push({num:99,code:'X99',unit:'盒',price:25});
 const bot=createProductEngine(s,()=>now,async()=>[{num:98,score:.99,embeddingScore:.9}]);
 const text=await bot.handle('丹东草莓成本价多钱，售价多钱','a');
 assert.match(text,/2026-11-12/);assert.match(text,/丹东草莓/);
 assert.match(text,/20.00元\/盒/);assert.match(text,/25.00元\/盒/);
 assert.doesNotMatch(text,/红颜草莓/);
 assert.match(await bot.handle('1','a'),/来源单号：S100/);
});
