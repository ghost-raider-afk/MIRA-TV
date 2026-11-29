import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../src/web/admin-ui/public/player-sw.js', import.meta.url), 'utf8');
const shellVersion=Number(source.match(/^const SHELL_CACHE = 'mira-tv-player-shell-v(\d+)';$/m)?.[1]);
const shell=(version)=>'mira-tv-player-shell-v'+version;

function serviceWorkerHarness(cacheNames, overrides = {}) {
  const handlers = new Map();
  const navigated = [];
  const deleted = [];
  let claimed = 0;
  let updateChecks = 0;

  const context = {
    URL,
    AbortController,
    Request,
    Response,
    console,
    setTimeout,
    clearTimeout,
    fetch: async () => new Response('', { status: 200 }),
    caches: {
      async keys() { return [...cacheNames]; },
      async delete(name) { deleted.push(name); return true; },
      async open() {
        return {
          async addAll() {},
          async match() { return null; },
          async put() {},
          async keys() { return []; },
          async delete() { return false; }
        };
      }
    },
    self: {
      location: { origin: 'https://tv.example' },
      registration: {
        async update() { updateChecks += 1; }
      },
      skipWaiting() {},
      clients: {
        async claim() { claimed += 1; },
        async matchAll() {
          return [
            { url: 'https://tv.example/player', async navigate(url) { navigated.push(url); } },
            { url: 'https://tv.example/signin', async navigate(url) { navigated.push(url); } }
          ];
        }
      },
      addEventListener(type, handler) { handlers.set(type, handler); }
    }
  };

  Object.assign(context, overrides);
  vm.runInNewContext(source, context, { filename:'player-sw.js' });
  return { handlers, navigated, deleted, claimed:() => claimed, updateChecks:() => updateChecks };
}

async function activate(harness) {
  let work = null;
  harness.handlers.get('activate')({ waitUntil(promise) { work = promise; } });
  await work;
}

async function sendMessage(harness, type, data = {}) {
  let work = null;
  let reply = null;
  harness.handlers.get('message')({
    data:{ type, ...data },
    ports:[{ postMessage(value) { reply = value; } }],
    waitUntil(promise) { work = promise; }
  });
  if (work) await work;
  return reply;
}

test('upgraded Offline Player shell keeps active clients and the previous working shell', async () => {
  const harness = serviceWorkerHarness([
    shell(shellVersion-4),
    shell(shellVersion-3),
    shell(shellVersion-2),
    shell(shellVersion-1),
    shell(shellVersion),
    'mira-tv-player-data-v18'
  ]);
  await activate(harness);
  assert.equal(harness.claimed(), 1);
  assert.deepEqual(harness.navigated, []);
  assert.equal(harness.deleted.includes(shell(shellVersion)), false, 'active shell must survive activation');
  assert.equal(harness.deleted.includes(shell(shellVersion-1)), false, 'previous shell must survive activation');
  assert.equal(harness.deleted.includes(shell(shellVersion-2)), true, 'outdated previous shell is retired');
  assert.equal(harness.deleted.includes(shell(shellVersion-3)), true, 'older shell is retired');
  assert.equal(harness.deleted.includes(shell(shellVersion-4)), true, 'older shell is retired');
});

test('first Offline Player shell install does not reload the Player', async () => {
  const harness = serviceWorkerHarness([
    'mira-tv-player-data-v18'
  ]);
  await activate(harness);
  assert.equal(harness.claimed(), 1);
  assert.deepEqual(harness.navigated, []);
});

test('Local-first handshake checks for a newer shell without a polling loop', async () => {
  const harness = serviceWorkerHarness([
    shell(shellVersion),
    'mira-tv-player-data-v18'
  ]);
  const first = await sendMessage(harness, 'mira:player-cache-capabilities');
  assert.equal(first?.local_first, true);
  assert.equal(harness.updateChecks(), 1);

  await sendMessage(harness, 'mira:player-cache-capabilities');
  assert.equal(harness.updateChecks(), 1);
});


