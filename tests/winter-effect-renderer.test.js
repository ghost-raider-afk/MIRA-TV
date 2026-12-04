import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { winterDecorPlan } from '../src/web/admin-ui/public/js/player/winter-effect-renderer.js';
const viewport={width:1920,height:1080};
const column={left:92,tableWidth:1240};
const layout={frame:{y:200,height:600},columns:[column],horizontal:column,vertical:{scale:1,boxes:Array.from({length:100},(_,i)=>({height:5,bottom:205+i*5}))}};
test('winter geometry follows canonical table and is bounded, independent of row count',()=>{
  const plan=winterDecorPlan({winter_effect:'snowbanks-and-snow'},viewport,layout,null);
  assert.equal(plan.flakes,18);
  assert.ok(plan.textures.some(t=>t[0]==='snow1'&&t[1]===88&&t[2]<200));
  assert.ok(plan.textures.length<=8+9+32*3);
  assert.deepEqual(plan,winterDecorPlan({winter_effect:'snowbanks-and-snow'},viewport,layout,null));
});
test('winter intensities independently remove textures and bound flakes',()=>{
  const plan=winterDecorPlan({winter_effect:'snowbanks-and-snow',winter_snow_percent:50,winter_frost_percent:0},viewport,layout,null);
  assert.equal(plan.flakes,9);
  assert.ok(plan.textures.every(t=>t[0].startsWith('snow')));
  const frost=winterDecorPlan({winter_effect:'snowbanks-and-snow',winter_snow_percent:0},viewport,layout,null);
  assert.equal(frost.flakes,0);
  assert.ok(frost.textures.every(t=>t[0].startsWith('frost')));
  assert.equal(winterDecorPlan({winter_effect:'off'},viewport,layout,null),null);
  assert.equal(winterDecorPlan({winter_effect:'snowbanks',winter_snow_percent:0,winter_frost_percent:0},viewport,layout,null),null);
});
test('snow PNG and frost WebP assets are in the offline Player shell',async()=>{
  const root=new URL('../src/web/admin-ui/public/',import.meta.url);
  const worker=await readFile(new URL('player-sw.js',root),'utf8');
  for(const name of ['snow1','snow2','snow3','snow4','frost1','frost2']){
    const isSnow=name.startsWith('snow');
    const url='brand/winter/'+name+(isSnow?'.png':'.webp');
    const data=await readFile(new URL(url,root));
    if(isSnow) assert.deepEqual([...data.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    else assert.equal(data.toString('ascii',8,12),'WEBP');
    assert.ok(worker.includes('/'+url));
  }
});

test('scene without objects has snow only at the lower screen edge, never at arbitrary background positions',()=>{
  const plan=winterDecorPlan({winter_effect:'snowbanks'},viewport,null,null);
  const snow=plan.textures.filter(t=>t[0].startsWith('snow'));
  assert.equal(snow.length,3);
  assert.ok(snow.every(t=>t[2]+t[4]>=viewport.height && t[2]>=viewport.height-65));
});
