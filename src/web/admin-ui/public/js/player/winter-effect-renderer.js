// Static, bounded seasonal decoration. Geometry comes from the same layout as the menu.
const MAX_FLAKES = 18;
const MAX_DIVIDERS = 32;
const MAX_ELEMENT_ACCENTS = 12;
const TEXTURE_ROOT = '/brand/winter/';

function percent(value) {
  return Number.isInteger(value) ? Math.min(100, Math.max(0, value)) / 100 : 1;
}

// Tuples are canonical stage coordinates; no DOM geometry reads or frame loop.
export function winterDecorPlan(scene, viewport, layout, themeLayout) {
  const mode = scene?.winter_effect;
  if (mode !== 'snowbanks' && mode !== 'snowbanks-and-snow') return null;
  const snow = percent(scene.winter_snow_percent);
  const frost = percent(scene.winter_frost_percent);
  if (!snow && !frost) return null;
  const W = viewport.width, H = viewport.height;
  const unit = Math.min(W / 1920, H / 1080);
  const textures = [];
  function tex(key, x, y, w, h, opacity = 1, rotation = 0, mirror = false) {
    if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return;
    const isSnow = key.startsWith('snow');
    const amount = isSnow ? snow : frost;
    if (!amount) return;
    const height = isSnow ? h * (.25 + .75 * amount) : h;
    textures.push([key, x, y + (isSnow ? h - height : 0), w, height, opacity * (isSnow ? .45 + .55 * amount : amount), rotation, mirror]);
  }
  function u(v) { return v * unit; }
  // Edge frost and snow stay in canonical scene coordinates.
  tex('frost2',0,0,W,u(51),.68);
  tex('frost1',0,H-u(50),W,u(50),.55,180);
  tex('frost2',-H/2+u(22),H/2-u(22),H,u(43),.66,-90);
  tex('frost1',W-H/2-u(22),H/2-u(22),H,u(43),.66,90);
  tex('snow4',-u(25),H-u(52),W*.344,u(61),.95);
  tex('snow3',W*.729,H-u(44),W*.281,u(53),.95);
  tex('snow1',W*.396,H-u(27),W*.177,u(35),.65);

  // The actual menu frame and column widths, not hard-coded preview rectangles.
  for (const column of layout?.columns || []) {
    const x=column.left, y=layout.frame.y, w=column.tableWidth, h=layout.frame.height;
    const edge=Math.min(u(14), w*.025, h*.04);
    const topH=Math.min(u(44), h*.12, Math.max(edge, y+edge));
    tex('frost1',x,y-edge,w,edge*1.35,.85);
    tex('frost2',x,y+h-edge*.25,w,edge,.7,180);
    tex('frost1',x-h/2,y+h/2-edge/2,h,edge,.76,-90);
    tex('frost2',x+w-h/2,y+h/2-edge/2,h,edge,.76,90);
    // Several small, irregular accumulations on each actual table edge.
    const upper=[[0,.14,1],[.15,.095,.64],[.26,.12,.87],[.40,.08,.56],[.50,.14,.82],[.66,.13,.69],[.81,.19,.95]];
    upper.forEach(([pos,width,height],i)=>{
      const depth=topH*height;
      tex('snow'+(i%4+1),x+w*pos-(i===0?u(4):0),y-depth+Math.min(u(4),depth*.5),w*width,depth,.95,0,i%2===1);
    });
    const lower=[[0,.15,1],[.21,.09,.65],[.42,.13,.8],[.65,.10,.7],[.85,.15,.95]];
    lower.forEach(([pos,width,height],i)=>{
      const depth=Math.min(u(20),h*.06)*height;
      tex('snow'+((i+2)%4+1),x+w*pos,y+h-depth+Math.min(u(4),depth*.5),w*width,depth,.90,0,i%2===1);
    });
  }

  // Small frost at row boundaries, capped irrespective of menu length.
  const boxes = layout?.vertical?.boxes || [];
  const step = Math.max(1, Math.ceil(boxes.length / MAX_DIVIDERS));
  for (let i=0; i<boxes.length; i+=step) {
    const box=boxes[i], col=layout.horizontals?.[i] || layout.horizontal;
    if (!col || box.bottom >= layout.frame.y+layout.frame.height || box.bottom <= layout.frame.y) continue;
    const x=col.left,w=col.tableWidth,y=box.bottom-2*layout.vertical.scale;
    const h=Math.min(u(10),box.height*.12);
    tex(i%2?'frost2':'frost1',x+u(3),y-h*.25,w-u(6),h,.51);
    // Small accents hug the separators; compact rows retain the lower node budget.
    tex('snow'+(i%4+1),x-u(3),y-h*.8,Math.min(w*.065,u(78)),h,.82);
    tex('snow'+((i+2)%4+1),x+w-Math.min(w*.06,u(70)),y-h*.8,Math.min(w*.06,u(70)),h,.80,0,true);
    if(box.height>=u(35)){
      tex('snow'+((i+1)%4+1),x+w*.12,y-h*.55,Math.min(w*.04,u(48)),h*.7,.68);
      tex('snow'+((i+3)%4+1),x+w*.84,y-h*.55,Math.min(w*.04,u(48)),h*.7,.67,0,true);
    }
  }

  function accent(rect) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const h=Math.min(u(20),rect.height*.12);
    tex('frost1',rect.x,rect.y+rect.height-h*.2,rect.width,h*.55,.65);
    tex('snow3',rect.x+rect.width*.12,rect.y-h+u(1),rect.width*.55,h,.80);
  }
  for (const key of ['brand','logo','decor','weather','footer']) accent(themeLayout?.[key]);
  for (const element of (scene.elements || []).filter(e=>e.enabled!==false && !Number(e.rotation_deg) && ['logo','image','text','weather'].includes(e.type)).slice(0,MAX_ELEMENT_ACCENTS)) {
    accent({x:element.x*W/1920,y:element.y*H/1080,width:element.width*W/1920,height:element.height*H/1080});
  }
  return {mode,textures,flakes:mode==='snowbanks-and-snow'?Math.ceil(MAX_FLAKES*snow):0,unit};
}

