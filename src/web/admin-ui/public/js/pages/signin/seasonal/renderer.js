import { buildParticleData } from './geometry.js';

// The original four-digit composition uses the same mask coordinates and font.
// Longer greetings fit within the same particle-space rectangle, with two lines if needed.
export function createGreetingMask(greeting) {
  const text = typeof greeting === 'string' ? greeting.trim() : '';
  if (!text) return null;
  const mask = document.createElement('canvas');
  mask.width = 640;
  mask.height = 180;
  const context = mask.getContext('2d');
  if (!context) throw new Error('Seasonal greeting mask unavailable');
  context.fillStyle = '#fff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  function fittingSize(lines, maximum) {
    for (let size = maximum; size >= 1; size--) {
      context.font = `900 ${size}px monospace`;
      if (lines.every(line => {
        const metrics = context.measureText(line);
        return Math.max(metrics.width, 2 * (metrics.actualBoundingBoxLeft || 0), 2 * (metrics.actualBoundingBoxRight || 0)) <= 600
          && (metrics.actualBoundingBoxAscent || 0) + (metrics.actualBoundingBoxDescent || 0) <= (lines.length === 1 ? 156 : 78);
      })) return size;
    }
    return 1;
  }

  let lines = [text], size = fittingSize(lines, 155);
  if (size < 80) {
    const characters = Array.from(text);
    const breaks = characters.flatMap((character, i) => character === ' ' && i > 0 && i < characters.length - 1 ? [i] : []);
    if (!breaks.length && characters.length > 1) breaks.push(Math.ceil(characters.length / 2));
    for (const index of breaks) {
      const pair = [characters.slice(0, index).join('').trim(), characters.slice(index).join('').trim()];
      if (pair.some(line => !line)) continue;
      const candidate = fittingSize(pair, 80);
      if (candidate > size * 1.08) {
        lines = pair;
        size = candidate;
      }
    }
  }
  context.font = `900 ${size}px monospace`;
  lines.forEach((line, i) => context.fillText(line, 320, 89 + (i - (lines.length - 1) / 2) * size * 1.04));
  return context.getImageData(0, 0, 640, 180).data;
}

