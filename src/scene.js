import * as THREE from 'three';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const TAU = Math.PI * 2;
const clamp = THREE.MathUtils.clamp;
const damp = THREE.MathUtils.damp;

const palette = [
  '#ffe29e', '#ffc266', '#fff4cc', '#d49547', '#ffebc2', '#b97e3e',
  '#42ee9f', '#1eb870', '#85ffb8', '#ff5470', '#e63956', '#ff8da0',
  '#ffffff', '#baf6ff', '#4eeeff', '#78ffe8', '#d6ecff'
].map((color) => new THREE.Color(color));
const foliage = [6, 7, 8, 9, 13, 6, 7, 10, 0, 8, 14, 9, 12, 11].map((index) => palette[index]);
const COMPACT_SCALE = .78;
const SCATTER_RESPONSE = 20;
const REGROUP_RESPONSE = 16;
const SCATTER_TURN_RESPONSE = 36;
const PHOTO_FOCUS_SPREAD = .33;
const CROWN_HEIGHT = 4.36;
const CROWN_BODY_POINTS = 335;
const CROWN_DUST_POINTS = 205;
const CROWN_VERTICES = Array.from({ length: 10 }, (_, index) => {
  const angle = Math.PI / 2 + index * Math.PI / 5;
  const radius = index % 2 ? .20 : .49;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
});

// Slower, smoothly overlapping intro choreography timings (seconds)
const INTRO_FLOOR_START = 0.55;
const INTRO_FLOOR_END = 2.15;
const INTRO_TRUNK_START = 1.75;
const INTRO_TRUNK_END = 2.85;
const INTRO_TREE_START = 2.45;
const INTRO_TREE_END = 5.85;
const INTRO_STAR_START = 5.55;
const INTRO_STAR_END = 6.95;
const INTRO_GREETING_AT = 6.15;
const INTRO_TOTAL = 7.40;

const SPIRAL_TURNS = 6.2;

function easeOutCubic(t) {
  const u = clamp(t, 0, 1);
  return 1 - Math.pow(1 - u, 3);
}

function easeInOutSine(t) {
  const u = clamp(t, 0, 1);
  return -(Math.cos(Math.PI * u) - 1) / 2;
}

function easeOutBack(t) {
  const u = clamp(t, 0, 1);
  const c1 = 1.45;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
}

function computeIntroProgress(elapsed) {
  if (elapsed === null || elapsed >= INTRO_TOTAL) {
    return {
      active: false,
      floor: 1,
      trunk: 1,
      tree: 1,
      star: 1,
      starScalePop: 1,
      starFlash: 0,
      cometAlpha: 0,
      ribbonBoost: 0,
      greetingReady: true,
    };
  }
  const floor = easeInOutSine((elapsed - INTRO_FLOOR_START) / (INTRO_FLOOR_END - INTRO_FLOOR_START));
  const trunk = easeInOutSine((elapsed - INTRO_TRUNK_START) / (INTRO_TRUNK_END - INTRO_TRUNK_START));
  const tree = easeInOutSine((elapsed - INTRO_TREE_START) / (INTRO_TREE_END - INTRO_TREE_START));
  const rawStar = clamp((elapsed - INTRO_STAR_START) / (INTRO_STAR_END - INTRO_STAR_START), 0, 1);
  const star = easeOutCubic(rawStar);
  const starScalePop = rawStar > 0 ? Math.max(0, easeOutBack(rawStar)) : 0;
  const starFlash = rawStar > 0 && rawStar < 1 ? Math.sin(rawStar * Math.PI) : 0;
  const cometAlpha =
    tree > 0.004 && tree < 0.998
      ? Math.sin(Math.min(1, tree * 6) * Math.PI * 0.5) * (1 - clamp((tree - 0.88) / 0.12, 0, 1))
      : 0;
  const ribbonBoost = 1 - easeInOutSine((elapsed - INTRO_STAR_START) / (INTRO_TOTAL - INTRO_STAR_START));

  return {
    active: true,
    floor,
    trunk,
    tree,
    star,
    starScalePop,
    starFlash,
    cometAlpha,
    ribbonBoost,
    greetingReady: elapsed >= INTRO_GREETING_AT,
  };
}

function coneRadiusAt(heightNorm) {
  return 3.05 * Math.pow(Math.max(0, 1 - heightNorm), .87);
}

function spiralPositionAt(heightNorm) {
  const h = clamp(heightNorm, 0, 1);
  const angle = h * TAU * SPIRAL_TURNS;
  const radius = coneRadiusAt(h) + 0.08;
  return [Math.cos(angle) * radius, h * 7.6 - 3.7, Math.sin(angle) * radius];
}

