import { useEffect, useRef, useState } from "preact/hooks";
import { useI18n } from "../../i18n";

export interface SplashScreenProps {
  onComplete: () => void;
}

type SplashPhase = "playing" | "ready" | "exiting";
type ExitKind = "skip" | "enter";

interface StarMote {
  xFrac: number;
  yFrac: number;
  radius: number;
  speed: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  palette: 0 | 1 | 2;
  alpha: number;
}

interface BrushParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  gold: boolean;
}

interface CraneSpec {
  startX: number;
  yFrac: number;
  scale: number;
  speed: number;
  flapOffset: number;
}

interface PeakAnchor {
  x: number;
  y: number;
}

const DURATION_MS = 5000;
const SKIP_EXIT_MS = 360;
const ENTER_EXIT_MS = 640;

const INSTRUMENT_CX = 180;
const INSTRUMENT_CY = 180;
const PROGRESS_RADIUS = 104;
const PROGRESS_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RADIUS;

// Four cardinal compass bearings for the outer celestial dial
const CARDINAL_BEARINGS: readonly { deg: number; label: string }[] = [
  { deg: 0, label: "北" },
  { deg: 90, label: "东" },
  { deg: 180, label: "南" },
  { deg: 270, label: "西" },
] as const;

const DIAL_TICKS = Array.from({ length: 72 }, (_, i) => i * 5);
const ASTROLABE_SECTORS = [0, 45, 90, 135, 180, 225, 270, 315] as const;
const ARMILLARY_NODES = [0, 60, 120, 180, 240, 300] as const;
const IRIS_BLADES = [0, 45, 90, 135, 180, 225, 270, 315] as const;
const IRIS_BEZEL_TICKS = Array.from({ length: 12 }, (_, i) => i * 30);

const CRANES: readonly CraneSpec[] = [
  { startX: 0.14, yFrac: 0.25, scale: 1.0, speed: 0.011, flapOffset: 0.2 },
  { startX: 0.19, yFrac: 0.29, scale: 0.74, speed: 0.0095, flapOffset: 1.6 },
  { startX: 0.24, yFrac: 0.23, scale: 0.62, speed: 0.0105, flapOffset: 2.9 },
  { startX: 0.71, yFrac: 0.22, scale: 0.68, speed: 0.0085, flapOffset: 3.7 },
  { startX: 0.76, yFrac: 0.26, scale: 0.54, speed: 0.0078, flapOffset: 5.1 },
];

// Big Dipper normalized coordinates in upper-right sky
const BIG_DIPPER: readonly { x: number; y: number; mag: number }[] = [
  { x: 0.69, y: 0.17, mag: 1.15 },
  { x: 0.74, y: 0.19, mag: 1.0 },
  { x: 0.78, y: 0.225, mag: 1.05 },
  { x: 0.815, y: 0.26, mag: 1.1 },
  { x: 0.865, y: 0.24, mag: 0.95 },
  { x: 0.885, y: 0.295, mag: 1.05 },
  { x: 0.835, y: 0.31, mag: 1.2 },
];