export function renderWinterEffect(stage, scene, viewport, layout, themeLayout) {
  const previous = stage.querySelector('[data-winter-effect]');
  const plan = winterDecorPlan(scene, viewport, layout, themeLayout);
  if (!plan) { previous?.remove(); return; }
  const key=JSON.stringify(plan);
  if (previous?.winterPlanKey === key) return;
  const layer=document.createElement('div');
  layer.className='player-winter-effect';
  layer.dataset.winterEffect=plan.mode;
  layer.winterPlanKey=key;
  layer.setAttribute('aria-hidden','true');
  for (const [name,x,y,w,h,opacity,rotation,mirror] of plan.textures) {
    const img=document.createElement('img');
    img.alt='';
    img.src=TEXTURE_ROOT+name+(name.startsWith('snow')?'.png':'.webp');
    img.className='player-winter-texture';
    img.dataset.winterKind=name.startsWith('snow')?'snow':'frost';
    Object.assign(img.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px',opacity:String(opacity),transform:'rotate('+rotation+'deg) scaleX('+(mirror?-1:1)+')'});
    layer.append(img);
  }
  for (let i=0;i<plan.flakes;i+=1) {
    const flake=document.createElement('span');
    flake.className='player-winter-flake';
    Object.assign(flake.style,{left:((i*37+7)%99)+'%',width:(2+i%5)*plan.unit+'px',height:(2+i%5)*plan.unit+'px',opacity:String(.26+(i%4)*.11),animationDuration:(15+i%7*2)+'s',animationDelay:(-i*3.17)+'s'});
    layer.append(flake);
  }
  if (previous) previous.replaceWith(layer);
  else stage.append(layer);
}