function particleField(amount, sample, animated = false) {
  const positions = [];
  const dispersed = [];
  const colors = [];
  const sizes = [];
  const phases = [];
  const reveals = [];
  const kinds = [];
  for (let i = 0; i < amount; i++) {
    const { from, to = from, color, size, reveal = 0, kind = 0 } = sample(i);
    positions.push(...from);
    dispersed.push(...to);
    colors.push(color.r, color.g, color.b);
    sizes.push(size);
    phases.push(Math.random() * TAU);
    reveals.push(reveal);
    kinds.push(kind);
  }

  const geometry = new THREE.BufferGeometry();
  for (const [name, array, itemSize] of [
    ['position', positions, 3], ['dispersed', dispersed, 3],
    ['tone', colors, 3], ['size', sizes, 1], ['phase', phases, 1],
    ['reveal', reveals, 1], ['partKind', kinds, 1]
  ]) {
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(array, itemSize));
  }

  const material = new THREE.ShaderMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    uniforms: {
      time: { value: 0 }, spread: { value: 0 }, pixels: { value: 1 },
      opacity: { value: animated ? 1 : 0.78 }, drift: { value: animated ? 1 : 0 },
      uFloorProgress: { value: 1 },
      uTrunkProgress: { value: 1 },
      uTreeProgress: { value: 1 },
      uIntroActive: { value: 0 }
    },
    vertexShader: `
      attribute vec3 dispersed, tone;
      attribute float size, phase, reveal, partKind;
      uniform float time, spread, pixels, drift;
      uniform float uFloorProgress, uTrunkProgress, uTreeProgress, uIntroActive;
      varying vec3 vTone;
      varying float shimmer;
      varying float vRevealAlpha;
      void main() {
        vec3 p = mix(position, dispersed, spread);
        p.y += sin(phase + time * .9) * spread * drift * .13;
        p.x += cos(phase + time * .7) * spread * drift * .11;
        shimmer = .80 + .22 * sin(time * 1.9 + phase);

        float alpha = 1.0;
        float edgeFlare = 0.0;
        if (partKind > 0.5 && partKind < 1.5) {
          // Trunk / stump grows upward gently during Phase 3
          float w = 0.24;
          float e0 = reveal * (1.0 - w);
          float e1 = e0 + w;
          float band = smoothstep(e0, e1, uTrunkProgress);
          alpha = band * step(0.001, uTrunkProgress);
          edgeFlare = uIntroActive * band * (1.0 - smoothstep(e1, e1 + 0.24, uTrunkProgress)) * (1.0 - smoothstep(0.90, 1.0, uTrunkProgress));
          p.y -= (1.0 - band) * 0.20 * uIntroActive;
        } else if (partKind >= 1.5 && partKind < 3.5) {
          // Tree silhouette, foliage, and spiral ribbon flow continuously bottom-to-top during Phase 4
          float w = partKind > 2.5 ? 0.075 : 0.165;
          float e0 = reveal * (1.0 - w);
          float e1 = e0 + w;
          float band = smoothstep(e0, e1, uTreeProgress);
          alpha = band * step(0.001, uTreeProgress);
          float trailSpan = partKind > 2.5 ? 0.18 : 0.15;
          edgeFlare = uIntroActive * band * (1.0 - smoothstep(e1, e1 + trailSpan, uTreeProgress)) * (1.0 - smoothstep(0.92, 1.0, uTreeProgress));
          // Gentle upward lift & spiral settle as the light wave sweeps past
          float settle = (1.0 - band) * uIntroActive;
          p.y -= settle * 0.20;
          p.xz *= 1.0 + settle * 0.065;
        } else if (partKind >= 3.5) {
          // Concentric floor circles & spiral base expand smoothly radially during Phase 2
          float w = 0.26;
          float e0 = reveal * (1.0 - w);
          float e1 = e0 + w;
          float band = smoothstep(e0, e1, uFloorProgress);
          alpha = band * step(0.001, uFloorProgress);
          edgeFlare = uIntroActive * band * (1.0 - smoothstep(e1, e1 + 0.24, uFloorProgress)) * (1.0 - smoothstep(0.90, 1.0, uFloorProgress));
          float radialScale = mix(0.24, 1.0, uFloorProgress);
          p.xz *= mix(1.0, radialScale, uIntroActive);
        }

        vRevealAlpha = alpha;
        vTone = mix(tone, vec3(0.90, 0.98, 1.0), edgeFlare * 0.28);
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        gl_Position = projectionMatrix * mv;
        float outlineGlow = (1. - step(.01, distance(position, dispersed))) * drift * .32;
        float flareSize = 1.0 + edgeFlare * 0.24;
        gl_PointSize = pixels * size * (.94 + shimmer * .20) * (1. + (.25 + outlineGlow) * spread) * flareSize * step(0.01, alpha);
      }`,
    fragmentShader: `
      uniform float opacity;
      varying vec3 vTone;
      varying float shimmer;
      varying float vRevealAlpha;
      void main() {
        if (vRevealAlpha < 0.01) discard;
        float radius = length(gl_PointCoord - vec2(.5)) * 2.;
        float light = .92 * exp(-radius * radius * 11.) + .36 * exp(-radius * radius * 2.8);
        light *= 1. - smoothstep(.74, 1., radius);
        gl_FragColor = vec4(vTone, light * shimmer * opacity * vRevealAlpha);
        #include <colorspace_fragment>
      }`
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return points;
}

