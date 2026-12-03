import { createNightSky } from './night-sky.js';

const TAU = Math.PI * 2;
const starColors = ['#ffffff', '#c6f6ff', '#8af5ff', '#7cffdf', '#fff0be', '#ccd8ff'];

export function createPresentationEffects(canvas, greeting) {
  const context = canvas.getContext('2d');
  if (!context) return { setPresentation() {}, playIntro() {}, setIntroElapsed() {}, cancelIntro() {}, burstGreeting() {} };

  const night = createNightSky();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const stars = Array.from({ length: 300 }, (_, i) => {
    const x = Math.random();
    const inBand = i % 3 !== 0;
    const rawY = inBand ? .10 + x * .44 + (Math.random() + Math.random() - 1) * .26 : Math.random() * .64;
    return {
      x,
      y: Math.max(.02, Math.min(.62, rawY)),
      size: .5 + Math.pow(Math.random(), 2.3) * 2.1,
      phase: Math.random() * TAU,
      color: starColors[i % starColors.length],
      inBand,
      sparkle: i % 13 === 0
    };
  });
  let presenting = false;
  let width = 0;
  let height = 0;
  let ratio = 1;
  let frame;
  let lastDraw = -Infinity;
  const skyFrameInterval = 1000 / 30;
  let sparks = [];
  let burstTime = 0;
  let introElapsed = null;

  function clamp01(value) {
    return value < 0 ? 0 : value > 1 ? 1 : value;
  }

  function smooth01(value) {
    const u = clamp01(value);
    return u * u * (3 - 2 * u);
  }

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    ratio = Math.min(devicePixelRatio || 1, 1.6);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw(performance.now());
  }
  new ResizeObserver(resize).observe(canvas);

  function draw(now) {
    const still = reducedMotion.matches;
    const time = still ? 0 : now / 1000;
    let backdropAlpha = 1;
    let floorHaloAlpha = 0;
    let snowAlpha = 1;

    if (presenting && !still && introElapsed !== null) {
      backdropAlpha = smooth01((introElapsed - 3.60) / 2.80);
      floorHaloAlpha = smooth01((introElapsed - 0.55) / 1.35) * (1 - backdropAlpha * 0.65);
      snowAlpha = smooth01((introElapsed - 0.65) / 1.35);
    }

    context.clearRect(0, 0, width, height);
    if (backdropAlpha > 0.005) {
      context.globalCompositeOperation = 'lighter';
      night.drawAurora(context, width, height, time, presenting);

      for (const star of stars) {
        const x = star.x * width;
        const y = star.y * height + Math.sin(time * .21 + star.phase) * (star.inBand ? 6 : 2.5);
        const light = .42 + .48 * (.5 + .5 * Math.sin(time * 1.9 + star.phase));
        const size = star.size;
        context.fillStyle = star.color;
        context.globalAlpha = light * .24;
        context.beginPath();
        context.arc(x, y, size * 3.1, 0, TAU);
        context.fill();
        context.globalAlpha = Math.min(1, light * 1.05);
        context.beginPath();
        context.arc(x, y, size, 0, TAU);
        context.fill();
        if (star.sparkle) {
          const ray = size * (4.1 + light * 2.4);
          context.globalAlpha = light * .72;
          context.fillRect(x - ray, y - .45, ray * 2, .9);
          context.fillRect(x - .45, y - ray, .9, ray * 2);
        }
      }

      night.drawLandscape(context, width, height, time, presenting);
    }

    // Dramatic pitch-black veil during Phase 1–3 that unveils the aurora-lake scene as the tree completes
    if (backdropAlpha < 0.995) {
      context.globalCompositeOperation = 'source-over';
      context.globalAlpha = 1 - backdropAlpha;
      context.fillStyle = '#000000';
      context.fillRect(0, 0, width, height);
    }

    // Soft circular aurora-cyan & gold base aura during Phase 2–4
    if (floorHaloAlpha > 0.005 && width && height) {
      context.save();
      context.globalCompositeOperation = 'lighter';
      const cx = width * 0.5;
      const cy = height * 0.725;
      const rx = Math.min(width, height) * (0.16 + 0.17 * floorHaloAlpha);
      const ry = rx * 0.28;
      context.translate(cx, cy);
      context.scale(1, ry / rx);
      const halo = context.createRadialGradient(0, 0, rx * 0.05, 0, 0, rx);
      halo.addColorStop(0, `rgba(255, 226, 158, ${0.30 * floorHaloAlpha})`);
      halo.addColorStop(0.45, `rgba(120, 255, 232, ${0.24 * floorHaloAlpha})`);
      halo.addColorStop(0.78, `rgba(78, 238, 255, ${0.13 * floorHaloAlpha})`);
      halo.addColorStop(1, 'rgba(78, 238, 255, 0)');
      context.fillStyle = halo;
      context.beginPath();
      context.arc(0, 0, rx, 0, TAU);
      context.fill();
      context.restore();
    }

    if (snowAlpha > 0.005) {
      context.save();
      context.globalCompositeOperation = 'lighter';
      context.globalAlpha = snowAlpha;
      night.drawSnow(context, width, height, time, presenting);
      if (backdropAlpha > 0.25) {
        context.globalAlpha = backdropAlpha;
        night.drawRain(context, width, height, time, presenting);
      }
      context.restore();
    }

    const age = (now - burstTime) / 1000;
    if (age < 1.28) {
      const travel = 1 - Math.exp(-age * 4);
      for (const spark of sparks) {
        context.globalAlpha = (1 - age / 1.28) ** 1.5 * spark.opacity;
        context.fillStyle = spark.color;
        context.beginPath();
        context.arc(spark.x + spark.dx * travel, spark.y + spark.dy * travel + 20 * age ** 2,
          spark.size, 0, TAU);
        context.fill();
      }
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'source-over';
  }

  function tick(now) {
    if (now - lastDraw >= skyFrameInterval - 1) {
      lastDraw = now;
      draw(now);
    }
    frame = requestAnimationFrame(tick);
  }

  function setPresentation(enabled) {
    presenting = enabled;
    sparks = [];
    if (!enabled) introElapsed = null;
    resize();
  }

  function playIntro() {
    introElapsed = reducedMotion.matches ? null : 0;
    draw(performance.now());
  }

  function setIntroElapsed(seconds) {
    introElapsed = reducedMotion.matches ? null : seconds;
  }

  function cancelIntro() {
    introElapsed = null;
    draw(performance.now());
  }

  resize();
  if (!reducedMotion.matches) frame = requestAnimationFrame(tick);
  reducedMotion.addEventListener('change', () => {
    cancelAnimationFrame(frame);
    draw(performance.now());
    if (!reducedMotion.matches) frame = requestAnimationFrame(tick);
  });

  function burstGreeting() {
    if (!presenting || reducedMotion.matches || !width || !height) return;
    const overlay = canvas.getBoundingClientRect();
    const mask = document.createElement('canvas');
    mask.width = Math.ceil(width);
    mask.height = Math.ceil(height);
    const ink = mask.getContext('2d', { willReadFrequently: true });
    ink.textAlign = 'center';
    ink.textBaseline = 'middle';

    for (const line of greeting.children) {
      if (line.hidden) continue;
      const bounds = line.getBoundingClientRect();
      const style = getComputedStyle(line);
      ink.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      ink.fillText(line.textContent, bounds.left + bounds.width / 2 - overlay.left,
        bounds.top + bounds.height / 2 - overlay.top, bounds.width);
    }

    const { data } = ink.getImageData(0, 0, mask.width, mask.height);
    const spacing = Math.max(4, Math.round(width / 220));
    const sparkPalette = ['#ffffff', '#9ef5ff', '#fff1b4', '#ffd066'];
    sparks = [];
    for (let y = 0; y < mask.height; y += spacing) {
      for (let x = 0; x < mask.width; x += spacing) {
        if (data[(y * mask.width + x) * 4 + 3] < 125 || Math.random() < .4) continue;
        const angle = Math.random() * TAU;
        const speed = 27 + Math.random() * Math.min(180, width * .27);
        sparks.push({
          x, y, dx: Math.cos(angle) * speed + (x - width / 2) * .33,
          dy: Math.sin(angle) * speed * .72,
          size: .68 + Math.random() * 1.55, opacity: .44 + Math.random() * .56,
          color: sparkPalette[Math.floor(Math.random() * sparkPalette.length)]
        });
      }
    }
    burstTime = performance.now();
  }

  return { setPresentation, playIntro, setIntroElapsed, cancelIntro, burstGreeting };
}