export function createParticleRenderer(canvas, greeting) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error('WebGL unavailable');
  let program, buffer, texture;
  const shaders = [];
  let disposed = false;

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (buffer) gl.deleteBuffer(buffer);
    if (texture) gl.deleteTexture(texture);
    if (program) gl.deleteProgram(program);
    for (const shader of shaders) gl.deleteShader(shader);
  }

  try {
    const points = buildParticleData(createGreetingMask(greeting));
    const vertex = `attribute vec3 p;attribute vec3 c;attribute vec4 info;
uniform float time,aspect,pixel,viewScale;
varying vec3 color;varying float alpha,glyph;
void main(){
  float age=time-info.x,k=info.z;vec3 pos=p;
  float appear=smoothstep(0.,.42,age);
  if(k==4.){float f=clamp(age/.85,0.,1.);pos.y+=2.9*(1.-f)*(1.-f);}
  if(k==0.||k==2.||k==3.)pos.xz*=.8+.2*appear;
  float a=k==6.?0.:.055*sin(min(time,19.)*.45),ca=cos(a),sa=sin(a);
  float x=pos.x*ca+pos.z*sa,z=-pos.x*sa+pos.z*ca;
  float persp=k==6.?1.:1.+z*.055;
  gl_Position=vec4(x*viewScale*persp/aspect,(pos.y-.12*z)*viewScale*persp,0.,1.);
  gl_PointSize=max(1.,info.y*pixel*persp*(k==5.?1.25:1.));
  float depth=k==6.?1.:.58+.42*clamp((z+1.1)/2.2,0.,1.);
  float tw=.74+.26*sin(time*3.4+p.x*127.+p.y*95.+p.z*53.);
  float bright=k==0.?.64:k==1.?.32:k==2.?.85:1.;
  if(k==2.&&z<-.08)bright*=.32;
  color=c;alpha=appear*depth*tw*bright;glyph=info.w;
}`;
    const fragment = `precision mediump float;
uniform sampler2D atlas;varying vec3 color;varying float alpha,glyph;
void main(){
  vec2 uv=gl_PointCoord;
  float ink=texture2D(atlas,vec2((uv.x+glyph)/8.,uv.y)).a;
  float halo=max(0.,1.-length(uv-.5)*2.)*.19;
  gl_FragColor=vec4(color,alpha*(ink*.88+halo));
}`;
    function shader(type, source) {
      const object = gl.createShader(type);
      shaders.push(object);
      gl.shaderSource(object, source);
      gl.compileShader(object);
      if (!gl.getShaderParameter(object, gl.COMPILE_STATUS)) throw new Error('Seasonal shader compilation failed');
      return object;
    }
    program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Seasonal shader linking failed');
    gl.useProgram(program);
    buffer = gl.createBuffer();
    if (!buffer) throw new Error('Seasonal buffer allocation failed');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    for (const [name, size, offset] of [['p', 3, 0], ['c', 3, 12], ['info', 4, 24]]) {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 40, offset);
    }
    const uniforms = Object.fromEntries(['time', 'aspect', 'pixel', 'viewScale', 'atlas'].map(name => [name, gl.getUniformLocation(program, name)]));
    const atlas = document.createElement('canvas');
    atlas.width = 256;
    atlas.height = 32;
    const ac = atlas.getContext('2d');
    ac.font = 'bold 27px monospace';
    ac.textAlign = 'center';
    ac.textBaseline = 'middle';
    ac.fillStyle = 'white';
    ['0', '1', '+', '*', '.', ':', 'o', '·'].forEach((value, i) => ac.fillText(value, 16 + i * 32, 16));
    texture = gl.createTexture();
    if (!texture) throw new Error('Seasonal texture allocation failed');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(uniforms.atlas, 0);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('Seasonal graphics initialization failed');
    return {
      draw(time, width, height) {
        if (disposed || gl.isContextLost()) throw new Error('Seasonal renderer unavailable');
        const ratio = Math.min(window.devicePixelRatio || 1, 1.65);
        const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1f(uniforms.time, time);
        gl.uniform1f(uniforms.aspect, width / height);
        gl.uniform1f(uniforms.pixel, ratio * Math.max(.35, height / 540));
        gl.uniform1f(uniforms.viewScale, Math.min(.46, width / height * .83));
        gl.drawArrays(gl.POINTS, 0, points.length / 10);
      },
      dispose
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function createSky(canvas) {
  const context = canvas.getContext('2d'), background = document.createElement('canvas'), bc = background.getContext('2d');
  if (!context || !bc) throw new Error('Seasonal background unavailable');
  let seed = 81823, width = 0, height = 0, ratio = 1;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const stars = Array.from({ length: 450 }, () => [random(), random() * .73, random(), random()]);
  const snow = Array.from({ length: 150 }, () => [random(), random(), .012 + random() * .044, .4 + random() * 1.7, random() * Math.PI * 2]);
  const forest = Array.from({ length: 65 }, (_, i) => [i / 64, .035 + random() * .12, random() * .025]);
  function resize(w, h) {
    width = w;
    height = h;
    ratio = Math.min(window.devicePixelRatio || 1, 1.25);
    for (const target of [canvas, background]) {
      target.width = Math.max(1, Math.round(w * ratio));
      target.height = Math.max(1, Math.round(h * ratio));
    }
    bc.setTransform(ratio, 0, 0, ratio, 0, 0);
    const gradient = bc.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, '#141a35');
    gradient.addColorStop(.58, '#11192e');
    gradient.addColorStop(1, '#080c19');
    bc.fillStyle = gradient;
    bc.fillRect(0, 0, w, h);
    for (const [x, y, a, s] of stars) {
      bc.fillStyle = `rgba(190,205,246,${.12 + a * .65})`;
      bc.fillRect(x * w, y * h, .5 + s * 1.35, .5 + s * 1.35);
    }
    forest.forEach(([x, h, o], i) => {
      const px = x * width, base = height * (.49 + o), size = h * height;
      bc.fillStyle = i % 2 ? '#10192c' : '#0e1728';
      bc.beginPath();
      bc.moveTo(px, base - size);
      for (let j = 1; j <= 4; j++) {
        const yy = base - size + size * j * .25;
        bc.lineTo(px - size * .28 * j / 4, yy);
        bc.lineTo(px - size * .12 * j / 4, yy);
      }
      bc.lineTo(px - size * .32, base + size * .1);
      bc.lineTo(px + size * .32, base + size * .1);
      for (let j = 4; j >= 1; j--) {
        const yy = base - size + size * j * .25;
        bc.lineTo(px + size * .12 * j / 4, yy);
        bc.lineTo(px + size * .28 * j / 4, yy);
      }
      bc.closePath();
      bc.fill();
    });
  }
  return {
    resize,
    draw(time) {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(background, 0, 0);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      for (const [x, y, speed, r, a] of snow) {
        context.fillStyle = `rgba(218,231,255,${.13 + r * .2})`;
        context.beginPath();
        context.arc(((x + .012 * Math.sin(time * .4 + a) + 1) % 1) * width, ((y + time * speed) % 1) * height, r, 0, Math.PI * 2);
        context.fill();
      }
      if (time < 1.6) {
        const f = Math.max(0, Math.min(1, time / 1.35)), x = width * (.13 + .37 * f), y = height * (.10 + .66 * f * f);
        const trail = context.createLinearGradient(x - 30, y - 50, x, y);
        trail.addColorStop(0, 'transparent');
        trail.addColorStop(1, '#fff1c8');
        context.strokeStyle = trail;
        context.lineWidth = 2.4;
        context.beginPath();
        context.moveTo(x - 30, y - 50);
        context.lineTo(x, y);
        context.stroke();
        context.fillStyle = '#fff5de';
        context.beginPath();
        context.arc(x, y, 2.7, 0, Math.PI * 2);
        context.fill();
      }
    },
    dispose() {
      background.width = 1;
      background.height = 1;
      canvas.width = 1;
      canvas.height = 1;
    }
  };
}