function sampleTree(index) {
  const angle = Math.random() * TAU;
  const height = Math.random();
  const cone = coneRadiusAt(height);
  const tier = 1 - .24 * ((height * 6) % 1);
  const outline = index % 7 === 0;
  const garland = index % 8 === 0;
  const trunk = index % 15 === 1;
  const radius = cone * tier * (outline ? .95 : .35 + .65 * Math.sqrt(Math.random()));
  let from = [Math.cos(angle) * radius, height * 7.6 - 3.7, Math.sin(angle) * radius];
  let color = foliage[index % foliage.length];
  let size = 2.15 + Math.random() * 2.85;
  const spiralPhase = (((angle / TAU) - height * SPIRAL_TURNS) % 1 + 1) % 1;
  let reveal = clamp(height * 0.935 + spiralPhase * 0.055 + (Math.random() - 0.5) * 0.02, 0.005, 0.995);
  let kind = 2;

  if (garland) {
    const ribbon = height * TAU * 5.2 + (Math.random() - .5) * .17;
    from = [Math.cos(ribbon) * (cone + .06), from[1], Math.sin(ribbon) * (cone + .06)];
    color = palette[[12, 13, 0, 14, 2][index % 5]];
    size *= 1.48;
    reveal = height;
    kind = 3;
  }
  if (trunk) {
    const trunkHeight = Math.random();
    const trunkRadius = (0.14 + Math.sqrt(Math.random()) * .28) * (1.12 - trunkHeight * 0.25);
    from = [Math.cos(angle) * trunkRadius, -4.32 + trunkHeight * .86, Math.sin(angle) * trunkRadius];
    color = palette[index % 3 === 0 ? 3 : 5];
    size = 2.2 + Math.random() * 2.4;
    reveal = trunkHeight;
    kind = 1;
  }
  if (!trunk && index % 23 === 2) {
    color = palette[[12, 14, 9, 8, 15][index % 5]];
    size *= 2.35;
  }

  // Keep the outline, trunk, and some garland lights in place while the rest fan out.
  let to = from;
  if (!outline && !trunk && !(garland && index % 2 === 0)) {
    const flight = 1.25 + Math.pow(Math.random(), .72) * 5.4;
    const azimuth = angle + (Math.random() - .5) * 1.3;
    to = [
      from[0] + Math.cos(azimuth) * flight,
      from[1] * .87 + (Math.random() - .5) * (1.6 + .40 * flight),
      from[2] + Math.sin(azimuth) * flight
    ];
  }
  return { from, to, color, size, reveal, kind };
}

function sampleSpiralRibbon(index, total) {
  const h = index / Math.max(1, total - 1);
  const jitterAngle = (Math.random() - 0.5) * 0.08;
  const jitterY = (Math.random() - 0.5) * 0.06;
  const angle = h * TAU * SPIRAL_TURNS + jitterAngle;
  const radius = coneRadiusAt(h) + 0.08 + (Math.random() - 0.5) * 0.05;
  const from = [Math.cos(angle) * radius, h * 7.6 - 3.7 + jitterY, Math.sin(angle) * radius];
  const ribbonPalette = [12, 13, 0, 15, 2];
  return {
    from,
    to: from,
    color: palette[ribbonPalette[index % ribbonPalette.length]],
    size: 2.35 + Math.random() * 1.9,
    reveal: h,
    kind: 3,
  };
}

function sampleFloor(index, total) {
  // Combine crisp concentric circular halo rings (matching progressive intro reference)
  // with our original aurora-cyan & gold spiraling starlight floor.
  const floorColors = [12, 13, 14, 15, 0, 16];
  if (index < total * 0.45) {
    const ringIndex = index % 4;
    const baseRadii = [1.35, 2.35, 3.45, 4.65];
    const ringRadius = baseRadii[ringIndex] + (Math.random() - 0.5) * 0.14;
    const angle = Math.random() * TAU;
    return {
      from: [Math.cos(angle) * ringRadius, -4.44 + Math.sin(angle * 2) * .03, Math.sin(angle) * ringRadius],
      color: palette[ringIndex === 0 ? 0 : floorColors[index % floorColors.length]],
      size: ringIndex < 2 ? 1.85 + Math.random() * 1.9 : 1.35 + Math.random() * 1.7,
      reveal: clamp(ringRadius / 5.2, 0.02, 0.98),
      kind: 4,
    };
  }
  const isSpiral = index % 2 === 0;
  const t = Math.random();
  const angle = isSpiral ? t * TAU * 3.4 + (index % 3) * (TAU / 3) : Math.random() * TAU;
  const ring = isSpiral
    ? .9 + t * 4.4 + (Math.random() - .5) * .18
    : 1.0 + Math.pow(Math.random(), .75) * 5.9;
  return {
    from: [Math.cos(angle) * ring, -4.44 + Math.sin(angle * 2) * .04, Math.sin(angle) * ring],
    color: palette[floorColors[index % floorColors.length]],
    size: isSpiral ? 1.55 + Math.random() * 2.1 : 1.15 + Math.random() * 1.85,
    reveal: clamp((ring - 0.8) / 6.1, 0.02, 0.99),
    kind: 4,
  };
}

function sampleSky(index) {
  const skyColors = [12, 13, 14, 15, 16, 2];
  return {
    from: [(Math.random() - .5) * 34, (Math.random() - .5) * 20, -10 + Math.random() * 7],
    color: palette[skyColors[index % skyColors.length]],
    size: index % 53 === 0 ? 7.0 : 1.25 + Math.random() * 2.6
  };
}

function sampleCrown(index, dispersing = false) {
  const edge = index % CROWN_VERTICES.length;
  const [startX, startY] = CROWN_VERTICES[edge];
  const [endX, endY] = CROWN_VERTICES[(edge + 1) % CROWN_VERTICES.length];
  const along = Math.random();
  const edgeX = startX + (endX - startX) * along;
  const edgeY = startY + (endY - startY) * along;
  const radius = Math.sqrt(Math.random());
  const from = [edgeX * radius, edgeY * radius, 0];
  let to = from;

  if (dispersing) {
    const distance = 1.25 + Math.random() ** .85 * 2;
    const angle = Math.atan2(edgeY, edgeX) + (Math.random() - .5) * .68;
    const reach = Math.hypot(edgeX, edgeY) * distance;
    to = [Math.cos(angle) * reach, Math.sin(angle) * reach * .74, 0];
  }

  return {
    from, to,
    color: palette[[12, 13, 0, 2][index % 4]],
    size: 1.85 + Math.random() * 1.55
  };
}

function crownScale(spread) {
  return 1 + .60 * THREE.MathUtils.smoothstep(spread, 0, .86);
}

