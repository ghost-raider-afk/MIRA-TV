// Procedural V5 Christmas composition, independent of sign-in and Player.
export const TIMELINE = Object.freeze({ tree: 2, garland: 6, garlandEnd: 8.4, star: 8.82, ornaments: 10.05, gifts: 12, year: 15.45, login: 19, end: 20.8, deadline: 22 });

export function buildParticleData(mask) {
  let seed = 271828;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const tau = Math.PI * 2;
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = x => Math.max(0, Math.min(1, x));
  const pick = a => a[Math.floor(random() * a.length)];
  const data = [];
  const green = [[.04, .46, .17], [.09, .73, .23], [.21, .93, .35], [.36, 1, .55], [.55, 1, .68]];
  const gold = [[.84, .49, .11], [1, .72, .24], [1, .9, .51], [1, .96, .78]];
  const T = TIMELINE;
  function point(x, y, z, color, time, size, kind = 0) {
    data.push(x, y, z, ...color, time, size, kind, Math.floor(random() * 8));
  }

  for (let i = 0; i < 3200; i++) {
    const a = random() * tau, r = Math.sqrt(random()) * 1.35;
    point(Math.cos(a) * r, -1.13 + random() * .055, Math.sin(a) * r, pick(gold), .85 + random() * 1.1, .65 + random() * 1.5, 1);
  }
  for (let layer = 0; layer < 16; layer++) {
    const h = layer / 16, base = -1.05 + h * 2.35, w = 1.02 * Math.pow(1 - h, .88);
    for (let i = 0; i < 900; i++) {
      const a = random() * tau, rad = Math.sqrt(random()), lobe = .78 + .22 * Math.pow(Math.abs(Math.cos(a * (7 - layer / 5) + layer * .65)), 3), r = w * rad * lobe;
      point(Math.cos(a) * r, base + .18 * (1 - rad) + .085 * (random() - .5) - .055 * rad, Math.sin(a) * r, pick(green), T.tree + h * 3.6 + random() * .45, 1.1 + random() * 2.2);
    }
  }
  for (let i = 0; i < 5200; i++) {
    const h = random(), a = random() * tau, r = .87 * (1 - h) * Math.sqrt(random());
    point(Math.cos(a) * r, -1.03 + 2.42 * h, Math.sin(a) * r, pick(green), T.tree + h * 3.7 + random() * .25, .9 + random() * 1.65);
  }
  for (let i = 0; i < 7100; i++) {
    const h = i / 7100, a = h * 4.6 * tau + .8, r = 1.015 * Math.pow(1 - h, .91) + (random() - .5) * .045;
    point(Math.cos(a) * r, -1 + h * 2.35 + (random() - .5) * .065, Math.sin(a) * r, pick(gold), T.garland + h * (T.garlandEnd - T.garland) + random() * .24 * (1 - h), 1 + random() * 2.25, 2);
  }
  const colors = [[1, .075, .11], [.16, .45, 1], [1, .66, .13], [.91, .15, .65], [.12, .87, .65]];
  for (let j = 0; j < 44; j++) {
    const h = .08 + random() * .83, a = random() * tau, r = 1.015 * Math.pow(1 - h, .9), cx = Math.cos(a) * r, cz = Math.sin(a) * r, cy = -1.05 + h * 2.36, s = .045 + random() * .045, col = pick(colors);
    for (let i = 0; i < 140; i++) {
      const u = random() * 2 - 1, b = random() * tau, v = Math.sqrt(1 - u * u), z = v * Math.sin(b), light = .55 + .65 * clamp(.35 + z * .55 + u * .4);
      point(cx + s * v * Math.cos(b), cy + s * u, cz + s * z, col.map(x => Math.min(1, x * light)), T.ornaments + j * .027 + random() * .3, .9 + random() * 2, 3);
    }
  }
  for (let i = 0; i < 1100; i++) {
    const h = random(), a = random() * tau, r = 1.03 * Math.pow(1 - h, .91);
    point(Math.cos(a) * r, -1.05 + h * 2.36, Math.sin(a) * r, pick(gold), T.ornaments + random() * 1.5, 1.7 + random() * 2.5, 2);
  }
  const gifts = [[-.88, .42, .29, .31, .29, [.08, .29, .96]], [-.60, .79, .34, .33, .31, [.95, .08, .13]], [-.23, .94, .33, .40, .30, [.88, .49, .12]], [.17, .92, .35, .32, .35, [.93, .06, .12]], [.57, .79, .31, .42, .30, [.12, .70, .32]], [.87, .36, .25, .40, .27, [.90, .12, .19]], [-.72, -.03, .30, .48, .28, [.09, .70, .40]], [.58, -.12, .29, .34, .29, [.12, .39, .91]]];
  gifts.forEach((g, j) => {
    const [x, z, w, h, d, c] = g, base = -1.16, t = T.gifts + j * .34;
    for (let i = 0; i < 1050; i++) {
      const u = random() - .5, v = random(), face = Math.floor(random() * 5);
      let px, py, pz, ribbon;
      if (face === 0 || face === 1) {
        px = u * w;
        py = v * h;
        pz = (face === 0 ? 1 : -1) * d / 2;
        ribbon = Math.abs(u) < .10;
      } else if (face === 2) {
        px = u * w;
        py = h;
        pz = (v - .5) * d;
        ribbon = Math.abs(u) < .10 || Math.abs(v - .5) < .10;
      } else {
        px = (face === 3 ? 1 : -1) * w / 2;
        py = v * h;
        pz = u * d;
        ribbon = Math.abs(u) < .10;
      }
      const l = face === 2 ? 1.15 : face === 0 ? .97 : .66;
      point(x + px, base + py, z + pz, ribbon ? pick(gold) : c.map(v => Math.min(1, v * l * (.7 + random() * .3))), t + random() * .08, 1.2 + random() * 1.6, 4);
    }
    for (let i = 0; i < 230; i++) {
      const a = random() * tau, q = random() < .5 ? -1 : 1;
      point(x + q * w * .15 + Math.cos(a) * w * .15, base + h + .045 + Math.sin(a) * .045, z + (random() - .5) * .07, pick(gold), t + .1, 1.2 + random() * 1.5, 4);
    }
  });
  for (let i = 0; i < 3400; i++) {
    const j = Math.floor(random() * 10), a = j * Math.PI / 5 + Math.PI / 2, b = a + Math.PI / 5, r1 = j % 2 === 0 ? .235 : .096, r2 = j % 2 === 0 ? .096 : .235, u = Math.sqrt(random()), v = random();
    point(u * mix(Math.cos(a) * r1, Math.cos(b) * r2, v), 1.53 + u * mix(Math.sin(a) * r1, Math.sin(b) * r2, v), (random() - .5) * .075, pick(gold), T.star + random() * .65, 1.3 + random() * 2.5, 5);
  }
  for (let i = 0; i < 700; i++) {
    const a = random() * tau, r = Math.pow(random(), 2) * .34;
    point(Math.cos(a) * r, 1.53 + Math.sin(a) * r, (random() - .5) * .09, pick(gold), T.star + .25 + random() * .55, .7 + random() * 1.7, 5);
  }
  let count = 0;
  for (let i = 0; i < 65000 && count < 7600; i++) {
    const x = random() * 640 | 0, y = random() * 180 | 0;
    if (mask[(y * 640 + x) * 4 + 3] < 120) continue;
    point((x - 320) / 265, -1.57 + (90 - y) / 330, .10 + (random() - .5) * .035, pick(gold), T.year + x / 640 * .95 + random() * .65, .75 + random() * 2, 6);
    count++;
  }
  if (!count) throw new Error('Seasonal year geometry is unavailable');
  return new Float32Array(data);
}
