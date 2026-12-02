const SKY_WIDTH = 420;
const SKY_HEIGHT = 240;
const TAU = 2 * Math.PI;
const RAIN_SPEED = .40;

function texture(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function curtainTexture(top, upper, core, bottom) {
  const canvas = texture(1, 180);
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, top);
  gradient.addColorStop(.26, upper);
  gradient.addColorStop(.66, core);
  gradient.addColorStop(.84, bottom);
  gradient.addColorStop(1, top);
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

function rainTexture(depth) {
  const canvas = texture(24, 192);
  const context = canvas.getContext('2d');
  const x = 12;
  const head = 178;
  const tail = context.createLinearGradient(0, 0, 0, head);
  tail.addColorStop(0, '#14d8ff00');
  tail.addColorStop(.32, '#28b7ff1c');
  tail.addColorStop(.72, '#6ce6ff72');
  tail.addColorStop(.94, '#d2f8ffd8');
  tail.addColorStop(1, '#ffffff');
  context.strokeStyle = tail;
  context.shadowColor = '#3ce2ff';
  context.shadowBlur = 7;
  context.lineWidth = [1.4, 2.0, 2.6][depth];
  context.lineCap = 'round';
  context.beginPath();
  context.moveTo(x - 1.0, 2);
  context.quadraticCurveTo(x + .9, head * .58, x, head);
  context.stroke();
  context.fillStyle = '#f5fdff';
  context.beginPath();
  context.ellipse(x, head, 1.3 + depth * .24, 1.7 + depth * .24, 0, 0, TAU);
  context.fill();
  return canvas;
}

function snowflakeTexture() {
  const size = 64;
  const center = size / 2;
  const canvas = texture(size, size);
  const ctx = canvas.getContext('2d');

  const halo = ctx.createRadialGradient(center, center, 0, center, center, center);
  halo.addColorStop(0, 'rgba(240, 253, 255, .95)');
  halo.addColorStop(.32, 'rgba(130, 234, 255, .38)');
  halo.addColorStop(1, 'rgba(90, 210, 255, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.translate(center, center);
  ctx.strokeStyle = 'rgba(242, 253, 255, .96)';
  ctx.shadowColor = '#66e4ff';
  ctx.shadowBlur = 5;
  ctx.lineCap = 'round';

  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate(i * Math.PI / 3);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -21);
    ctx.stroke();

    ctx.lineWidth = 1.2;
    for (const [y, len] of [[-8.5, 5.2], [-14.8, 6.0]]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(-len * .78, y - len * .64);
      ctx.moveTo(0, y);
      ctx.lineTo(len * .78, y - len * .64);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, 0, 2.2, 0, TAU);
  ctx.fill();
  ctx.restore();
  return canvas;
}

function bokehTexture(inner, outer) {
  const size = 48;
  const center = size / 2;
  const canvas = texture(size, size);
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(center, center, 0, center, center, center);
  g.addColorStop(0, inner);
  g.addColorStop(.42, outer);
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

function ridgeElevation(x, seed) {
  // Natural alpine valley: higher peaks on left & right, dipping smoothly open in the middle
  const valley = Math.pow(Math.min(1, Math.abs(x - .5) / .48), 1.65);
  const macro = .55
    + .24 * Math.sin(x * 13.7 + seed)
    + .14 * Math.sin(x * 29.3 - seed * 1.4)
    + .08 * Math.sin(x * 61.1 + seed * 2.1)
    + .045 * Math.sin(x * 123.7 + seed * .7)
    + .025 * Math.cos(x * 241.3 - seed * 1.9);
  return Math.max(0, valley * macro);
}

function mountainLayerTexture() {
  const w = 960;
  const h = 220;
  const canvas = texture(w, h);
  const ctx = canvas.getContext('2d');

  // Distant misty ridge
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let i = 0; i <= w; i += 2) {
    const x = i / w;
    const elev = ridgeElevation(x, 1.3) * h * .76;
    ctx.lineTo(i, h - elev);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  const farGrad = ctx.createLinearGradient(0, h * .15, 0, h);
  farGrad.addColorStop(0, 'rgba(26, 76, 152, .85)');
  farGrad.addColorStop(.55, 'rgba(11, 35, 86, .92)');
  farGrad.addColorStop(1, 'rgba(5, 18, 52, .96)');
  ctx.fillStyle = farGrad;
  ctx.fill();

  // Foreground snow-capped alpine peaks
  const pts = [];
  for (let i = 0; i <= w; i += 2) {
    const x = i / w;
    const elev = ridgeElevation(x, 4.2) * h * .66;
    pts.push([i, h - elev]);
  }
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (const [px, py] of pts) ctx.lineTo(px, py);
  ctx.lineTo(w, h);
  ctx.closePath();

  const nearGrad = ctx.createLinearGradient(0, h * .25, 0, h);
  nearGrad.addColorStop(0, '#102e6b');
  nearGrad.addColorStop(.45, '#071b47');
  nearGrad.addColorStop(1, '#041030');
  ctx.fillStyle = nearGrad;
  ctx.fill();

  // Soft moonlight snow facets along the upper slopes (clipped to mountain body)
  ctx.save();
  ctx.clip();
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const slope = (y2 - y1) / Math.max(1, x2 - x1);
    const heightNorm = (h - y1) / h;
    if (heightNorm < .04) continue;
    const lit = Math.max(0, Math.min(1, .42 - slope * .35)) * Math.min(1, heightNorm * 2.4);
    if (lit > .05) {
      const snowDepth = 10 + heightNorm * 38;
      const sg = ctx.createLinearGradient(x1, y1, x1, y1 + snowDepth);
      sg.addColorStop(0, `rgba(176, 240, 255, ${lit * .62})`);
      sg.addColorStop(.45, `rgba(92, 194, 255, ${lit * .24})`);
      sg.addColorStop(1, 'rgba(18, 60, 130, 0)');
      ctx.fillStyle = sg;
      ctx.fillRect(x1, y1, 3, snowDepth);
    }
  }
  ctx.restore();

  // Feathered horizon mist softening the base of the mountains
  const baseMist = ctx.createLinearGradient(0, h - 34, 0, h);
  baseMist.addColorStop(0, 'rgba(32, 148, 255, 0)');
  baseMist.addColorStop(.65, 'rgba(66, 206, 255, .14)');
  baseMist.addColorStop(1, 'rgba(8, 28, 72, .55)');
  ctx.fillStyle = baseMist;
  ctx.fillRect(0, h - 34, w, 34);

  return canvas;
}

export function createNightSky() {
  const aurora = texture(SKY_WIDTH, SKY_HEIGHT);
  const glow = aurora.getContext('2d');
  const mountains = mountainLayerTexture();

  const bands = [
    {
      texture: curtainTexture('#00f5d400', '#10d2ee62', '#00fbd8e6', '#38ebff66'),
      line: .34, size: .45, speed: .18, phase: .55, tilt: -.11
    },
    {
      texture: curtainTexture('#1ce2ff00', '#2d8eff52', '#4af4ffd6', '#18c8ff4e'),
      line: .24, size: .39, speed: -.14, phase: 2.35, tilt: .08
    },
    {
      texture: curtainTexture('#7c5cff00', '#705eff44', '#6ab8ffad', '#22e4d83c'),
      line: .46, size: .42, speed: .11, phase: 4.15, tilt: -.04
    }
  ];

  const streaks = Array.from({ length: 3 }, (_, depth) => rainTexture(depth));
  const flakeSprite = snowflakeTexture();
  const bokehSprites = [
    bokehTexture('rgba(235, 253, 255, .94)', 'rgba(84, 224, 255, .36)'),
    bokehTexture('rgba(204, 255, 244, .90)', 'rgba(32, 236, 198, .34)'),
    bokehTexture('rgba(255, 248, 214, .86)', 'rgba(255, 216, 128, .28)')
  ];

  const drops = Array.from({ length: 120 }, (_, i) => {
    const depth = i % 3;
    return {
      x: Math.random(),
      offset: Math.random(),
      speed: RAIN_SPEED * (.18 + Math.random() * .14) * (1 + depth * .38),
      length: (26 + Math.random() * 52) * (1 + depth * .44),
      depth,
      opacity: .28 + Math.random() * .44
    };
  });

  const flakes = Array.from({ length: 74 }, (_, i) => ({
    x: Math.random(),
    y: Math.random(),
    size: i % 5 === 0 ? 15 + Math.random() * 15 : 6 + Math.random() * 9.5,
    speed: .026 + Math.random() * .052,
    sway: .012 + Math.random() * .026,
    phase: Math.random() * TAU,
    spin: (Math.random() - .5) * .9,
    opacity: .42 + Math.random() * .55
  }));

  const bokeh = Array.from({ length: 30 }, (_, i) => ({
    x: Math.random(),
    y: Math.random(),
    size: 16 + Math.random() * 36,
    phase: Math.random() * TAU,
    speed: .35 + Math.random() * .55,
    sprite: bokehSprites[i % bokehSprites.length],
    opacity: .22 + Math.random() * .34
  }));

  // Dense glittering starlight carpet across the frozen lake (like IMG_1782 & IMG_1784)
  const lakeDust = Array.from({ length: 680 }, (_, i) => {
    const depth = Math.pow(Math.random(), 1.38);
    const inCenterBand = i % 3 !== 0;
    const spreadX = inCenterBand
      ? (Math.random() + Math.random() - 1) * (.32 + depth * .58)
      : (Math.random() - .5) * 1.02;
    const x = Math.max(.005, Math.min(.995, .5 + spreadX));
    const colors = ['#ffffff', '#dcf9ff', '#8ef5ff', '#6effdf', '#fff3cf'];
    return {
      x,
      depth,
      size: .45 + depth * 1.55 + (i % 23 === 0 ? 1.1 : 0),
      phase: Math.random() * TAU,
      color: colors[i % colors.length],
      sparkle: i % 29 === 0
    };
  });

  // Shimmering reflected Christmas tree particle shimmer on water surface (like IMG_1783)
  const reflectionSparks = Array.from({ length: 190 }, (_, i) => {
    const t = Math.pow(Math.random(), .88);
    const halfCone = .02 + (1 - t) * .105;
    const offsetX = (Math.random() * 2 - 1) * halfCone;
    const colors = ['#b4f8ff', '#42f2e0', '#ffffff', '#6ad8ff', '#ffe9a8'];
    return {
      offsetX,
      t,
      size: .7 + (1 - t) * 1.5 + Math.random() * .8,
      phase: Math.random() * TAU,
      color: colors[i % colors.length]
    };
  });

  let lastAurora = -Infinity;

  function drawAurora(context, width, height, time, presenting) {
    if (time < lastAurora || time - lastAurora >= .065) {
      glow.clearRect(0, 0, SKY_WIDTH, SKY_HEIGHT);
      glow.globalCompositeOperation = 'lighter';
      for (const band of bands) {
        for (let column = 0; column < SKY_WIDTH; column++) {
          const x = column / SKY_WIDTH;
          const wave = Math.sin(x * 7.2 + band.phase + time * band.speed) * .12
            + Math.sin(x * 14.5 - time * .18 + band.phase * 1.8) * .038;
          const arch = band.line + (x - .5) * band.tilt + wave - .06 * Math.cos(x * Math.PI);
          const fold = .82 + .16 * Math.sin(x * 34 + time * .42 + band.phase);
          const veilHeight = band.size * SKY_HEIGHT * fold;
          const shimmer = .66 + .26 * Math.sin(x * 46 + time * .52 + band.phase)
            + .12 * Math.sin(x * 102 - time * .28);
          const edgeFade = .44 + .56 * Math.sin(x * Math.PI);
          glow.globalAlpha = Math.min(1, shimmer * edgeFade);
          glow.drawImage(band.texture, column, arch * SKY_HEIGHT - veilHeight * .78, 1, veilHeight);
        }
      }
      lastAurora = time;
    }

    const auroraHeight = height * .72;
    const skyBloom = context.createRadialGradient(
      width * .50, height * .20, width * .04,
      width * .50, height * .20, Math.max(width, height) * .68
    );
    skyBloom.addColorStop(0, presenting ? 'rgba(24, 244, 224, .34)' : 'rgba(24, 244, 224, .26)');
    skyBloom.addColorStop(.45, presenting ? 'rgba(20, 122, 232, .20)' : 'rgba(20, 122, 232, .16)');
    skyBloom.addColorStop(1, 'rgba(6, 20, 56, 0)');
    context.globalAlpha = 1;
    context.fillStyle = skyBloom;
    context.fillRect(0, 0, width, auroraHeight);

    context.globalAlpha = presenting ? .96 : .84;
    context.drawImage(aurora, 0, 0, width, auroraHeight);
  }

  function drawLandscape(context, width, height, time, presenting) {
    const horizonY = height * (presenting ? .60 : .62);
    const lakeHeight = height - horizonY;
    const centerX = width * (presenting || width / Math.max(1, height) <= 1.2 ? .5 : .585);
    const mountainH = Math.max(90, height * .20);

    context.save();
    context.globalCompositeOperation = 'source-over';
    context.globalAlpha = 1;

    // Soft atmospheric glow behind the alpine horizon
    const mist = context.createLinearGradient(0, horizonY - mountainH * .7, 0, horizonY + lakeHeight * .24);
    mist.addColorStop(0, 'rgba(30, 148, 255, 0)');
    mist.addColorStop(.52, 'rgba(54, 192, 255, .20)');
    mist.addColorStop(.68, 'rgba(98, 228, 255, .24)');
    mist.addColorStop(1, 'rgba(6, 22, 58, 0)');
    context.fillStyle = mist;
    context.fillRect(0, horizonY - mountainH * .7, width, mountainH * .7 + lakeHeight * .24);

    // Organic snow-capped alpine mountains
    context.drawImage(mountains, 0, horizonY - mountainH + 2, width, mountainH);

    // Shimmering midnight-sapphire frozen lake
    const lakeGrad = context.createLinearGradient(0, horizonY, 0, height);
    lakeGrad.addColorStop(0, '#061a44');
    lakeGrad.addColorStop(.36, '#05153a');
    lakeGrad.addColorStop(1, '#020b21');
    context.fillStyle = lakeGrad;
    context.fillRect(0, horizonY, width, lakeHeight);

    // Soft misty shoreline transition (no hard ruler line)
    const shoreMist = context.createLinearGradient(0, horizonY - 12, 0, horizonY + 26);
    shoreMist.addColorStop(0, 'rgba(12, 42, 96, 0)');
    shoreMist.addColorStop(.45, 'rgba(92, 222, 255, .18)');
    shoreMist.addColorStop(1, 'rgba(6, 22, 58, 0)');
    context.fillStyle = shoreMist;
    context.fillRect(0, horizonY - 12, width, 38);

    // Luminous aurora & tree reflections on water
    context.globalCompositeOperation = 'lighter';

    const treePool = context.createRadialGradient(
      centerX, horizonY + lakeHeight * .36, width * .01,
      centerX, horizonY + lakeHeight * .44, Math.max(width * .28, lakeHeight * .95)
    );
    treePool.addColorStop(0, presenting ? 'rgba(118, 248, 255, .48)' : 'rgba(118, 248, 255, .36)');
    treePool.addColorStop(.38, presenting ? 'rgba(0, 232, 212, .32)' : 'rgba(0, 232, 212, .24)');
    treePool.addColorStop(.72, 'rgba(18, 122, 228, .12)');
    treePool.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = treePool;
    context.fillRect(0, horizonY, width, lakeHeight);

    // Organic rippling aurora water reflections across the lake
    const reflectionBands = [
      { cx: .20, cy: .58, rx: .30, ry: .22, color: 'rgba(0, 244, 206, .24)', speed: .48 },
      { cx: .80, cy: .52, rx: .32, ry: .24, color: 'rgba(16, 244, 218, .28)', speed: -.44 },
      { cx: .50, cy: .78, rx: .36, ry: .20, color: 'rgba(42, 212, 255, .22)', speed: .34 }
    ];
    for (const band of reflectionBands) {
      const shift = Math.sin(time * band.speed + band.cx * 8) * width * .028;
      const rx = width * band.rx;
      const ry = lakeHeight * band.ry;
      const bx = band.cx * width + shift;
      const by = horizonY + band.cy * lakeHeight;
      context.save();
      context.translate(bx, by);
      context.scale(1, ry / Math.max(1, rx));
      const rg = context.createRadialGradient(0, 0, 0, 0, 0, rx);
      rg.addColorStop(0, band.color);
      rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
      context.fillStyle = rg;
      context.beginPath();
      context.arc(0, 0, rx, 0, TAU);
      context.fill();
      context.restore();
    }

    // Organic shimmering reflected tree sparkles on the water below the tree base
    const reflStartY = horizonY + lakeHeight * .26;
    const reflHeight = lakeHeight * .68;
    for (const s of reflectionSparks) {
      const ripple = Math.sin(time * 2.2 + s.t * 14 + s.phase) * (3 + s.t * 9);
      const x = centerX + s.offsetX * width + ripple;
      const y = reflStartY + s.t * reflHeight;
      const twinkle = .35 + .65 * (.5 + .5 * Math.sin(time * 2.7 + s.phase));
      const alpha = (1 - s.t * .68) * twinkle * (presenting ? .68 : .52);
      context.fillStyle = s.color;
      context.globalAlpha = alpha * .28;
      context.beginPath();
      context.ellipse(x, y, s.size * 3.8, s.size * 1.15, 0, 0, TAU);
      context.fill();
      context.globalAlpha = alpha;
      context.beginPath();
      context.ellipse(x, y, s.size * 1.6, s.size * .72, 0, 0, TAU);
      context.fill();
    }

    // Dense glittering starlight carpet across the frozen lake
    for (const speck of lakeDust) {
      const x = speck.x * width;
      const y = horizonY + 4 + speck.depth * (lakeHeight - 8);
      const twinkle = .32 + .68 * (.5 + .5 * Math.sin(time * 2.5 + speck.phase));
      const alpha = twinkle * (.38 + speck.depth * .58) * (presenting ? 1 : .84);
      context.fillStyle = speck.color;
      context.globalAlpha = alpha * .22;
      context.beginPath();
      context.arc(x, y, speck.size * 2.4, 0, TAU);
      context.fill();
      context.globalAlpha = alpha;
      context.beginPath();
      context.arc(x, y, speck.size, 0, TAU);
      context.fill();
      if (speck.sparkle) {
        const ray = speck.size * (2.9 + twinkle * 2.4);
        context.globalAlpha = alpha * .68;
        context.fillRect(x - ray, y - .4, ray * 2, .8);
        context.fillRect(x - .4, y - ray, .8, ray * 2);
      }
    }

    context.restore();
  }

  function drawSnow(context, width, height, time, presenting) {
    const scale = Math.max(.65, Math.min(1.25, Math.min(width, height) / 720));

    // Dreamy glowing bokeh orbs
    for (const orb of bokeh) {
      const pulse = .55 + .45 * Math.sin(time * orb.speed + orb.phase);
      const x = (orb.x + Math.sin(time * .16 + orb.phase) * .02) * width;
      const y = (orb.y + Math.cos(time * .12 + orb.phase) * .018) * height;
      const size = orb.size * scale;
      context.globalAlpha = orb.opacity * pulse * (presenting ? .92 : .72);
      context.drawImage(orb.sprite, x - size / 2, y - size / 2, size, size);
    }

    // Crisp 6-pointed drifting crystalline snowflakes
    const flakeCount = presenting ? flakes.length : Math.round(flakes.length * .8);
    for (let i = 0; i < flakeCount; i++) {
      const f = flakes[i];
      const y = ((f.y + time * f.speed) % 1.08 - .04) * height;
      const x = ((f.x + Math.sin(time * .75 + f.phase) * f.sway + 1) % 1) * width;
      const size = f.size * scale;
      const twinkle = .72 + .28 * Math.sin(time * 2.1 + f.phase);
      context.save();
      context.translate(x, y);
      context.rotate(f.phase + time * f.spin);
      context.globalAlpha = f.opacity * twinkle * (presenting ? .96 : .80);
      context.drawImage(flakeSprite, -size / 2, -size / 2, size, size);
      context.restore();
    }
  }

  function drawRain(context, width, height, time, presenting) {
    const count = Math.min(drops.length, Math.max(36, Math.round(width / (presenting ? 10.5 : 13))));
    const size = Math.max(.55, Math.min(1.25, height / 720));
    for (let i = 0; i < count; i++) {
      const drop = drops[i];
      const length = drop.length * size;
      const travel = height + length * 2;
      const y = ((drop.offset + time * drop.speed) % 1) * travel - length;
      if (y < -length * .12 || y > height + length) continue;
      const x = drop.x * width - (y - height * .35) * .020;
      const thickness = (7.8 + drop.depth * 1.9) * size;
      const centerFade = .56 + .44 * Math.min(1, Math.abs(drop.x - .5) * 4.2);
      context.globalAlpha = drop.opacity * centerFade * (presenting ? .68 : .45);
      context.drawImage(streaks[drop.depth], x - thickness / 2, y - length * .92, thickness, length);
    }
  }

  return { drawAurora, drawLandscape, drawSnow, drawRain };
}