function crownBurst(spread) {
  return THREE.MathUtils.smoothstep(spread, .55, 1);
}

function starFlareTexture() {
  const center = 128;
  const flare = document.createElement('canvas');
  flare.width = flare.height = center * 2;
  const glow = flare.getContext('2d');
  const halo = glow.createRadialGradient(center, center, 0, center, center, center);
  halo.addColorStop(0, '#ffffff68');
  halo.addColorStop(.26, '#a6f4ff52');
  halo.addColorStop(.55, '#ffd77829');
  halo.addColorStop(1, '#3ce2ff00');
  glow.fillStyle = halo;
  glow.fillRect(0, 0, flare.width, flare.height);
  for (let ray = 0; ray < 8; ray++) {
    const angle = ray * TAU / 8 - Math.PI / 2;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    const length = ray % 2 ? 84 : 124;
    const gradient = glow.createLinearGradient(center, center, center + x * length, center + y * length);
    gradient.addColorStop(0, '#ffffff00');
    gradient.addColorStop(.20, ray % 2 ? '#a6f2ff9e' : '#ffffffd4');
    gradient.addColorStop(1, '#8ceeff00');
    glow.fillStyle = gradient;
    glow.beginPath();
    glow.moveTo(center - y * 1.65, center + x * 1.65);
    glow.lineTo(center + x * length, center + y * length);
    glow.lineTo(center + y * 1.65, center - x * 1.65);
    glow.fill();
  }
  return flare;
}

function starSprite(image, opacity, size) {
  const map = new THREE.CanvasTexture(image);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));

  sprite.scale.setScalar(size);
  return sprite;
}

function starShimmer(time) {
  return .66 + .29 * Math.sin(time * 2.8) + .05 * Math.sin(time * 5.6);
}

function photoCard(photo, index, amount) {
  const aspect = clamp(photo.width / photo.height, .55, 1.8);
  const width = Math.sqrt(aspect) * 1.17;
  const height = 1.17 / Math.sqrt(aspect);
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = Math.round(canvas.width * (height + .23) / width);
  const context = canvas.getContext('2d', { alpha: false });
  const border = 12;
  const imageHeight = canvas.height - 52;
  const destinationAspect = (canvas.width - border * 2) / imageHeight;
  const sourceWidth = Math.min(photo.width, photo.height * destinationAspect);
  const sourceHeight = sourceWidth / destinationAspect;
  const paper = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  paper.addColorStop(0, '#ffecce');
  paper.addColorStop(1, '#c99857');
  context.fillStyle = paper;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(photo.image, (photo.width - sourceWidth) / 2, (photo.height - sourceHeight) / 2,
    sourceWidth, sourceHeight, border, border, canvas.width - border * 2, imageHeight);
  context.fillStyle = '#84613d';
  context.font = '15px Georgia';
  context.textAlign = 'center';
  context.fillText(String(index + 1).padStart(2, '0'), canvas.width / 2, canvas.height - 13);

  const angle = index * GOLDEN_ANGLE + .35;
  const heightFraction = 1 - (index + .5) / amount;
  const y = heightFraction * 6.55 - 3.18;
  const branchRadius = .22 + 2.85 * Math.pow(1 - heightFraction, .84);
  const orbit = 3.25 + 2.45 * Math.pow(1 - heightFraction, .88);
  return {
    canvas, width, height: height + .23, index, heightFraction,
    destination: new THREE.Vector3(Math.cos(angle) * orbit, y * 1.12, Math.sin(angle) * orbit),
    origin: new THREE.Vector3(Math.cos(angle) * branchRadius, y, Math.sin(angle) * branchRadius),
    roll: .24 * Math.sin(angle)
  };
}

function photoMesh(photo, index, amount) {
  const { canvas, width, height, ...positioning } = photoCard(photo, index, amount);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map: texture });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.userData = { ...positioning, width, height };
  return mesh;
}

function focusTarget(cards, width, height, previous) {
  let closest;
  let best = Infinity;
  for (const card of cards) {
    if (card.x < 0 || card.x > width || card.y < 0 || card.y > height) continue;
    const distance = Math.hypot(card.x - width / 2, card.y - height / 2);
    const score = distance - card.z * 4 - (card.index === previous ? 12 : 0);
    if (score < best) {
      best = score;
      closest = card;
    }
  }
  return closest;
}

function cardScale(spread, depth) {
  return (.46 + spread * .84) * (1 + clamp(depth * .032, -.16, .16));
}

function stageFraming(width, height, presenting) {
  const aspect = width / height;
  const viewHeight = presenting ? Math.max(11.8, 7 / aspect) : aspect < .93 ? 14.7 : 11.8;
  return {
    units: height / viewHeight,
    offsetX: presenting || aspect <= 1.2 ? 0 : Math.min(2.3, viewHeight * aspect * .10),
    offsetY: presenting ? 0 : aspect < .93 ? -1.25 : -.35,
    spreadScale: Math.min(1, viewHeight * aspect / 14.4)
  };
}