test('legacy asset warming never removes either working generation', async () => {
  const active='https://tv.example/site-assets/scene/active.png';
  const previous='https://tv.example/site-assets/scene/previous.png';
  const entries=new Set([active, previous]);
  const cache={
    async match(request){return entries.has(request.url)?new Response('image'):null;},
    async put(request){entries.add(request.url);},
    async keys(){return [...entries].map(url=>new Request(url));},
    async delete(request){return entries.delete(request.url);}
  };
  const harness=serviceWorkerHarness([], {caches:{open:async()=>cache}});
  await sendMessage(harness,'mira:player-active-assets',{assets:[active]});
  assert.deepEqual([...entries],[active,previous]);
  const staged=await sendMessage(harness,'mira:player-stage-assets',{manifest:{assets:[{url:active}]}});
  assert.equal(staged.ok,true);
  assert.deepEqual([...entries],[active,previous]);
  const invalid=await sendMessage(harness,'mira:player-commit-assets',{previous:{assets:[{url:previous}]}});
  assert.equal(invalid.ok,false);
  assert.deepEqual([...entries],[active,previous]);
  const obsolete='https://tv.example/site-assets/scene/obsolete.png';
  entries.add(obsolete);
  const committed=await sendMessage(harness,'mira:player-commit-assets',{
    active:{assets:[{url:active}]},previous:{assets:[{url:previous}]}
  });
  assert.equal(committed.ok,true);
  assert.deepEqual([...entries],[active,previous]);
});

test('asset staging fails promptly and aborts a hung download without deleting cached resources',async()=>{
  const existing='https://tv.example/site-assets/scene/previous.png';
  const missing='https://tv.example/site-assets/scene/new.png';
  const entries=new Set([existing]);
  const timers=new Map();
  let next=0, signal;
  const harness=serviceWorkerHarness([],{
    setTimeout(callback,delay){const id=++next;timers.set(id,{callback,delay});return id;},
    clearTimeout(id){timers.delete(id);},
    fetch:(_request,options)=>{signal=options.signal;return new Promise(()=>{});},
    caches:{open:async()=>({
      async match(request){return entries.has(request.url)?new Response('image'):null;},
      async put(){throw new Error('must not write incomplete download');},
      async delete(){throw new Error('staging must not delete');}
    })}
  });
  const result=sendMessage(harness,'mira:player-stage-assets',{manifest:{assets:[{url:missing}]}});
  for(let i=0;i<30&&!signal;i++)await Promise.resolve();
  assert.ok(signal,'download must start');
  const deadline=[...timers.values()].find(timer=>timer.delay===30000);
  assert.ok(deadline,'download has its own deadline');
  deadline.callback();
  const staged=await result;
  assert.equal(staged.ok,false);
  assert.equal(staged.failed[0],missing);
  assert.equal(signal.aborted,true);
  assert.deepEqual([...entries],[existing]);
  assert.equal(timers.size,0);
});

test('cache failure reports incomplete staging instead of leaving the message unanswered',async()=>{
  const url='https://tv.example/site-assets/scene/new.png';
  const harness=serviceWorkerHarness([],{
    caches:{open:async()=>{throw new Error('storage unavailable');}}
  });
  const result=await sendMessage(harness,'mira:player-stage-assets',{manifest:{assets:[{url}]}});
  assert.equal(result.ok,false);
  assert.equal(result.failed[0],url);
});


test('shell installation caps concurrent downloads and tolerates optional failures',async()=>{
  let inflight=0,peak=0,skipped=0,installed=0;
  const harness=serviceWorkerHarness([],{
    Request:class extends Request{
      constructor(input,options){super(new URL(input,'https://tv.example'),options);}
    },
    fetch:async request=>{
      inflight++;peak=Math.max(peak,inflight);
      await new Promise(resolve=>setImmediate(resolve));
      inflight--;
      const path=new URL(request.url).pathname;
      if(path==='/brand/player-icon-192.png')return new Response('',{status:404});
      const type=path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':'text/html';
      return new Response('asset',{headers:{'content-type':type}});
    },
    caches:{open:async()=>({async put(){installed++;}})}
  });
  let work;
  harness.handlers.get('install')({waitUntil(promise){work=promise;}});
  await work;
  assert.equal(peak,4);
  assert.ok(installed>30);
});
