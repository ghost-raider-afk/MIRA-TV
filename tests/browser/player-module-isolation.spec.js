import { test, expect } from '@playwright/test';
import fs from 'node:fs';

test.use({serviceWorkers:'block'});
const appVersion = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url),'utf8')).version;

test('LKG and resource manifest promote together; aborted commit preserves both generations',async ({page}) => {
  await page.goto('/signin');
  const result = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    const record = (revision) => ({revision, context:{revision}});
    const manifest = (revision) => ({revision, assets:[]});
    await store.commitPlayerSnapshot(record('a'),manifest('a'));
    await store.stageAssetManifest(manifest('b'));
    await store.commitPlayerSnapshot(record('b'),manifest('b'));
    const before = await store.loadPlayerRecoverySnapshot();

    // Inject an error after scene promotion is queued but before its matching
    // asset manifest write. IndexedDB must roll back the entire transaction.
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value,...args) {
      if (value?.key === 'asset-manifest-active' && value?.value?.revision === 'c') {
        throw new DOMException('simulated manifest write failure','QuotaExceededError');
      }
      return original.call(this,value,...args);
    };
    let failed = false;
    try {
      await store.commitPlayerSnapshot(record('c'),manifest('c'));
    } catch { failed = true; }
    finally { IDBObjectStore.prototype.put = original; }

    const after = await store.loadPlayerRecoverySnapshot();
    return {before,after,failed};
  });
  expect(result.failed).toBe(true);
  expect(result.before.current.revision).toBe('b');
  expect(result.before.previous.revision).toBe('a');
  expect(result.before.manifests.active.revision).toBe('b');
  expect(result.before.manifests.previous.revision).toBe('a');
  expect(result.after).toEqual(result.before);
});

test('concurrent log writes remain within configured bounds and preserve warnings',async ({page}) => {
  await page.goto('/signin');
  const logs = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    const limits = {maxEntries:4,maxBytes:100000};
    await Promise.all(Array.from({length:16},(_,i) => store.appendPlayerLog({
      boot_id:'test',seq:i+1,level:i===0?'warn':'info',type:'test.event',data:{}
    },limits)));
    return store.pendingPlayerLogs(100);
  });
  expect(logs).toHaveLength(4);
  expect(logs.some((event) => event.level==='warn')).toBe(true);
});

test('timed-out log response keeps durable events and allows subsequent delivery', async ({page}) => {
  await page.goto('/signin');
  const result = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    const {createPlayerTelemetry} = await import('/js/player/player-telemetry.js');
    await store.appendPlayerLog({boot_id:'test',seq:1,level:'warn',type:'test.event',data:{}},
      {maxEntries:100,maxBytes:100000});
    const runtime={logBatchSize:100,logMaxEntries:100,logMaxBytes:100000};
    const telemetry = createPlayerTelemetry({getRevision:()=>'a',getRuntime:()=>runtime});
    let attempts=0;
    const nativeFetch = window.fetch;
    window.fetch = async (input, options) => {
      if (input !== '/api/device/player-logs') return nativeFetch(input,options);
      attempts++;
      if (attempts===1) return {status:200,ok:true,json:()=>new Promise(()=>{})};
      return {status:200,ok:true,json:async()=>({accepted_through:1})};
    };
    try {
      await telemetry.flushLogs();
      const retained = (await store.pendingPlayerLogs(100)).length;
      await telemetry.flushLogs();
      return {attempts,retained,remaining:(await store.pendingPlayerLogs(100)).length};
    } finally {window.fetch = nativeFetch;telemetry.stop();}
  });
  expect(result).toEqual({attempts:2,retained:1,remaining:0});
});

test('a permanently stalled IndexedDB open cannot prevent authorized Player displaying its online scene',async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(indexedDB,'open',{configurable:true,value:()=>({})});
    window.__miraTransportAttempts=0;
    class FakeWebSocket extends EventTarget {
      static OPEN=1;
      constructor(){
        super();this.readyState=0;window.__miraTransportAttempts++;
        setTimeout(()=>{if(this.readyState===0){this.readyState=1;this.dispatchEvent(new Event('open'));}},10);
      }
      send(){}
      close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
    }
    Object.defineProperty(window,'WebSocket',{configurable:true,value:FakeWebSocket});
  });
  const context = {
    schema_version:7,revision:'online-stalled-store',hashes:{},
    screen:{id:17,name:'ТВ 17',resolution:'1920x1080',location_id:3},
    draft:{rows:[],settings:{background_color:'#123456'},revision:1},
    products:[],packaging:[],scene:{version:1,elements:[]},
    content_manifest:{version:1,revision:'online-stalled-store',assets:[]},
    app_version:appVersion,fallback_poll_interval_ms:60_000
  };
  await page.route('**/api/device/session',route=>route.fulfill({
    status:200,contentType:'application/json',body:JSON.stringify({device_key:'mira-device-key-stalled-storage',screen_id:17})
  }));
  await page.route('**/api/device/player-delta',route=>route.fulfill({
    status:200,contentType:'application/json',body:JSON.stringify({full_snapshot_required:true,context})
  }));
  await page.route('**/api/device/player-logs',route=>route.fulfill({
    status:202,contentType:'application/json',body:JSON.stringify({accepted_through:100000})
  }));
  await page.goto('/player');
  await expect.poll(()=>page.evaluate(()=>window.__miraTransportAttempts),{timeout:10000}).toBeGreaterThanOrEqual(1);
  await expect(page.locator('[data-tv-player]')).not.toHaveClass(/is-hidden/,{timeout:10000});
  await expect(page.locator('[data-player-stage]')).toHaveCSS('background-color','rgb(18, 52, 86)');
});


test('durable storage recovery retries the same scene on unchanged delta without a second render',async ({page}) => {
  await page.goto('/signin');
  const context = {
    schema_version:7,revision:'persist-retry',hashes:{},
    screen:{id:17,name:'TV',resolution:'1920x1080'},
    draft:{rows:[],settings:{}},products:[],packaging:[],
    scene:{version:1,elements:[]},
    content_manifest:{version:1,revision:'persist-retry',assets:[]}
  };
  let requests=0;
  await page.route('**/api/device/player-delta',route=>route.fulfill({
    status:200,contentType:'application/json',
    body:JSON.stringify(++requests===1?{full_snapshot_required:true,context}:
      {schema_version:7,revision:'persist-retry',hashes:{},changed:{},unchanged:true})
  }));
  await page.route('**/api/device/player-logs',route=>route.fulfill({
    status:202,contentType:'application/json',body:JSON.stringify({accepted_through:100000})
  }));
  const outcome = await page.evaluate(async () => {
    const {createPlayerStateSync}=await import('/js/player/player-state-sync.js');
    const store=await import('/js/player/player-store.js');
    let renders=0;
    const sync=createPlayerStateSync({applyContext:async()=>{renders++;}});
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,...args) {
      if(value?.key==='asset-manifest-active') throw new DOMException('storage full','QuotaExceededError');
      return original.call(this,value,...args);
    };
    let first;
    try{first=await sync.syncNow('boot');}
    finally{IDBObjectStore.prototype.put=original;}
    const before=await store.loadLastKnownGood();
    const second=await sync.syncNow('fallback');
    const after=await store.loadPlayerRecoverySnapshot();
    sync.stop();
    return {firstOk:first.ok,secondOk:second.ok,renders,before:before?.revision||null,
      revision:after.current?.revision,manifest:after.manifests.active?.revision};
  });
  expect(outcome).toEqual({firstOk:true,secondOk:true,renders:1,before:null,
    revision:'persist-retry',manifest:'persist-retry'});
});