export function createScene(host) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return createCanvasScene(host);

  const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 0);
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  const tableau = new THREE.Group();
  const cloud = new THREE.Group();
  const photoGroup = new THREE.Group();
  cloud.add(photoGroup);
  tableau.add(cloud);
  scene.add(tableau);

  const camera = new THREE.OrthographicCamera(-8, 8, 6, -6, .1, 80);
  camera.position.z = 27;
  const sky = particleField(460, sampleSky);
  const floorCount = 1080;
  const floor = particleField(floorCount, (index) => sampleFloor(index, floorCount));
  floor.rotation.x = .22;
  floor.position.y = 4.44 * (1 - COMPACT_SCALE);
  const tree = particleField(12200, sampleTree, true);
  const ribbonCount = 960;
  const spiralRibbon = particleField(ribbonCount, (index) => sampleSpiralRibbon(index, ribbonCount), true);
  const flareTexture = starFlareTexture();
  const spiralComet = starSprite(flareTexture, 0, 2.2);
  spiralComet.visible = false;
  const crown = new THREE.Group();
  crown.position.y = CROWN_HEIGHT;
  const crownLights = particleField(CROWN_BODY_POINTS, sampleCrown);
  const crownDust = particleField(CROWN_DUST_POINTS, (index) => sampleCrown(index, true));
  const starFlare = starSprite(flareTexture, .35, 3.3);
  crown.add(starFlare, crownLights, crownDust);
  scene.add(sky);
  tableau.add(floor);
  cloud.add(tree, spiralRibbon, spiralComet, crown);
  const raycaster = new THREE.Raycaster();
  const cardDepth = new THREE.Vector3();
  const inverseRotation = new THREE.Quaternion();
  const photoRotation = new THREE.Quaternion();
  const faceAxis = new THREE.Vector3(0, 0, 1);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let mode = 'tree';
  let presenting = false;
  let spread = 0;
  let targetX = 0;
  let targetY = 0;
  let homeX = 0;
  let homeY = 0;
  let cloudScale = 1;
  let clock = 0;
  let previousTime;
  let introElapsed = null;
  let introGreetingNotified = true;
  let onGreetingReadyCallback = null;
  let onIntroFrameCallback = null;

  function resize() {
    const { width, height } = host.getBoundingClientRect();
    if (!width || !height) return;
    const aspect = width / height;
    const pixelRatio = Math.min(devicePixelRatio, width <= 690 ? 1.4 : 1.65);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    const framing = stageFraming(width, height, presenting);
    const viewHeight = height / framing.units;
    camera.left = -viewHeight * aspect / 2;
    camera.right = viewHeight * aspect / 2;
    camera.top = viewHeight / 2;
    camera.bottom = -viewHeight / 2;
    camera.updateProjectionMatrix();
    homeX = framing.offsetX;
    homeY = framing.offsetY;
    cloudScale = framing.spreadScale;
    for (const field of [sky, floor, tree, spiralRibbon, crownLights, crownDust]) {
      field.material.uniforms.pixels.value = pixelRatio;
    }
  }
  new ResizeObserver(resize).observe(host);
  resize();
  tableau.position.set(homeX, homeY, 0);

  function setMode(next) {
    mode = next;
    targetX = 0;
    if (mode === 'scatter') {
      cloud.rotation.x = 0;
      if (introElapsed !== null) {
        introElapsed = null;
        onIntroFrameCallback?.(null);
        if (!introGreetingNotified) {
          introGreetingNotified = true;
          onGreetingReadyCallback?.();
        }
      }
    }
  }

  function setPhotos(photos) {
    const cards = photos.map((photo, index) => photoMesh(photo, index, photos.length));
    for (const mesh of [...photoGroup.children]) {
      photoGroup.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.map.dispose();
      mesh.material.dispose();
    }
    for (const card of cards) photoGroup.add(card);
  }

  function drag(dx, dy) {
    targetY += dx * .009;
    if (mode === 'tree') targetX = clamp(targetX + dy * .007, -.55, .55);
  }

  function steer(dx) {
    targetY += dx * 5.8;
  }

  function pick(clientX, clientY) {
    const bounds = host.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(
      (clientX - bounds.left) / bounds.width * 2 - 1,
      1 - (clientY - bounds.top) / bounds.height * 2
    ), camera);
    return raycaster.intersectObjects(photoGroup.children)[0]?.object.userData.index;
  }

  function targetPhoto(previous) {
    if (mode !== 'scatter' || spread < PHOTO_FOCUS_SPREAD) return undefined;
    const width = host.clientWidth;
    const height = host.clientHeight;
    const position = new THREE.Vector3();
    const units = height / (camera.top - camera.bottom) * cloud.scale.x;
    const cards = photoGroup.children.map((mesh) => {
      mesh.getWorldPosition(position);
      const z = position.z;
      position.project(camera);
      const { index, width: cardWidth, height: cardHeight, roll } = mesh.userData;
      return { index, z, roll, x: (position.x + 1) * width / 2, y: (1 - position.y) * height / 2,
        screenWidth: cardWidth * units * mesh.scale.x, screenHeight: cardHeight * units * mesh.scale.y };
    });
    return focusTarget(cards, width, height, previous);
  }

  function setPresentation(enabled) {
    presenting = enabled;
    sky.visible = !enabled;
    floor.visible = true;
    if (!enabled) {
      introElapsed = null;
      introGreetingNotified = true;
      onIntroFrameCallback?.(null);
      onGreetingReadyCallback = null;
      onIntroFrameCallback = null;
    }
    resize();
  }

  function playIntro({ onGreetingReady, onIntroFrame } = {}) {
    onGreetingReadyCallback = onGreetingReady || null;
    onIntroFrameCallback = onIntroFrame || null;
    if (reducedMotion.matches) {
      introElapsed = null;
      introGreetingNotified = true;
      onIntroFrameCallback?.(null);
      onGreetingReadyCallback?.();
      return;
    }
    introElapsed = 0;
    introGreetingNotified = false;
    spread = 0;
    targetX = 0;
    onIntroFrameCallback?.(0);
  }

  function cancelIntro() {
    introElapsed = null;
    introGreetingNotified = true;
    onIntroFrameCallback?.(null);
    onGreetingReadyCallback = null;
    onIntroFrameCallback = null;
  }

  renderer.setAnimationLoop((frameTime) => {
    const elapsed = previousTime === undefined ? 0 : Math.min((frameTime - previousTime) / 1000, .05);
    previousTime = frameTime;
    if (document.hidden) return;
    const duration = reducedMotion.matches ? .05 : elapsed;
    const isScatter = mode === 'scatter';
    const motion = reducedMotion.matches ? 24 : isScatter ? SCATTER_RESPONSE : REGROUP_RESPONSE;
    if (!reducedMotion.matches) {
      clock += elapsed;
      if (!isScatter) targetY += elapsed * (introElapsed !== null ? .28 : .19);
      if (introElapsed !== null) {
        introElapsed += elapsed;
        if (introElapsed >= INTRO_TOTAL) {
          introElapsed = null;
        }
        onIntroFrameCallback?.(introElapsed);
      }
    }

    const intro = computeIntroProgress(introElapsed);
    if (intro.greetingReady && !introGreetingNotified) {
      introGreetingNotified = true;
      onGreetingReadyCallback?.();
    }

    spread = damp(spread, isScatter ? 1 : 0, motion, duration);
    tableau.position.x = damp(tableau.position.x, isScatter ? 0 : homeX, motion, duration);
    tableau.position.y = damp(tableau.position.y, isScatter ? 0 : homeY, motion, duration);
    cloud.scale.setScalar(COMPACT_SCALE + (cloudScale - COMPACT_SCALE) * spread);
    floor.rotation.y = clock * .16;
    floor.material.uniforms.opacity.value = (presenting ? .92 : .76) * (1 - spread * .72) * intro.floor;
    floor.material.uniforms.uFloorProgress.value = intro.floor;
    floor.material.uniforms.uIntroActive.value = intro.active ? 1 : 0;

    tree.material.uniforms.uTrunkProgress.value = intro.trunk;
    tree.material.uniforms.uTreeProgress.value = intro.tree;
    tree.material.uniforms.uIntroActive.value = intro.active ? 1 : 0;

    spiralRibbon.material.uniforms.uTreeProgress.value = intro.tree;
    spiralRibbon.material.uniforms.uIntroActive.value = intro.active ? 1 : 0;
    spiralRibbon.material.uniforms.opacity.value = (0.72 + 0.24 * intro.ribbonBoost) * (1 - spread * 0.48);

    if (intro.cometAlpha > 0.01) {
      const [cx, cy, cz] = spiralPositionAt(intro.tree);
      spiralComet.visible = true;
      spiralComet.position.set(cx, cy, cz);
      spiralComet.material.opacity = intro.cometAlpha * 0.95;
      spiralComet.scale.setScalar(1.9 + 0.65 * Math.sin(clock * 14));
    } else {
      spiralComet.visible = false;
    }

    const shimmer = starShimmer(clock);
    const starVis = intro.star;
    crown.visible = starVis > 0.01;
    starFlare.material.opacity = (shimmer * (.55 + .45 * spread) + intro.starFlash * 0.65) * starVis;
    const starSize = Math.max(0.001, crownScale(spread) * (intro.active ? intro.starScalePop : 1));
    crown.scale.setScalar(starSize);
    starFlare.scale.setScalar((2.85 + .55 * shimmer + .75 * spread + intro.starFlash * 1.6) / starSize);
    crownLights.material.uniforms.opacity.value = (.82 + .35 * spread) * starVis;
    crownDust.material.uniforms.opacity.value = (.72 + .35 * spread) * starVis;
    const turnSpeed = isScatter ? SCATTER_TURN_RESPONSE : 10;
    cloud.rotation.y = damp(cloud.rotation.y, targetY, turnSpeed, duration);
    cloud.rotation.x = damp(cloud.rotation.x, targetX, turnSpeed, duration);
    inverseRotation.copy(cloud.quaternion).invert();
    crown.quaternion.copy(inverseRotation);
    for (const field of [sky, floor, tree, spiralRibbon, crownLights, crownDust]) {
      field.material.uniforms.time.value = clock;
    }
    tree.material.uniforms.spread.value = spiralRibbon.material.uniforms.spread.value = crownLights.material.uniforms.spread.value = spread;
    crownDust.material.uniforms.spread.value = crownBurst(spread);
    for (const photo of photoGroup.children) {
      const { origin, destination, roll, heightFraction } = photo.userData;
      const photoReveal = intro.active
        ? easeOutCubic((intro.tree - (heightFraction * 0.88)) / 0.16)
        : 1;
      photo.visible = photoReveal > 0.01;
      photo.position.lerpVectors(origin, destination, spread);
      photo.position.y += Math.sin(clock * 1.1 + roll * 10) * .12 * spread;
      const depth = cardDepth.copy(photo.position).applyQuaternion(cloud.quaternion).z;
      photo.scale.setScalar(cardScale(spread, depth) * photoReveal);
      photo.quaternion.copy(inverseRotation).multiply(photoRotation.setFromAxisAngle(faceAxis, roll));
    }
    renderer.render(scene, camera);
  });

  return { setMode, setPhotos, setPresentation, playIntro, cancelIntro, drag, steer, pick, targetPhoto };
}