const DIPPER_EDGES: readonly [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
  [5, 6],
  [6, 3],
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOutCubic(t: number): number {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}

function createStarMotes(count: number): StarMote[] {
  const motes: StarMote[] = [];
  for (let i = 0; i < count; i++) {
    const s1 = Math.sin(i * 12.9898) * 43758.5453;
    const s2 = Math.sin((i + 19) * 78.233) * 24634.6345;
    const r1 = s1 - Math.floor(s1);
    const r2 = s2 - Math.floor(s2);
    motes.push({
      xFrac: r1,
      yFrac: r2,
      radius: 0.85 + (i % 4) * 0.55,
      speed: 0.015 + (i % 6) * 0.0048,
      swayAmp: 9 + (i % 5) * 4.5,
      swayFreq: 0.65 + (i % 3) * 0.35,
      phase: r1 * Math.PI * 2,
      palette: i % 5 === 0 ? 1 : i % 7 === 0 ? 2 : 0,
      alpha: 0.26 + (i % 5) * 0.11,
    });
  }
  return motes;
}

function drawMoonAndMist(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  elapsedSec: number,
  progress: number,
  px: number,
  py: number,
) {
  const reveal = easeOutCubic(progress / 0.34);
  if (reveal <= 0.01) return;

  const mx = width * 0.165 + px * 0.35;
  const my = height * 0.205 + py * 0.35;
  const moonR = Math.max(20, Math.min(width, height) * 0.042);

  ctx.save();
  ctx.globalAlpha = reveal;

  // Wide celestial moon halo
  const halo = ctx.createRadialGradient(mx, my, moonR * 0.4, mx, my, moonR * 5.2);
  halo.addColorStop(0, "rgba(218, 240, 236, 0.24)");
  halo.addColorStop(0.35, "rgba(136, 208, 202, 0.09)");
  halo.addColorStop(1, "rgba(6, 13, 18, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(mx, my, moonR * 5.2, 0, Math.PI * 2);
  ctx.fill();

  // Pale moon disc
  const disc = ctx.createRadialGradient(mx - moonR * 0.25, my - moonR * 0.25, moonR * 0.1, mx, my, moonR);
  disc.addColorStop(0, "rgba(246, 249, 245, 0.92)");
  disc.addColorStop(0.75, "rgba(214, 232, 228, 0.72)");
  disc.addColorStop(1, "rgba(176, 212, 208, 0.28)");
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(mx, my, moonR, 0, Math.PI * 2);
  ctx.fill();

  // Soft painterly cloud wisps drifting across the moon (feathered multi-lobe mist)
  const wispShift = Math.sin(elapsedSec * 0.28) * moonR * 0.48;
  for (const [ox, oy, rx, ry, a] of [
    [wispShift - moonR * 0.3, moonR * 0.26, moonR * 1.35, moonR * 0.32, 0.38],
    [wispShift + moonR * 0.45, moonR * 0.14, moonR * 1.1, moonR * 0.26, 0.26],
  ] as const) {
    const wispGrad = ctx.createRadialGradient(mx + ox, my + oy, 0, mx + ox, my + oy, rx);
    wispGrad.addColorStop(0, `rgba(9, 20, 24, ${a})`);
    wispGrad.addColorStop(0.55, `rgba(9, 20, 24, ${(a * 0.55).toFixed(2)})`);
    wispGrad.addColorStop(1, "rgba(9, 20, 24, 0)");
    ctx.save();
    ctx.translate(mx + ox, my + oy);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = wispGrad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawBigDipper(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  elapsedSec: number,
  progress: number,
  px: number,
  py: number,
) {
  const starFade = easeOutCubic((progress - 0.06) / 0.35);
  if (starFade <= 0.01) return;

  const lineProg = clamp01((progress - 0.1) / 0.44);
  const pts = BIG_DIPPER.map(s => ({
    x: s.x * width + px * 0.25,
    y: s.y * height + py * 0.25,
    mag: s.mag,
  }));

  ctx.save();
  // Progressive golden constellation lines connecting the 7 stars
  const totalEdges = DIPPER_EDGES.length;
  const edgeSpan = lineProg * totalEdges;
  ctx.lineWidth = 0.9;
  for (const [i, edge] of DIPPER_EDGES.entries()) {
    const segFrac = clamp01(edgeSpan - i);
    if (segFrac <= 0) break;
    const [aIdx, bIdx] = edge;
    const a = pts[aIdx];
    const b = pts[bIdx];
    if (!a || !b) continue;
    const ex = a.x + (b.x - a.x) * segFrac;
    const ey = a.y + (b.y - a.y) * segFrac;
    ctx.strokeStyle = `rgba(222, 196, 134, ${(0.34 * starFade).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  }

  // Twinkling Dipper stars
  for (const [i, p] of pts.entries()) {
    const twinkle = 0.7 + 0.3 * Math.sin(elapsedSec * 2.1 + i * 1.15);
    const r = 1.9 * p.mag;
    const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 4.5);
    glow.addColorStop(0, `rgba(255, 246, 222, ${(0.95 * twinkle * starFade).toFixed(3)})`);
    glow.addColorStop(0.4, `rgba(148, 226, 218, ${(0.38 * twinkle * starFade).toFixed(3)})`);
    glow.addColorStop(1, "rgba(148, 226, 218, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = `rgba(255, 250, 236, ${(0.95 * starFade).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 0.72, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawKarstMountains(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  baseY: number,
  amplitude: number,
  phaseShift: number,
  sharpness: number,
  topColor: string,
  midColor: string,
  bottomColor: string,
  reveal: number,
  px: number,
  anchorTargetFrac?: number,
): PeakAnchor {
  const riseOffset = (1 - reveal) * height * 0.11;
  ctx.save();
  ctx.globalAlpha = reveal;
  ctx.beginPath();
  ctx.moveTo(0, height);

  let anchor: PeakAnchor = { x: width * (anchorTargetFrac ?? 0.8), y: baseY };
  let bestScore = Infinity;

  const steps = Math.max(64, Math.ceil(width / 12));
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const x = u * width;
    const w = u * Math.PI * 2 + phaseShift;
    // Ink-wash karst peak silhouette synthesis
    const spire1 = Math.pow(Math.max(0, Math.sin(w * 1.4 + 0.4)), sharpness) * 0.62;
    const spire2 = Math.pow(Math.max(0, Math.cos(w * 2.55 - 0.8)), sharpness) * 0.44;
    const ridge = Math.abs(Math.sin(w * 4.3 + phaseShift)) * 0.16;
    const edgeLift = Math.pow(Math.abs(u - 0.5) * 2, 1.45) * 0.36 + 0.12;
    const h = (spire1 + spire2 + ridge) * amplitude * edgeLift;
    const y = baseY - h + riseOffset;
    ctx.lineTo(x + px * 0.35, y);

    if (anchorTargetFrac !== undefined) {
      const dist = Math.abs(u - anchorTargetFrac);
      const score = dist * 4 + y / height;
      if (dist < 0.08 && score < bestScore) {
        bestScore = score;
        anchor = { x: x + px * 0.35, y };
      }
    }
  }

  ctx.lineTo(width, height);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, baseY - amplitude, 0, height);
  grad.addColorStop(0, topColor);
  grad.addColorStop(0.55, midColor);
  grad.addColorStop(1, bottomColor);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
  return anchor;
}

function drawCliffPavilionAndPine(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  reveal: number,
  elapsedSec: number,
) {
  if (reveal <= 0.05) return;
  ctx.save();
  ctx.globalAlpha = reveal;
  ctx.translate(x, y + 2 * scale);
  ctx.scale(scale, scale);

  // Cliff foundation ledge
  ctx.fillStyle = "rgba(8, 18, 22, 0.96)";
  ctx.beginPath();
  ctx.moveTo(-24, 14);
  ctx.lineTo(-18, 0);
  ctx.lineTo(18, 0);
  ctx.lineTo(26, 14);
  ctx.closePath();
  ctx.fill();

  // Pavilion pillars
  ctx.fillStyle = "rgba(10, 22, 27, 0.96)";
  ctx.fillRect(-10, -13, 2, 13);
  ctx.fillRect(-3.5, -13, 1.6, 13);
  ctx.fillRect(2, -13, 1.6, 13);
  ctx.fillRect(8, -13, 2, 13);

  // Warm lantern inside the lookout pavilion
  const flicker = 0.72 + 0.28 * Math.sin(elapsedSec * 4.2);
  const lantern = ctx.createRadialGradient(0, -8, 0, 0, -8, 13);
  lantern.addColorStop(0, `rgba(255, 214, 128, ${(0.85 * flicker).toFixed(3)})`);
  lantern.addColorStop(0.4, `rgba(226, 168, 86, ${(0.32 * flicker).toFixed(3)})`);
  lantern.addColorStop(1, "rgba(226, 168, 86, 0)");
  ctx.fillStyle = lantern;
  ctx.beginPath();
  ctx.arc(0, -8, 13, 0, Math.PI * 2);
  ctx.fill();

  // Lower upturned eaves
  ctx.fillStyle = "rgba(7, 15, 19, 0.98)";
  ctx.beginPath();
  ctx.moveTo(-18, -12);
  ctx.quadraticCurveTo(-8, -14, 0, -18);
  ctx.quadraticCurveTo(8, -14, 18, -12);
  ctx.quadraticCurveTo(9, -11, 0, -12.5);
  ctx.quadraticCurveTo(-9, -11, -18, -12);
  ctx.fill();

  // Upper tier pavilion roof
  ctx.beginPath();
  ctx.moveTo(-12.5, -19);
  ctx.quadraticCurveTo(-5, -21, 0, -29);
  ctx.quadraticCurveTo(5, -21, 12.5, -19);
  ctx.quadraticCurveTo(6, -18, 0, -19);
  ctx.quadraticCurveTo(-6, -18, -12.5, -19);
  ctx.fill();

  // Crooked ink pine branching beside the pavilion
  ctx.strokeStyle = "rgba(9, 19, 23, 0.95)";
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-13, 1);
  ctx.quadraticCurveTo(-22, -6, -19, -15);
  ctx.quadraticCurveTo(-24, -20, -29, -19);
  ctx.stroke();

  ctx.fillStyle = "rgba(12, 27, 32, 0.92)";
  for (const [cx, cy, rx, ry] of [
    [-29, -20, 7.5, 2.8],
    [-21, -17, 6.2, 2.4],
    [-24, -23, 5.2, 2.1],
  ] as const) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, -0.15, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawCloudRibbon(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  yFrac: number,
  thickness: number,
  shift: number,
  opacity: number,
  tintViolet = false,
) {
  const centerY = height * yFrac;
  ctx.save();
  ctx.globalAlpha = opacity;
  const grad = ctx.createLinearGradient(0, centerY - thickness, 0, centerY + thickness);
  grad.addColorStop(0, "rgba(182, 224, 218, 0)");
  grad.addColorStop(0.45, tintViolet ? "rgba(184, 174, 228, 0.18)" : "rgba(186, 228, 222, 0.22)");
  grad.addColorStop(0.68, "rgba(218, 234, 230, 0.12)");
  grad.addColorStop(1, "rgba(182, 224, 218, 0)");

  ctx.beginPath();
  const steps = 42;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const x = u * width;
    const wave =
      Math.sin(u * Math.PI * 2.5 + shift) * thickness * 0.36 +
      Math.cos(u * Math.PI * 4.3 - shift * 0.7) * thickness * 0.18;
    const y = centerY - thickness * 0.46 + wave;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let i = steps; i >= 0; i--) {
    const u = i / steps;
    const x = u * width;
    const wave =
      Math.sin(u * Math.PI * 2.2 + shift + 1.1) * thickness * 0.28 +
      Math.cos(u * Math.PI * 3.8 - shift * 0.6) * thickness * 0.14;
    ctx.lineTo(x, centerY + thickness * 0.52 + wave);
  }
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

function drawCrane(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, flap: number, alpha: number) {
  const wingLift = Math.sin(flap) * 4.5 * scale;
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = `rgba(226, 240, 236, ${alpha.toFixed(3)})`;
  ctx.lineWidth = Math.max(1, 1.35 * scale);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-14 * scale, -wingLift);
  ctx.quadraticCurveTo(-6 * scale, -7 * scale - wingLift * 0.35, 0, 0);
  ctx.quadraticCurveTo(6 * scale, -7 * scale - wingLift * 0.35, 14 * scale, -wingLift);
  ctx.stroke();
  ctx.restore();
}

function drawMeteorStreak(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  elapsedSec: number,
  progress: number,
) {
  if (progress < 0.22) return;
  const period = 2.15;
  const local = (elapsedSec - 0.6) % period;
  if (local < 0 || local > 0.78) return;
  const cycle = Math.floor((elapsedSec - 0.6) / period);
  const t = local / 0.78;
  const fromLeft = cycle % 2 === 0;
  const startX = fromLeft ? width * 0.12 : width * 0.88;
  const endX = fromLeft ? width * 0.62 : width * 0.34;
  const startY = height * (0.14 + (cycle % 3) * 0.06);
  const endY = startY + height * 0.12;

  const headX = startX + (endX - startX) * easeOutCubic(t);
  const headY = startY + (endY - startY) * easeOutCubic(t);
  const tailFrac = Math.max(0, t - 0.26);
  const tailX = startX + (endX - startX) * easeOutCubic(tailFrac);
  const tailY = startY + (endY - startY) * easeOutCubic(tailFrac);

  const alpha = Math.sin(t * Math.PI) * 0.65;
  const grad = ctx.createLinearGradient(tailX, tailY, headX, headY);
  grad.addColorStop(0, "rgba(124, 212, 204, 0)");
  grad.addColorStop(0.65, `rgba(148, 228, 218, ${(alpha * 0.6).toFixed(3)})`);
  grad.addColorStop(1, `rgba(244, 226, 174, ${alpha.toFixed(3)})`);

  ctx.save();
  ctx.strokeStyle = grad;
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(tailX, tailY);
  ctx.lineTo(headX, headY);
  ctx.stroke();

  ctx.fillStyle = `rgba(255, 248, 224, ${alpha.toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(headX, headY, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawOrbitingStarRibbons(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  elapsedSec: number,
  reveal: number,
) {
  if (reveal <= 0.05) return;
  const trails = [
    { speed: 0.72, phase: 0, tilt: -0.28, color: "124, 212, 204" },
    { speed: 0.72, phase: Math.PI, tilt: 0.28, color: "222, 192, 126" },
  ] as const;

  ctx.save();
  for (const trail of trails) {
    const segs = 26;
    for (let i = 0; i < segs; i++) {
      const f0 = i / segs;
      const f1 = (i + 1) / segs;
      const a0 = elapsedSec * trail.speed + trail.phase - (1 - f0) * 1.65;
      const a1 = elapsedSec * trail.speed + trail.phase - (1 - f1) * 1.65;
      const cosT = Math.cos(trail.tilt);
      const sinT = Math.sin(trail.tilt);

      const lx0 = Math.cos(a0) * rx;
      const ly0 = Math.sin(a0) * ry;
      const lx1 = Math.cos(a1) * rx;
      const ly1 = Math.sin(a1) * ry;

      const x0 = cx + lx0 * cosT - ly0 * sinT;
      const y0 = cy + lx0 * sinT + ly0 * cosT;
      const x1 = cx + lx1 * cosT - ly1 * sinT;
      const y1 = cy + lx1 * sinT + ly1 * cosT;

      const alpha = f1 * f1 * 0.42 * reveal;
      ctx.strokeStyle = `rgba(${trail.color}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 0.8 + f1 * 1.8;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawInkSkyScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  elapsedSec: number,
  progress: number,
  phase: SplashPhase,
  readyAtSec: number | null,
  exitProgress: number,
  motes: readonly StarMote[],
  brushParticles: BrushParticle[],
  pointerFrac: { x: number; y: number },
  dtSec: number,
) {
  const px = (pointerFrac.x - 0.5) * 18;
  const py = (pointerFrac.y - 0.5) * 12;

  // 1. Deep Celadon-Ink Night Sky
  const skyGrad = ctx.createRadialGradient(
    width * 0.5,
    height * 0.34,
    Math.min(width, height) * 0.04,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.82,
  );
  skyGrad.addColorStop(0, "#12272c");
  skyGrad.addColorStop(0.45, "#0a161c");
  skyGrad.addColorStop(1, "#04090c");
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, width, height);

  // Eastern dusk-violet atmospheric glow
  const violetReveal = easeOutCubic(clamp01((progress - 0.12) / 0.5));
  const eastGlow = ctx.createRadialGradient(
    width * 0.88,
    height * 0.38,
    0,
    width * 0.82,
    height * 0.42,
    Math.max(width, height) * 0.55,
  );
  eastGlow.addColorStop(0, `rgba(148, 108, 210, ${(0.17 * violetReveal).toFixed(3)})`);
  eastGlow.addColorStop(0.55, `rgba(104, 86, 168, ${(0.07 * violetReveal).toFixed(3)})`);
  eastGlow.addColorStop(1, "rgba(10, 22, 28, 0)");
  ctx.fillStyle = eastGlow;
  ctx.fillRect(0, 0, width, height);

  // Center armillary ambient celadon-gold zenith
  const centerY = height * (width < 640 ? 0.34 : 0.37);
  const zenithReveal = easeOutCubic(progress / 0.3);
  const haloGrad = ctx.createRadialGradient(
    width * 0.5,
    centerY,
    0,
    width * 0.5,
    centerY,
    Math.min(width, height) * 0.42,
  );
  haloGrad.addColorStop(0, `rgba(124, 212, 204, ${(0.17 * zenithReveal).toFixed(3)})`);
  haloGrad.addColorStop(0.45, `rgba(216, 191, 130, ${(0.07 * zenithReveal).toFixed(3)})`);
  haloGrad.addColorStop(1, "rgba(10, 23, 28, 0)");
  ctx.fillStyle = haloGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Moon + Big Dipper + Distant Starlight Streaks
  drawMoonAndMist(ctx, width, height, elapsedSec, progress, px, py);
  drawBigDipper(ctx, width, height, elapsedSec, progress, px, py);
  drawMeteorStreak(ctx, width, height, elapsedSec, progress);

  // 3. Calibration Pulse Waves (0s, 1.8s, 3.4s, and 5.0s ready)
  for (const [triggerSec, colorRgb, maxRFrac] of [
    [0, "124, 212, 204", 0.36],
    [1.8, "176, 152, 226", 0.32],
    [3.4, "216, 191, 130", 0.38],
  ] as const) {
    const dt = elapsedSec - triggerSec;
    if (dt >= 0 && dt < 2.0) {
      const k = dt / 2.0;
      const r = Math.min(width, height) * (0.07 + easeOutCubic(k) * maxRFrac);
      const a = (1 - k) * 0.24;
      ctx.save();
      ctx.beginPath();
      ctx.arc(width * 0.5, centerY, r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${colorRgb}, ${a.toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }
  }

  if (readyAtSec !== null) {
    const dt = elapsedSec - readyAtSec;
    if (dt >= 0 && dt < 2.4) {
      const k = dt / 2.4;
      const r = Math.min(width, height) * (0.12 + easeOutCubic(k) * 0.48);
      const a = (1 - k) * 0.38;
      ctx.save();
      ctx.beginPath();
      ctx.arc(width * 0.5, centerY, r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(222, 196, 134, ${a.toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4. Ink-Wash Karst Peaks & Layered Cloud Sea
  const farReveal = easeOutCubic(progress / 0.32);
  const midReveal = easeOutCubic((progress - 0.08) / 0.36);
  const nearReveal = easeOutCubic((progress - 0.16) / 0.38);

  const leftPeak = drawKarstMountains(
    ctx,
    width,
    height,
    height * 0.72,
    height * 0.34,
    0.9,
    2.4,
    "rgba(36, 70, 74, 0.64)",
    "rgba(16, 34, 40, 0.48)",
    "rgba(7, 15, 19, 0.25)",
    farReveal,
    px * 0.4,
    0.16,
  );

  // Faint misty waterfall streak descending from distant left peak
  if (farReveal > 0.35) {
    const wfGrad = ctx.createLinearGradient(leftPeak.x, leftPeak.y + 8, leftPeak.x, leftPeak.y + 68);
    wfGrad.addColorStop(0, `rgba(186, 228, 224, ${(0.22 * farReveal).toFixed(3)})`);
    wfGrad.addColorStop(1, "rgba(186, 228, 224, 0)");
    ctx.strokeStyle = wfGrad;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(leftPeak.x + 2, leftPeak.y + 12);
    ctx.lineTo(leftPeak.x + 1, leftPeak.y + 66);
    ctx.stroke();
  }

  drawCloudRibbon(ctx, width, height, 0.68, height * 0.08, elapsedSec * 0.17, 0.56 * farReveal, true);

  const rightSpire = drawKarstMountains(
    ctx,
    width,
    height,
    height * 0.8,
    height * 0.3,
    2.6,
    2.8,
    "rgba(20, 44, 49, 0.86)",
    "rgba(10, 22, 27, 0.74)",
    "rgba(5, 11, 14, 0.65)",
    midReveal,
    px * 0.68,
    0.83,
  );

  // Cliffside Scenic Pavilion & Crooked Pine perched on the right peak
  drawCliffPavilionAndPine(ctx, rightSpire.x, rightSpire.y, width < 640 ? 0.68 : 0.94, midReveal, elapsedSec);

  drawCloudRibbon(ctx, width, height, 0.77, height * 0.092, -elapsedSec * 0.22 + 1.5, 0.66 * midReveal);

  drawKarstMountains(
    ctx,
    width,
    height,
    height * 0.9,
    height * 0.16,
    4.3,
    2.2,
    "rgba(10, 22, 27, 0.94)",
    "rgba(6, 13, 17, 0.97)",
    "rgba(4, 9, 12, 0.99)",
    nearReveal,
    px,
  );

  drawCloudRibbon(ctx, width, height, 0.86, height * 0.08, elapsedSec * 0.26 + 3.2, 0.48 * nearReveal);

  // 5. Flock of 5 Ink-White Cranes
  const craneFade = easeOutCubic((progress - 0.22) / 0.34);
  if (craneFade > 0.01) {
    for (const crane of CRANES) {
      const cx = (((crane.startX + elapsedSec * crane.speed) % 1.24) - 0.12) * width;
      const cy = height * crane.yFrac + Math.sin(elapsedSec * 0.65 + crane.flapOffset) * 6.5;
      drawCrane(ctx, cx, cy, crane.scale, elapsedSec * 2.5 + crane.flapOffset, 0.38 * craneFade);
    }
  }

  // 6. Twin Orbiting Starlight Ribbons around central armillary
  const orbitRx = Math.min(width, height) * (width < 640 ? 0.36 : 0.25);
  const orbitRy = orbitRx * 0.42;
  drawOrbitingStarRibbons(
    ctx,
    width * 0.5,
    centerY,
    orbitRx,
    orbitRy,
    elapsedSec,
    easeOutCubic(progress / 0.4) * (1 - exitProgress),
  );

  // 7. 64 Rising Starlight Dust Motes
  const moteFade = easeOutCubic(progress / 0.25);
  const scatter = phase === "exiting" ? 1 + exitProgress * 1.45 : 1;
  for (const mote of motes) {
    const yLoop = (mote.yFrac - elapsedSec * mote.speed) % 1;
    const normY = yLoop < 0 ? yLoop + 1 : yLoop;
    const baseX = mote.xFrac * width;
    const sway = Math.sin(elapsedSec * mote.swayFreq + mote.phase) * mote.swayAmp;
    const x = width * 0.5 + (baseX + sway - width * 0.5) * scatter + px * 0.2;
    const y = normY * height;
    const pulse = 0.55 + 0.45 * Math.sin(elapsedSec * 1.6 + mote.phase);
    const alpha = mote.alpha * pulse * moteFade * (1 - exitProgress);
    if (alpha <= 0.01) continue;

    ctx.beginPath();
    ctx.arc(x, y, mote.radius, 0, Math.PI * 2);
    ctx.fillStyle =
      mote.palette === 1
        ? `rgba(226, 198, 134, ${alpha.toFixed(3)})`
        : mote.palette === 2
          ? `rgba(182, 152, 232, ${(alpha * 0.85).toFixed(3)})`
          : `rgba(148, 224, 216, ${alpha.toFixed(3)})`;
    ctx.fill();
  }

  // 8. Interactive Pointer Ink-Starlight Trail
  for (let i = brushParticles.length - 1; i >= 0; i--) {
    const p = brushParticles[i];
    if (!p) continue;
    p.life += dtSec;
    if (p.life >= p.maxLife) {
      brushParticles.splice(i, 1);
      continue;
    }
    p.x += p.vx * dtSec;
    p.y += p.vy * dtSec;
    const ratio = 1 - p.life / p.maxLife;
    const alpha = ratio * ratio * 0.65 * (1 - exitProgress);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * ratio, 0, Math.PI * 2);
    ctx.fillStyle = p.gold ? `rgba(228, 200, 136, ${alpha.toFixed(3)})` : `rgba(136, 222, 214, ${alpha.toFixed(3)})`;
    ctx.fill();
  }
}

function renderOctagonPoints(radius: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = ((i * 45 + 22.5) * Math.PI) / 180;
    pts.push(
      `${(INSTRUMENT_CX + radius * Math.cos(angle)).toFixed(2)},${(INSTRUMENT_CY + radius * Math.sin(angle)).toFixed(2)}`,
    );
  }
  return pts.join(" ");
}

const ASTROLABE_OCTAGON_OUTER = renderOctagonPoints(140);
const ASTROLABE_OCTAGON_INNER = renderOctagonPoints(114);

export function SplashScreen({ onComplete }: SplashScreenProps) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<SplashPhase>("playing");
  const [exitKind, setExitKind] = useState<ExitKind>("enter");
  const [progress, setProgress] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<SplashPhase>("playing");
  const readyAtSecRef = useRef<number | null>(null);
  const exitStartRef = useRef<number | null>(null);
  const exitKindRef = useRef<ExitKind>("enter");
  const motesRef = useRef<StarMote[]>(createStarMotes(64));
  const brushRef = useRef<BrushParticle[]>([]);
  const pointerFracRef = useRef({ x: 0.5, y: 0.5 });

  const dismiss = (kind: ExitKind) => {
    if (phaseRef.current === "exiting") return;
    phaseRef.current = "exiting";
    exitKindRef.current = kind;
    exitStartRef.current = performance.now();
    setExitKind(kind);
    setPhase("exiting");
  };

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (phase !== "exiting") return;
    const delay = exitKind === "skip" ? SKIP_EXIT_MS : ENTER_EXIT_MS;
    const timer = window.setTimeout(onComplete, delay);
    return () => window.clearTimeout(timer);
  }, [phase, exitKind, onComplete]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss("skip");
        return;
      }
      if (event.key === "Enter" && phaseRef.current === "ready" && document.activeElement?.id !== "splash-skip") {
        event.preventDefault();
        dismiss("enter");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = window.innerWidth;
    let height = window.innerHeight;

    const syncCanvasSize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (reducedMotion) return;
      pointerFracRef.current = {
        x: clamp01(event.clientX / Math.max(1, width)),
        y: clamp01(event.clientY / Math.max(1, height)),
      };
      if (brushRef.current.length < 70) {
        brushRef.current.push({
          x: event.clientX,
          y: event.clientY,
          vx: (Math.random() - 0.5) * 14,
          vy: -12 - Math.random() * 18,
          life: 0,
          maxLife: 0.75 + Math.random() * 0.35,
          size: 2.2 + Math.random() * 1.8,
          gold: brushRef.current.length % 3 === 0,
        });
      }
    };

    syncCanvasSize();
    window.addEventListener("resize", syncCanvasSize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    const startMs = performance.now();
    let prevMs = startMs;
    let rafId = 0;

    // Fallback guarantee so completion never stalls if rAF is throttled
    const readyTimer = window.setTimeout(() => {
      if (phaseRef.current === "playing") {
        phaseRef.current = "ready";
        readyAtSecRef.current = DURATION_MS / 1000;
        setProgress(1);
        setPhase("ready");
      }
    }, DURATION_MS + 60);

    const tick = (now: number) => {
      const elapsedMs = now - startMs;
      const dtSec = Math.min(0.05, Math.max(0.001, (now - prevMs) / 1000));
      prevMs = now;

      const rawProgress = clamp01(elapsedMs / DURATION_MS);

      if (phaseRef.current === "playing") {
        setProgress(rawProgress);
        if (rawProgress >= 1) {
          phaseRef.current = "ready";
          readyAtSecRef.current = elapsedMs / 1000;
          setPhase("ready");
        }
      }

      const exitDuration = exitKindRef.current === "skip" ? SKIP_EXIT_MS : ENTER_EXIT_MS;
      const exitProg =
        phaseRef.current === "exiting" && exitStartRef.current !== null
          ? clamp01((now - exitStartRef.current) / exitDuration)
          : 0;

      drawInkSkyScene(
        ctx,
        width,
        height,
        reducedMotion ? DURATION_MS / 1000 : elapsedMs / 1000,
        reducedMotion ? 1 : rawProgress,
        phaseRef.current,
        readyAtSecRef.current,
        exitProg,
        motesRef.current,
        brushRef.current,
        pointerFracRef.current,
        dtSec,
      );

      if (!reducedMotion || phaseRef.current === "playing") {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(readyTimer);
      window.removeEventListener("resize", syncCanvasSize);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, []);

  const stageIdx =
    phase === "ready" || (phase === "exiting" && exitKind === "enter")
      ? 5
      : progress < 0.25
        ? 1
        : progress < 0.52
          ? 2
          : progress < 0.8
            ? 3
            : 4;

  const realmKey = stageIdx === 5 ? "splash.realmReady" : `splash.realm${stageIdx}`;
  const stageKey = stageIdx === 5 ? "splash.readyHint" : `splash.stage${stageIdx}`;

  const remainingSeconds = Math.max(1, Math.ceil((1 - progress) * (DURATION_MS / 1000)));
  const percent = Math.round(progress * 100);
  const strokeOffset = PROGRESS_CIRCUMFERENCE * (1 - progress);
  const starAngleRad = progress * Math.PI * 2 - Math.PI / 2;
  const starX = INSTRUMENT_CX + PROGRESS_RADIUS * Math.cos(starAngleRad);
  const starY = INSTRUMENT_CY + PROGRESS_RADIUS * Math.sin(starAngleRad);
  const emblemReveal = easeOutCubic(clamp01((progress - 0.05) / 0.42));
  const titleVisible = progress >= 0.2 || phase !== "playing";
  const sealVisible = progress >= 0.38 || phase !== "playing";
  const rightCoupletVisible = progress >= 0.18 || phase !== "playing";
  const leftCoupletVisible = progress >= 0.34 || phase !== "playing";

  const isEnterExit = phase === "exiting" && exitKind === "enter";
  const exitContainerStyles =
    phase === "exiting"
      ? exitKind === "skip"
        ? "opacity-0 duration-300"
        : "opacity-0 duration-[620ms]"
      : "opacity-100 duration-300";

  return (
    <div
      id="splash-screen"
      role="dialog"
      aria-modal="true"
      aria-label={t("splash.title")}
      data-splash-phase={phase}
      class={`fixed inset-0 z-[100] overflow-hidden select-none bg-[#04090c] text-[#e7ece8] transition-opacity ease-out ${exitContainerStyles}`}
    >
      {/* Full-viewport living ink-wash landscape & night sky canvas */}
      <canvas ref={canvasRef} class="absolute inset-0 w-full h-full pointer-events-none" />

      {/* Subtle Xuan-paper grain texture */}
      <svg aria-hidden="true" class="absolute inset-0 w-full h-full pointer-events-none opacity-[0.035]">
        <filter id="splash-xuan-grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="3" stitchTiles="stitch" />
        </filter>
        <rect width="100%" height="100%" filter="url(#splash-xuan-grain)" />
      </svg>

      {/* Top-right Skip button (Jade-ink scroll tag with golden corner ticks) */}
      <button
        id="splash-skip"
        type="button"
        onClick={() => dismiss("skip")}
        class="fixed top-5 right-5 sm:top-7 sm:right-8 z-20 inline-flex items-center gap-2 h-9 px-4 rounded-sm border border-[#d8bf82]/35 bg-[#071318]/72 backdrop-blur-md text-xs sm:text-sm tracking-[0.16em] text-[#e7ece8]/90 hover:text-[#fff8e6] hover:border-[#d8bf82]/75 hover:bg-[#0d2027]/85 transition-colors cursor-pointer shadow-[0_0_20px_rgba(4,9,12,0.55)]"
      >
        <span aria-hidden="true" class="w-1 h-1 rotate-45 bg-[#d8bf82]/75" />
        <span>{t("splash.skip")}</span>
        {phase === "playing" && <span class="tabular-nums text-[11px] text-[#7cd4cc]/90">{remainingSeconds}s</span>}
      </button>

      {/* Vertical Classical Couplets (flanking left & right on md+ viewports) */}
      <aside
        aria-hidden="true"
        class={`fixed left-7 lg:left-14 top-1/2 -translate-y-1/2 z-10 hidden md:flex flex-col items-center gap-3 pointer-events-none transition-all duration-[600ms] ${
          isEnterExit ? "-translate-x-10 opacity-0" : leftCoupletVisible ? "splash-couplet-reveal" : "opacity-0"
        }`}
      >
        <span class="w-1.5 h-1.5 rotate-45 border border-[#d8bf82]/65" />
        <div class="w-px h-8 bg-gradient-to-b from-[#d8bf82]/55 to-transparent" />
        <div class="flex items-start gap-2.5">
          <span
            class="splash-calligraphy text-xs tracking-[0.35em] text-[#8fd4cc]/65 pt-4"
            style={{ writingMode: "vertical-rl" }}
          >
            {t("splash.coupletLeftSub")}
          </span>
          <span
            class="splash-calligraphy text-base lg:text-lg tracking-[0.32em] text-[#e8dfd0]/78 drop-shadow-[0_0_12px_rgba(124,212,204,0.2)]"
            style={{ writingMode: "vertical-rl" }}
          >
            {t("splash.coupletLeft")}
          </span>
        </div>
        <div class="w-px h-8 bg-gradient-to-t from-[#d8bf82]/55 to-transparent" />
        <span class="w-1.5 h-1.5 rotate-45 border border-[#d8bf82]/65" />
      </aside>

      <aside
        aria-hidden="true"
        class={`fixed right-7 lg:right-14 top-1/2 -translate-y-1/2 z-10 hidden md:flex flex-col items-center gap-3 pointer-events-none transition-all duration-[600ms] ${
          isEnterExit ? "translate-x-10 opacity-0" : rightCoupletVisible ? "splash-couplet-reveal" : "opacity-0"
        }`}
      >
        <span class="w-1.5 h-1.5 rotate-45 border border-[#d8bf82]/65" />
        <div class="w-px h-8 bg-gradient-to-b from-[#d8bf82]/55 to-transparent" />
        <div class="flex items-start gap-2.5">
          <span
            class="splash-calligraphy text-base lg:text-lg tracking-[0.32em] text-[#e8dfd0]/78 drop-shadow-[0_0_12px_rgba(216,191,130,0.22)]"
            style={{ writingMode: "vertical-rl" }}
          >
            {t("splash.coupletRight")}
          </span>
          <span
            class="splash-calligraphy text-xs tracking-[0.35em] text-[#d8bf82]/65 pt-4"
            style={{ writingMode: "vertical-rl" }}
          >
            {t("splash.coupletRightSub")}
          </span>
        </div>
        <div class="w-px h-8 bg-gradient-to-t from-[#d8bf82]/55 to-transparent" />
        <span class="w-1.5 h-1.5 rotate-45 border border-[#d8bf82]/65" />
      </aside>

      {/* Centerpiece: Classical Armillary & Iris Aperture + Calligraphy Title + Enter Plaque */}
      <div class="relative z-10 h-full w-full flex flex-col items-center justify-center px-5 py-10 text-center">
        {/* Multi-Layered Classical Armillary Sphere & Iris Optical Core */}
        <div
          class={`relative w-[228px] h-[228px] sm:w-[292px] sm:h-[292px] flex items-center justify-center transition-all ease-out ${
            isEnterExit ? "scale-[1.36] rotate-12 opacity-0 duration-[620ms]" : "duration-700"
          }`}
          style={
            isEnterExit
              ? undefined
              : {
                  opacity: emblemReveal,
                  transform: `scale(${(0.88 + 0.12 * emblemReveal).toFixed(3)})`,
                }
          }
        >
          {/* Ambient radial celadon-gold halo */}
          <div
            class={`absolute inset-6 rounded-full bg-[radial-gradient(circle,rgba(124,212,204,0.24)_0%,rgba(216,191,130,0.1)_46%,rgba(148,108,210,0.06)_68%,transparent_80%)] blur-xl pointer-events-none ${
              phase === "ready" ? "splash-breathe" : ""
            }`}
          />

          <svg viewBox="0 0 360 360" class="w-full h-full overflow-visible" aria-hidden="true">
            <defs>
              <linearGradient id="splash-celestial-ring" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#7cd4cc" />
                <stop offset="45%" stop-color="#e2c686" />
                <stop offset="78%" stop-color="#b49ae2" />
                <stop offset="100%" stop-color="#7cd4cc" />
              </linearGradient>
              <linearGradient id="splash-iris-blade" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#8de2da" stop-opacity="0.34" />
                <stop offset="55%" stop-color="#204a52" stop-opacity="0.58" />
                <stop offset="100%" stop-color="#0b1e24" stop-opacity="0.86" />
              </linearGradient>
              <radialGradient id="splash-iris-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#9fe8df" stop-opacity="0.36" />
                <stop offset="58%" stop-color="#4da6a0" stop-opacity="0.12" />
                <stop offset="100%" stop-color="#060f14" stop-opacity="0" />
              </radialGradient>
              <radialGradient id="splash-pupil-core" cx="45%" cy="42%" r="55%">
                <stop offset="0%" stop-color="#fff9e8" />
                <stop offset="42%" stop-color="#a2eae2" />
                <stop offset="82%" stop-color="#2d7a7e" stop-opacity="0.72" />
                <stop offset="100%" stop-color="#09171c" stop-opacity="0" />
              </radialGradient>
              <clipPath id="splash-iris-clip">
                <circle cx={INSTRUMENT_CX} cy={INSTRUMENT_CY} r="44" />
              </clipPath>
            </defs>

            {/* Layer 1: Outer 360-Degree Celestial Azimuth Dial & Cardinal Bearings (clockwise 88s) */}
            <g class="splash-dial-spin origin-[180px_180px]">
              <circle
                cx={INSTRUMENT_CX}
                cy={INSTRUMENT_CY}
                r="168"
                fill="none"
                stroke="rgba(216, 191, 130, 0.24)"
                stroke-width="0.8"
              />
              <circle
                cx={INSTRUMENT_CX}
                cy={INSTRUMENT_CY}
                r="146"
                fill="none"
                stroke="rgba(124, 212, 204, 0.16)"
                stroke-width="0.7"
                stroke-dasharray="2 5"
              />
              {DIAL_TICKS.map(deg => {
                const isMajor = deg % 30 === 0;
                const isMedium = deg % 15 === 0 && !isMajor;
                const y2 = isMajor ? 19 : isMedium ? 16.5 : 14.8;
                return (
                  <g key={deg} transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}>
                    <line
                      x1={INSTRUMENT_CX}
                      y1="12"
                      x2={INSTRUMENT_CX}
                      y2={y2}
                      stroke={isMajor ? "rgba(226, 202, 144, 0.56)" : "rgba(182, 224, 218, 0.24)"}
                      stroke-width={isMajor ? "0.95" : "0.6"}
                    />
                    {isMajor && deg % 90 !== 0 && (
                      <polygon
                        points={`${INSTRUMENT_CX},22.5 ${INSTRUMENT_CX + 2.2},25 ${INSTRUMENT_CX},27.5 ${INSTRUMENT_CX - 2.2},25`}
                        fill="rgba(226, 202, 144, 0.52)"
                      />
                    )}
                  </g>
                );
              })}
              {CARDINAL_BEARINGS.map(({ deg, label }) => (
                <g key={label} transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}>
                  <text
                    x={INSTRUMENT_CX}
                    y="25.5"
                    text-anchor="middle"
                    dominant-baseline="middle"
                    fill="rgba(226, 206, 156, 0.78)"
                    font-size="10.5"
                    class="splash-calligraphy"
                  >
                    {label}
                  </text>
                </g>
              ))}
            </g>

            {/* Layer 2: Octagonal Astrolabe Frame & Vernier Sighting Markers (counter-clockwise 58s) */}
            <g class="splash-astrolabe-spin origin-[180px_180px]">
              <polygon
                points={ASTROLABE_OCTAGON_OUTER}
                fill="none"
                stroke="rgba(216, 191, 130, 0.3)"
                stroke-width="0.9"
              />
              <polygon
                points={ASTROLABE_OCTAGON_INNER}
                fill="none"
                stroke="rgba(124, 212, 204, 0.22)"
                stroke-width="0.75"
              />
              {ASTROLABE_SECTORS.map(deg => (
                <g key={deg} transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}>
                  {/* Equatorial sighting spoke */}
                  <line
                    x1={INSTRUMENT_CX}
                    y1="40"
                    x2={INSTRUMENT_CX}
                    y2="67"
                    stroke="rgba(216, 191, 130, 0.18)"
                    stroke-width="0.65"
                  />
                  {/* Vernier sighting arc & calibration pips */}
                  <path
                    d={`M${INSTRUMENT_CX - 10} 53 A127 127 0 0 1 ${INSTRUMENT_CX + 10} 53`}
                    fill="none"
                    stroke="rgba(148, 226, 218, 0.45)"
                    stroke-width="0.9"
                    stroke-linecap="round"
                  />
                  <circle
                    cx={INSTRUMENT_CX}
                    cy="53"
                    r="2.4"
                    fill="rgba(7, 17, 22, 0.9)"
                    stroke="rgba(226, 202, 144, 0.85)"
                    stroke-width="0.95"
                  />
                  <circle cx={INSTRUMENT_CX - 11} cy="53.6" r="1.15" fill="rgba(148, 226, 218, 0.62)" />
                  <circle cx={INSTRUMENT_CX + 11} cy="53.6" r="1.15" fill="rgba(148, 226, 218, 0.62)" />
                  <line
                    x1={INSTRUMENT_CX}
                    y1="59"
                    x2={INSTRUMENT_CX}
                    y2="65"
                    stroke="rgba(226, 202, 144, 0.62)"
                    stroke-width="1"
                    stroke-linecap="round"
                  />
                </g>
              ))}
            </g>

            {/* Layer 3: 5-Second Celestial Calibration Progress Ring */}
            <circle
              cx={INSTRUMENT_CX}
              cy={INSTRUMENT_CY}
              r={PROGRESS_RADIUS}
              fill="none"
              stroke="rgba(231, 236, 232, 0.08)"
              stroke-width="1.6"
            />
            <circle
              cx={INSTRUMENT_CX}
              cy={INSTRUMENT_CY}
              r={PROGRESS_RADIUS}
              fill="none"
              stroke="url(#splash-celestial-ring)"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-dasharray={PROGRESS_CIRCUMFERENCE}
              stroke-dashoffset={strokeOffset}
              transform={`rotate(-90 ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}
            />
            {phase === "playing" && progress > 0.01 && (
              <g>
                <circle cx={starX} cy={starY} r="6.5" fill="rgba(124, 212, 204, 0.32)" />
                <circle cx={starX} cy={starY} r="2.6" fill="#fff6de" />
              </g>
            )}

            {/* Layer 4: Armillary Ecliptic & Meridian Rings (clockwise 40s) */}
            <g class="splash-armillary-spin origin-[180px_180px]">
              <circle
                cx={INSTRUMENT_CX}
                cy={INSTRUMENT_CY}
                r="88"
                fill="none"
                stroke="rgba(124, 212, 204, 0.24)"
                stroke-width="0.8"
                stroke-dasharray="4 6"
              />
              {/* Tilted ecliptic & meridian orbital rings */}
              <ellipse
                cx={INSTRUMENT_CX}
                cy={INSTRUMENT_CY}
                rx="85"
                ry="34"
                fill="none"
                stroke={`rgba(216, 191, 130, ${(0.22 + progress * 0.24).toFixed(3)})`}
                stroke-width="0.95"
                transform={`rotate(36 ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}
              />
              <ellipse
                cx={INSTRUMENT_CX}
                cy={INSTRUMENT_CY}
                rx="85"
                ry="34"
                fill="none"
                stroke={`rgba(124, 212, 204, ${(0.22 + progress * 0.24).toFixed(3)})`}
                stroke-width="0.95"
                transform={`rotate(-36 ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}
              />
              {/* Six astronomical nodal stations */}
              {ARMILLARY_NODES.map((deg, idx) => (
                <g key={deg} transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}>
                  <circle
                    cx={INSTRUMENT_CX}
                    cy="92"
                    r="4.2"
                    fill="rgba(7, 17, 22, 0.9)"
                    stroke={idx % 2 === 0 ? "rgba(226, 202, 144, 0.72)" : "rgba(124, 212, 204, 0.68)"}
                    stroke-width="0.85"
                  />
                  <circle cx={INSTRUMENT_CX} cy="92" r="1.4" fill={idx % 2 === 0 ? "#f4e2ae" : "#9fe8df"} />
                </g>
              ))}
            </g>

            {/* Layer 5: Precision Iris Aperture & Starlight Optical Core (clockwise 28s) */}
            <circle cx={INSTRUMENT_CX} cy={INSTRUMENT_CY} r="58" fill="url(#splash-iris-glow)" />
            <g class="splash-iris-spin origin-[180px_180px]">
              {/* 12 precision bezel ticks around the aperture */}
              {IRIS_BEZEL_TICKS.map(deg => (
                <line
                  key={deg}
                  x1={INSTRUMENT_CX}
                  y1="127.5"
                  x2={INSTRUMENT_CX}
                  y2={deg % 90 === 0 ? "134.5" : "132"}
                  stroke={deg % 90 === 0 ? "rgba(226, 202, 144, 0.72)" : "rgba(124, 212, 204, 0.42)"}
                  stroke-width={deg % 90 === 0 ? "1.1" : "0.75"}
                  stroke-linecap="round"
                  transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}
                />
              ))}

              {/* Overlapping 8-blade Iris aperture inside r=44 housing */}
              <g clip-path="url(#splash-iris-clip)">
                <circle cx={INSTRUMENT_CX} cy={INSTRUMENT_CY} r="44" fill="#071419" />
                {IRIS_BLADES.map(deg => (
                  <g key={deg} transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}>
                    <path
                      d={`M${INSTRUMENT_CX} ${INSTRUMENT_CY - 45} A45 45 0 0 1 ${INSTRUMENT_CX + 38} ${
                        INSTRUMENT_CY - 22
                      } Q${INSTRUMENT_CX + 18} ${INSTRUMENT_CY - 12} ${INSTRUMENT_CX + 13} ${
                        INSTRUMENT_CY - 13
                      } Q${INSTRUMENT_CX + 4} ${INSTRUMENT_CY - 28} ${INSTRUMENT_CX} ${INSTRUMENT_CY - 45} Z`}
                      fill="url(#splash-iris-blade)"
                      stroke="rgba(164, 232, 224, 0.42)"
                      stroke-width="0.7"
                    />
                    <line
                      x1={INSTRUMENT_CX + 13}
                      y1={INSTRUMENT_CY - 13}
                      x2={INSTRUMENT_CX + 37}
                      y2={INSTRUMENT_CY - 22}
                      stroke="rgba(226, 202, 144, 0.42)"
                      stroke-width="0.7"
                    />
                  </g>
                ))}

                {/* Optical inner lens rings */}
                <circle
                  cx={INSTRUMENT_CX}
                  cy={INSTRUMENT_CY}
                  r="18"
                  fill="rgba(6, 16, 21, 0.88)"
                  stroke="rgba(226, 202, 144, 0.68)"
                  stroke-width="1"
                />
                <circle
                  cx={INSTRUMENT_CX}
                  cy={INSTRUMENT_CY}
                  r="12"
                  fill="none"
                  stroke="rgba(124, 212, 204, 0.45)"
                  stroke-width="0.7"
                  stroke-dasharray="2.5 3.5"
                />
                {/* Fine optical crosshair reticles */}
                {[0, 90, 180, 270].map(deg => (
                  <line
                    key={deg}
                    x1={INSTRUMENT_CX}
                    y1={INSTRUMENT_CY - 17}
                    x2={INSTRUMENT_CX}
                    y2={INSTRUMENT_CY - 10}
                    stroke="rgba(226, 202, 144, 0.58)"
                    stroke-width="0.8"
                    transform={`rotate(${deg} ${INSTRUMENT_CX} ${INSTRUMENT_CY})`}
                  />
                ))}
                {/* Luminous pupil starlight core */}
                <circle cx={INSTRUMENT_CX} cy={INSTRUMENT_CY} r="10.5" fill="url(#splash-pupil-core)" />
                <circle cx={INSTRUMENT_CX} cy={INSTRUMENT_CY} r="3.4" fill="#fff8e6" />
              </g>

              <circle
                cx={INSTRUMENT_CX}
                cy={INSTRUMENT_CY}
                r="44"
                fill="none"
                stroke="rgba(216, 191, 130, 0.65)"
                stroke-width="1.2"
              />
            </g>
          </svg>
        </div>

        {/* Dead-center Hero Calligraphy Title & 4-Char 2x2 Cinnabar Seal */}
        <div
          class={`mt-4 sm:mt-5 flex flex-col items-center gap-2 transition-opacity duration-500 ${
            isEnterExit ? "opacity-0" : titleVisible ? "splash-ink-reveal" : "opacity-0"
          }`}
        >
          <span class="text-[10px] sm:text-xs tracking-[0.42em] uppercase text-[#d8bf82]/88">
            {t("splash.eyebrow")}
          </span>

          <div class="relative inline-flex items-center justify-center">
            <h1 class="splash-calligraphy text-3xl sm:text-5xl md:text-[54px] font-normal tracking-[0.26em] text-[#f4f7f3] drop-shadow-[0_2px_22px_rgba(124,212,204,0.34)] pl-[0.26em]">
              {t("splash.title")}
            </h1>

            {/* Traditional 2x2 Cinnabar Vermilion Square Seal Stamp (right-to-left vertical order) */}
            <span
              aria-hidden="true"
              class={`splash-calligraphy absolute left-full ml-3 sm:ml-4 top-1/2 -translate-y-1/2 inline-grid grid-cols-2 place-items-center w-9 h-9 sm:w-10 sm:h-10 p-[2px] rounded-[2px] border border-[#d64a37]/90 bg-[#8d2216]/34 text-[#f5ccc2] text-[10px] sm:text-[11px] leading-[1.05] shadow-[0_0_18px_rgba(184,59,42,0.34),inset_0_0_0_1px_rgba(245,204,194,0.22)] shrink-0 ${
                sealVisible ? "splash-seal-stamp" : "opacity-0"
              }`}
            >
              <span>{t("splash.sealBottom").slice(0, 1)}</span>
              <span>{t("splash.sealTop").slice(0, 1)}</span>
              <span>{t("splash.sealBottom").slice(1, 2)}</span>
              <span>{t("splash.sealTop").slice(1, 2)}</span>
            </span>
          </div>

          <p class="text-xs sm:text-sm tracking-[0.16em] text-[#c7d4cf]/74">{t("splash.subtitle")}</p>
        </div>

        {/* Fixed-height Bottom Calibration Status & Enter Plaque */}
        <div
          class={`mt-5 sm:mt-7 min-h-[120px] w-full max-w-xs sm:max-w-md flex flex-col items-center justify-start gap-4 transition-opacity duration-500 ${
            isEnterExit ? "opacity-0" : "opacity-100"
          }`}
        >
          <div class="flex flex-wrap items-center justify-center gap-2 min-h-[24px]">
            <span class="splash-calligraphy inline-flex items-center px-2 py-0.5 rounded-sm border border-[#d8bf82]/38 bg-[#0b1b21]/75 text-[11px] sm:text-xs tracking-[0.14em] text-[#e4cf9c]">
              〔{t(realmKey)}〕
            </span>
            <p aria-live="polite" class="splash-calligraphy text-xs sm:text-sm tracking-[0.16em] text-[#a4e0d8]/92">
              {t(stageKey)}
            </p>
          </div>

          {phase === "playing" || (phase === "exiting" && exitKind === "skip") ? (
            <div class="w-60 sm:w-72 flex flex-col items-center gap-2">
              <div class="relative w-full h-[3px] rounded-full bg-[#e7ece8]/10 overflow-visible">
                <div
                  class="relative h-full rounded-full bg-gradient-to-r from-[#7cd4cc] via-[#e2c686] to-[#b89ee6]"
                  style={{ width: `${percent}%` }}
                >
                  {percent > 1 && (
                    <span class="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-2 h-2 rounded-full bg-[#fff5d8] shadow-[0_0_10px_#7cd4cc]" />
                  )}
                </div>
              </div>
              <span class="tabular-nums text-[11px] tracking-[0.22em] text-[#c7d4cf]/65">
                {t("splash.progressLabel")} · {percent}%
              </span>
            </div>
          ) : (
            <div class="relative inline-flex items-center justify-center">
              {/* Outer breathing aura */}
              <span
                aria-hidden="true"
                class="splash-halo-pulse pointer-events-none absolute -inset-2 rounded-full bg-[radial-gradient(circle,rgba(124,212,204,0.28)_0%,rgba(216,191,130,0.16)_55%,transparent_78%)] blur-md"
              />
              <button
                id="splash-enter"
                type="button"
                onClick={() => dismiss("enter")}
                class="splash-enter-in group relative overflow-hidden inline-flex items-center justify-center min-w-[208px] h-12 px-9 rounded-full border border-[#d8bf82]/75 bg-[#0a1c22]/88 text-sm sm:text-base font-medium tracking-[0.28em] text-[#f8f1e0] shadow-[0_0_30px_rgba(124,212,204,0.26),inset_0_0_0_1px_rgba(124,212,204,0.3)] hover:border-[#f0dba6] hover:bg-[#102932]/94 hover:shadow-[0_0_40px_rgba(216,191,130,0.38)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7cd4cc]/65 focus-visible:ring-offset-2 focus-visible:ring-offset-[#04090c] transition-all cursor-pointer pl-[calc(2.25rem+0.28em)]"
              >
                {/* Delicate cloud-bracket corner flourishes */}
                <svg
                  aria-hidden="true"
                  viewBox="0 0 200 48"
                  preserveAspectRatio="none"
                  class="pointer-events-none absolute inset-0 w-full h-full opacity-65 group-hover:opacity-95 transition-opacity"
                >
                  <path
                    d="M16 10 Q10 10 10 16 M184 10 Q190 10 190 16 M16 38 Q10 38 10 32 M184 38 Q190 38 190 32"
                    fill="none"
                    stroke="#e2c686"
                    stroke-width="1.2"
                    stroke-linecap="round"
                  />
                </svg>
                <span
                  aria-hidden="true"
                  class="splash-sheen-bar pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/22 to-transparent"
                />
                <span class="splash-calligraphy relative z-10">{t("splash.enter")}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