function createCanvasScene(host) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable.');
  host.append(canvas);

  const makeField = (amount, sample) => Array.from({ length: amount }, (_, index) => sample(index, amount));
  const sky = makeField(220, sampleSky);
  const floor = makeField(520, sampleFloor);
  const tree = makeField(3900, sampleTree);
  const ribbon = makeField(320, sampleSpiralRibbon);
  const rotation = new THREE.Euler(0, 0, 0, 'XYZ');
  const quaternion = new THREE.Quaternion();
  const point = new THREE.Vector3();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const crownLights = makeField(CROWN_BODY_POINTS, sampleCrown);
  const crownDust = makeField(CROWN_DUST_POINTS, (index) => sampleCrown(index, true));
  const flare = starFlareTexture();
  const dots = new Map(palette.map((color) => {
    const dot = document.createElement('canvas');
    dot.width = dot.height = 24;
    const ctx = dot.getContext('2d');
    const hex = color.getHexString();
    const light = ctx.createRadialGradient(12, 12, 0, 12, 12, 12);
    light.addColorStop(0, `#${hex}ff`);
    light.addColorStop(.38, `#${hex}77`);
    light.addColorStop(1, `#${hex}00`);
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, 24, 24);
    return [color, dot];
  }));

  let width = 0;
  let height = 0;
  let ratio = 1;
  let mode = 'tree';
  let presenting = false;
  let x = 0;
  let y = 0;
  let targetX = 0;
  let targetY = 0;
  let spread = 0;
  let lastFrame = 0;
  let clock = 0;
  let cards = [];
  let positionedCards = [];
  let introElapsed = null;
  let introGreetingNotified = true;
  let onGreetingReadyCallback = null;
  let onIntroFrameCallback = null;

  function resize() {
    const bounds = host.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    ratio = Math.min(devicePixelRatio, 1.5);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  new ResizeObserver(resize).observe(host);
  resize();

  function render(now) {
    requestAnimationFrame(render);
    const elapsed = Math.min((now - lastFrame) / 1000, .05);
    lastFrame = now;
    if (!width || !height || document.hidden) return;
    const still = reducedMotion.matches;
    const duration = still ? .05 : elapsed;
    if (!still) {
      clock += elapsed;
      if (mode === 'tree') targetY += elapsed * (introElapsed !== null ? .28 : .19);
      if (introElapsed !== null) {
        introElapsed += elapsed;
        if (introElapsed >= INTRO_TOTAL) introElapsed = null;
        onIntroFrameCallback?.(introElapsed);
      }
    }
    const intro = computeIntroProgress(introElapsed);
    if (intro.greetingReady && !introGreetingNotified) {
      introGreetingNotified = true;
      onGreetingReadyCallback?.();
    }

    const isScatter = mode === 'scatter';
    spread = damp(spread, isScatter ? 1 : 0, still ? 22 : isScatter ? SCATTER_RESPONSE : REGROUP_RESPONSE, duration);
    const turnSpeed = isScatter ? SCATTER_TURN_RESPONSE : 10;
    x = damp(x, targetX, turnSpeed, duration);
    y = damp(y, targetY, turnSpeed, duration);
    rotation.set(x, y, 0);
    quaternion.setFromEuler(rotation);
    const { units, offsetX, offsetY, spreadScale } = stageFraming(width, height, presenting);
    const centerX = width / 2 + offsetX * units * (1 - spread);
    const centerY = height / 2 - offsetY * units * (1 - spread);
    const scale = units * (COMPACT_SCALE + (spreadScale - COMPACT_SCALE) * spread);

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.globalCompositeOperation = 'lighter';
    context.globalAlpha = .55;
    function dot(particle, px, py, size) {
      context.drawImage(dots.get(particle.color), px - size / 2, py - size / 2, size, size);
    }
    if (!presenting) {
      for (const particle of sky) {
        dot(particle, width / 2 + particle.from[0] * units, height / 2 - particle.from[1] * units, particle.size);
      }
    }
    if (intro.floor > 0.01) {
      const radialScale = intro.active ? 0.25 + 0.75 * intro.floor : 1;
      for (const particle of floor) {
        if (intro.active && particle.reveal > intro.floor) continue;
        const [fx, fy, fz] = particle.from;
        context.globalAlpha = (presenting ? .78 : .65) * (1 - .77 * spread) * intro.floor;
        dot(particle, centerX + fx * radialScale * units, centerY - (fy * .97 * COMPACT_SCALE - fz * radialScale * .22) * units, particle.size);
      }
    }

    for (let i = 0; i < tree.length; i++) {
      const particle = tree[i];
      if (intro.active) {
        if (particle.kind === 1 && particle.reveal > intro.trunk) continue;
        if (particle.kind >= 2 && particle.reveal > intro.tree) continue;
      }
      const { from, to } = particle;
      point.set(
        from[0] + (to[0] - from[0]) * spread,
        from[1] + (to[1] - from[1]) * spread + Math.sin(i * 2.37 + clock) * spread * .12,
        from[2] + (to[2] - from[2]) * spread
      ).applyQuaternion(quaternion);
      context.globalAlpha = .64 + .28 * Math.sin(i * 5.31 + clock * 2);
      const outlineGlow = from === to ? .30 : 0;
      const size = particle.size * (1.1 + (.20 + outlineGlow) * spread);
      dot(particle, centerX + point.x * scale, centerY - point.y * scale, size);
    }
    for (let i = 0; i < ribbon.length; i++) {
      const particle = ribbon[i];
      if (intro.active && particle.reveal > intro.tree) continue;
      const { from } = particle;
      point.set(from[0], from[1], from[2]).applyQuaternion(quaternion);
      context.globalAlpha = (0.65 + 0.25 * intro.ribbonBoost) * (1 - spread * 0.45);
      dot(particle, centerX + point.x * scale, centerY - point.y * scale, particle.size * 1.15);
    }
    if (intro.cometAlpha > 0.01) {
      const [cx, cy, cz] = spiralPositionAt(intro.tree);
      point.set(cx, cy, cz).applyQuaternion(quaternion);
      const cometSize = 1.9 * scale;
      context.globalAlpha = intro.cometAlpha * 0.92;
      context.drawImage(flare, centerX + point.x * scale - cometSize / 2, centerY - point.y * scale - cometSize / 2, cometSize, cometSize);
    }

    if (intro.star > 0.01) {
      context.globalAlpha = 1;
      point.set(0, CROWN_HEIGHT, 0).applyQuaternion(quaternion);
      const starX = centerX + point.x * scale;
      const starY = centerY - point.y * scale;
      const shimmer = starShimmer(clock);
      const pop = intro.active ? intro.starScalePop : 1;
      const haloSize = (2.55 + .5 * shimmer + .75 * spread + intro.starFlash * 1.4) * scale * pop;
      const starSize = crownScale(spread) * scale * pop;
      context.globalAlpha = (shimmer * (.43 + .54 * spread) + intro.starFlash * 0.5) * intro.star;
      context.drawImage(flare, starX - haloSize / 2, starY - haloSize / 2, haloSize, haloSize);

      function drawCrown(particles, expansion, brightness, size) {
        for (const [index, particle] of particles.entries()) {
          const { from, to } = particle;
          const px = starX + (from[0] + (to[0] - from[0]) * expansion) * starSize;
          const py = starY - (from[1] + (to[1] - from[1]) * expansion) * starSize;
          const twinkle = .76 + .24 * Math.sin(index * 2.39 + clock * 2.1);
          context.globalAlpha = Math.min(1, twinkle * brightness * intro.star);
          dot(particle, px, py, particle.size * size);
        }
      }
      drawCrown(crownDust, crownBurst(spread), .65 + .35 * spread, 1.10 + .44 * spread);
      drawCrown(crownLights, 0, .74 + .40 * spread, 1.18 + .55 * spread);
    }
    context.globalCompositeOperation = 'source-over';
    context.globalAlpha = 1;

    positionedCards = cards.map((card) => {
      const photoReveal = intro.active
        ? easeOutCubic((intro.tree - card.heightFraction * 0.88) / 0.16)
        : 1;
      point.lerpVectors(card.origin, card.destination, spread);
      point.y += Math.sin(clock * 1.1 + card.roll * 10) * .12 * spread;
      point.applyQuaternion(quaternion);
      const size = cardScale(spread, point.z) * scale * photoReveal;
      return { ...card, photoReveal, x: centerX + point.x * scale, y: centerY - point.y * scale,
        z: point.z, screenWidth: card.width * size, screenHeight: card.height * size };
    }).sort((first, second) => first.z - second.z);
    for (const card of positionedCards) {
      if (card.photoReveal <= 0.01) continue;
      context.save();
      context.translate(card.x, card.y);
      context.rotate(-card.roll);
      context.drawImage(card.canvas, -card.screenWidth / 2, -card.screenHeight / 2, card.screenWidth, card.screenHeight);
      context.restore();
    }
  }
  requestAnimationFrame(render);

  return {
    setMode(next) {
      mode = next;
      targetX = 0;
      if (mode === 'scatter') {
        x = 0;
        if (introElapsed !== null) {
          introElapsed = null;
          onIntroFrameCallback?.(null);
          if (!introGreetingNotified) {
            introGreetingNotified = true;
            onGreetingReadyCallback?.();
          }
        }
      }
    },
    setPresentation(enabled) {
      presenting = enabled;
      if (!enabled) {
        introElapsed = null;
        introGreetingNotified = true;
        onIntroFrameCallback?.(null);
        onGreetingReadyCallback = null;
        onIntroFrameCallback = null;
      }
    },
    playIntro({ onGreetingReady, onIntroFrame } = {}) {
      onGreetingReadyCallback = onGreetingReady || null;
      onIntroFrameCallback = onIntroFrame || null;
      if (reducedMotion.matches) {
        introElapsed = null;
        introGreetingNotified = true;
        onIntroFrameCallback?.(null);
        onGreetingReadyCallback?.();
        return;
      }
      introElapsed = 0;
      introGreetingNotified = false;
      spread = 0;
      targetX = 0;
      onIntroFrameCallback?.(0);
    },
    cancelIntro() {
      introElapsed = null;
      introGreetingNotified = true;
      onIntroFrameCallback?.(null);
      onGreetingReadyCallback = null;
      onIntroFrameCallback = null;
    },
    setPhotos(photos) {
      cards = photos.map((photo, index) => photoCard(photo, index, photos.length));
      positionedCards = [];
    },
    drag(dx, dy) {
      targetY += dx * .009;
      if (mode === 'tree') targetX = clamp(targetX + dy * .007, -.55, .55);
    },
    steer(dx) {
      targetY += dx * 5.8;
    },
    pick(clientX, clientY) {
      const bounds = canvas.getBoundingClientRect();
      const px = clientX - bounds.left;
      const py = clientY - bounds.top;
      return positionedCards.findLast((card) => {
        const dx = px - card.x;
        const dy = py - card.y;
        const cos = Math.cos(card.roll);
        const sin = Math.sin(card.roll);
        return Math.abs(dx * cos - dy * sin) < card.screenWidth / 2 &&
          Math.abs(dx * sin + dy * cos) < card.screenHeight / 2;
      })?.index;
    },
    targetPhoto(previous) {
      if (mode !== 'scatter' || spread < PHOTO_FOCUS_SPREAD) return undefined;
      return focusTarget(positionedCards, width, height, previous);
    }
  };
}
