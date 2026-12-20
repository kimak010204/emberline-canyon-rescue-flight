// Emberline renderer: a hand-rolled Canvas 3D pipeline. Seeded heightfield
// terrain is drawn as painter-sorted flat-shaded quads with strata banding,
// sun shading and distance haze; the river, strips, town, fire, rings and
// the bush plane itself are low-poly geometry projected through the same
// camera, so chase and cockpit views always agree about the world.

import {
  clamp, lerp, smoothstep, heightAt, riverCenterX, STRIPS, FIRE, TOWN,
  RINGS, WORLD, seededRandom,
} from './world.js';
import { mesaTouchdownBox } from './missions.js';

// --- Colour helpers -------------------------------------------------------

function rgb(r, g, b) { return [r, g, b]; }
function mixColour(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}
function css(colour, alpha = 1) {
  return `rgba(${colour[0] | 0},${colour[1] | 0},${colour[2] | 0},${alpha})`;
}
function shade(colour, factor) {
  return [clamp(colour[0] * factor, 0, 255), clamp(colour[1] * factor, 0, 255), clamp(colour[2] * factor, 0, 255)];
}

const PALETTE = {
  day: {
    skyTop: rgb(64, 92, 168), skyMid: rgb(226, 138, 92), horizon: rgb(252, 196, 128),
    haze: rgb(238, 176, 128), sun: rgb(255, 226, 160),
  },
  dusk: {
    skyTop: rgb(34, 38, 92), skyMid: rgb(168, 78, 96), horizon: rgb(248, 150, 96),
    haze: rgb(206, 128, 110), sun: rgb(255, 178, 110),
  },
};

function skyPalette(dusk) {
  const out = {};
  for (const key of Object.keys(PALETTE.day)) out[key] = mixColour(PALETTE.day[key], PALETTE.dusk[key], dusk);
  return out;
}

const STRATA = [
  rgb(178, 92, 60), rgb(196, 108, 66), rgb(164, 80, 56), rgb(208, 126, 76),
  rgb(156, 76, 62), rgb(218, 142, 84), rgb(172, 88, 66), rgb(198, 116, 72),
];

function terrainColour(height, slope, light, distance, palette, dusk) {
  let base;
  if (height < 30) base = rgb(216, 176, 120);                    // sandy shore
  else base = STRATA[Math.abs(Math.floor(height / 27)) % STRATA.length];
  if (height > 285 && slope < 0.35) base = mixColour(base, rgb(132, 124, 78), 0.58); // sage mesa tops
  if (slope > 0.55) base = mixColour(base, rgb(110, 58, 74), clamp((slope - 0.55) * 0.9, 0, 0.55)); // purple shadow rock
  let colour = shade(base, (0.52 + 0.72 * light) * (1 - dusk * 0.22));
  const hazeAmount = 1 - Math.exp(-distance / 2400);
  colour = mixColour(colour, palette.haze, clamp(hazeAmount * 0.85, 0, 0.85));
  return css(colour);
}

// --- Camera ---------------------------------------------------------------

export function orientationBasis(heading, pitch, roll) {
  const f0 = { x: Math.sin(heading), y: 0, z: -Math.cos(heading) };
  const r0 = { x: Math.cos(heading), y: 0, z: Math.sin(heading) };
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const forward = { x: f0.x * cp, y: sp, z: f0.z * cp };
  const up1 = { x: -f0.x * sp, y: cp, z: -f0.z * sp };
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const right = { x: r0.x * cr - up1.x * sr, y: r0.y * cr - up1.y * sr, z: r0.z * cr - up1.z * sr };
  const up = { x: r0.x * sr + up1.x * cr, y: r0.y * sr + up1.y * cr, z: r0.z * sr + up1.z * cr };
  return { forward, right, up };
}

function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }

function makeProjector(camera, width, height, focal) {
  const { basis, position } = camera;
  function toCamera(point) {
    const d = { x: point.x - position.x, y: point.y - position.y, z: point.z - position.z };
    return { x: dot(d, basis.right), y: dot(d, basis.up), z: dot(d, basis.forward) };
  }
  function project(point) {
    const c = toCamera(point);
    if (c.z < 0.5) return { x: width / 2, y: height / 2, depth: c.z, behind: true };
    return {
      x: width / 2 + (c.x / c.z) * focal,
      y: height / 2 - (c.y / c.z) * focal,
      depth: c.z, behind: false,
    };
  }
  return { toCamera, project, focal, width, height };
}

// Clip a camera-space polygon against the near plane so terrain at the
// camera's feet never tears a hole in the frame.
function clipNear(points) {
  const near = 2.5;
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const aIn = a.z >= near, bIn = b.z >= near;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = (near - a.z) / (b.z - a.z);
      out.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: near });
    }
  }
  return out;
}

function drawPolygonList(ctx, projector, list) {
  list.sort((a, b) => b.depth - a.depth);
  for (const item of list) {
    if (item.kind === 'line') {
      const a = projector.project(item.a);
      const b = projector.project(item.b);
      if (a.behind || b.behind) continue;
      ctx.strokeStyle = item.colour;
      ctx.lineWidth = item.width;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      continue;
    }
    const cameraPoints = clipNear(item.points.map((p) => projector.toCamera(p)));
    if (cameraPoints.length < 3) continue;
    ctx.beginPath();
    cameraPoints.forEach((c, i) => {
      const sx = projector.width / 2 + (c.x / c.z) * projector.focal;
      const sy = projector.height / 2 - (c.y / c.z) * projector.focal;
      if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = item.colour;
    ctx.fill();
    if (item.stroke) {
      ctx.strokeStyle = item.stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
}

function faceLight(points) {
  const [a, b, c] = points;
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;
  if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const sun = WORLD.sunDirection;
  return { light: clamp(nx * sun.x + ny * sun.y + nz * sun.z, 0, 1), slope: 1 - Math.abs(ny) };
}

function centroidDepth(projector, points) {
  let depth = 0;
  for (const p of points) depth += projector.toCamera(p).z;
  return depth / points.length;
}

function addQuad(list, projector, points, colour, depthBias = 0, stroke = null) {
  const depth = centroidDepth(projector, points) + depthBias;
  if (depth < -60) return;
  list.push({ kind: 'poly', points, colour, depth, stroke });
}

// --- Sky, sun, clouds -----------------------------------------------------

function drawSky(ctx, projector, palette, dusk, time) {
  const { width, height } = projector;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, css(palette.skyTop));
  gradient.addColorStop(0.52, css(palette.skyMid));
  gradient.addColorStop(0.78, css(palette.horizon));
  gradient.addColorStop(1, css(palette.haze));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  // Sun disc with a warm halo, placed by projecting the sun direction.
  const cam = projector.cameraPosition;
  const sunPoint = {
    x: cam.x + WORLD.sunDirection.x * 6000,
    y: cam.y + WORLD.sunDirection.y * 6000 * (1 - dusk * 0.45),
    z: cam.z + WORLD.sunDirection.z * 6000,
  };
  const sunScreen = projector.project(sunPoint);
  if (!sunScreen.behind) {
    const glow = ctx.createRadialGradient(sunScreen.x, sunScreen.y, 0, sunScreen.x, sunScreen.y, 340);
    glow.addColorStop(0, css(palette.sun, 0.85));
    glow.addColorStop(0.25, css(palette.sun, 0.32));
    glow.addColorStop(1, css(palette.sun, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(sunScreen.x - 340, sunScreen.y - 340, 680, 680);
    ctx.fillStyle = css(mixColour(palette.sun, rgb(255, 255, 240), 0.5));
    ctx.beginPath();
    ctx.arc(sunScreen.x, sunScreen.y, 34, 0, Math.PI * 2);
    ctx.fill();
  }

  if (dusk > 0.45) {
    const random = seededRandom(777);
    ctx.fillStyle = `rgba(255,246,230,${(dusk - 0.45) * 1.1})`;
    for (let i = 0; i < 90; i++) {
      const sx = random() * width;
      const sy = random() * height * 0.42;
      ctx.fillRect(sx, sy, 1.6, 1.6);
    }
  }
  void time;
}

function drawClouds(ctx, projector, clouds, palette, time, cameraX, cameraZ) {
  const sorted = clouds
    .map((cloud) => ({ cloud, depth: projector.toCamera(cloud).z }))
    .filter((entry) => entry.depth > 60)
    .sort((a, b) => b.depth - a.depth);
  for (const { cloud, depth } of sorted) {
    const drift = ((time * 3 + cloud.x) % 7600 + 7600) % 7600 - 3800;
    const screen = projector.project({ x: cameraX + drift * 0.4 + (cloud.x - cameraX) * 0.6, y: cloud.y, z: cloud.z });
    if (screen.behind) continue;
    const scale = (cloud.scale / depth) * projector.focal;
    if (scale < 8 || screen.x < -scale * 2 || screen.x > projector.width + scale * 2) continue;
    const alpha = clamp(0.5 - depth / 9000, 0.12, 0.5);
    for (let puff = 0; puff < 5; puff++) {
      const px = screen.x + (puff - 2) * scale * 0.34;
      const py = screen.y + Math.sin(cloud.puff * 9 + puff * 1.7) * scale * 0.05;
      const rx = scale * (0.42 - Math.abs(puff - 2) * 0.07);
      const ry = rx * 0.34;
      ctx.fillStyle = css(mixColour(palette.horizon, rgb(255, 240, 224), 0.55), alpha);
      ctx.beginPath();
      ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = css(mixColour(palette.skyMid, rgb(120, 70, 110), 0.4), alpha * 0.55);
      ctx.beginPath();
      ctx.ellipse(px, py + ry * 0.55, rx * 0.92, ry * 0.6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  void cameraZ;
}

// --- Terrain, river, strips ------------------------------------------------

function addTerrainGrid(list, projector, palette, dusk, centreX, centreZ, extent, step, yOffset, depthBias) {
  const nodes = Math.floor(extent / step) + 1;
  const originX = Math.round((centreX - extent / 2) / step) * step;
  const originZ = Math.round((centreZ - extent / 2) / step) * step;
  const heights = [];
  for (let iz = 0; iz < nodes; iz++) {
    heights.push([]);
    for (let ix = 0; ix < nodes; ix++) {
      heights[iz].push(heightAt(originX + ix * step, originZ + iz * step) + yOffset);
    }
  }
  for (let iz = 0; iz < nodes - 1; iz++) {
    for (let ix = 0; ix < nodes - 1; ix++) {
      const x0 = originX + ix * step, z0 = originZ + iz * step;
      const points = [
        { x: x0, y: heights[iz][ix], z: z0 },
        { x: x0 + step, y: heights[iz][ix + 1], z: z0 },
        { x: x0 + step, y: heights[iz + 1][ix + 1], z: z0 + step },
        { x: x0, y: heights[iz + 1][ix], z: z0 + step },
      ];
      const depth = centroidDepth(projector, points);
      if (depth < -step) continue;
      const centreHeight = (points[0].y + points[1].y + points[2].y + points[3].y) / 4;
      const { light, slope } = faceLight(points);
      const colour = terrainColour(centreHeight, slope * 1.6, light, Math.max(0, depth), palette, dusk);
      list.push({ kind: 'poly', points, colour, depth: depth + depthBias });
    }
  }
}

function addRiver(list, projector, palette, dusk, time, cameraZ) {
  const zStart = Math.floor((cameraZ - 3400) / 70) * 70;
  for (let z = zStart; z < cameraZ + 3400; z += 70) {
    const x0 = riverCenterX(z), x1 = riverCenterX(z + 70);
    const half = 47;
    const points = [
      { x: x0 - half, y: WORLD.riverLevel, z },
      { x: x0 + half, y: WORLD.riverLevel, z },
      { x: x1 + half, y: WORLD.riverLevel, z: z + 70 },
      { x: x1 - half, y: WORLD.riverLevel, z: z + 70 },
    ];
    const depth = centroidDepth(projector, points);
    if (depth < -120) continue;
    const glitter = 0.5 + 0.5 * Math.sin(z * 0.005 + time * 1.7 + Math.sin(z * 0.0021) * 3);
    let colour = mixColour(rgb(32, 146, 152), rgb(54, 182, 180), glitter * 0.3);
    colour = mixColour(colour, palette.sun, glitter * glitter * 0.16);
    colour = shade(colour, 1 - dusk * 0.25);
    const hazeAmount = 1 - Math.exp(-Math.max(0, depth) / 2400);
    colour = mixColour(colour, palette.haze, clamp(hazeAmount * 0.8, 0, 0.8));
    list.push({ kind: 'poly', points, colour: css(colour), depth: depth - 70 });
  }
}

function stripCorners(strip, alongHalf, acrossHalf, lift) {
  const fx = Math.sin(strip.heading), fz = -Math.cos(strip.heading);
  const rx = Math.cos(strip.heading), rz = Math.sin(strip.heading);
  const corner = (along, across) => ({
    x: strip.x + fx * along + rx * across,
    y: strip.elevation + lift,
    z: strip.z + fz * along + rz * across,
  });
  return [corner(-alongHalf, -acrossHalf), corner(-alongHalf, acrossHalf),
          corner(alongHalf, acrossHalf), corner(alongHalf, -acrossHalf)];
}

function addStrip(list, projector, strip, palette, dusk, isMesa) {
  const dirt = shade(mixColour(rgb(176, 132, 92), rgb(150, 104, 74), dusk * 0.4), 1 - dusk * 0.18);
  addQuad(list, projector, stripCorners(strip, strip.length / 2, strip.width / 2, 0.45), css(dirt), -16);
  const fx = Math.sin(strip.heading), fz = -Math.cos(strip.heading);
  const rx = Math.cos(strip.heading), rz = Math.sin(strip.heading);
  const at = (along, across, lift) => ({
    x: strip.x + fx * along + rx * across, y: strip.elevation + lift, z: strip.z + fz * along + rz * across,
  });
  // Centreline dashes and threshold bars in worn white paint.
  const paint = css(shade(rgb(240, 234, 218), 1 - dusk * 0.25), 0.92);
  for (let along = -strip.length / 2 + 34; along < strip.length / 2 - 30; along += 56) {
    addQuad(list, projector, [at(along, -1.6, 0.62), at(along, 1.6, 0.62), at(along + 26, 1.6, 0.62), at(along + 26, -1.6, 0.62)], paint, -8);
  }
  for (const endSign of [-1, 1]) {
    for (let bar = -2; bar <= 2; bar++) {
      const along = endSign * (strip.length / 2 - 16);
      addQuad(list, projector, [
        at(along - 9, bar * 8 - 2.4, 0.62), at(along - 9, bar * 8 + 2.4, 0.62),
        at(along + 9, bar * 8 + 2.4, 0.62), at(along + 9, bar * 8 - 2.4, 0.62),
      ], paint, -8);
    }
  }
  if (isMesa) {
    // The medevac touchdown box: a bold white frame the pilot aims for.
    const box = mesaTouchdownBox();
    const edge = css(rgb(255, 250, 235), 0.95);
    const strips = [
      [at(-box.halfLength, -box.halfWidth, 0.7), at(-box.halfLength, box.halfWidth, 0.7), at(-box.halfLength + 5, box.halfWidth, 0.7), at(-box.halfLength + 5, -box.halfWidth, 0.7)],
      [at(box.halfLength - 5, -box.halfWidth, 0.7), at(box.halfLength - 5, box.halfWidth, 0.7), at(box.halfLength, box.halfWidth, 0.7), at(box.halfLength, -box.halfWidth, 0.7)],
      [at(-box.halfLength, -box.halfWidth, 0.7), at(box.halfLength, -box.halfWidth, 0.7), at(box.halfLength, -box.halfWidth + 4, 0.7), at(-box.halfLength, -box.halfWidth + 4, 0.7)],
      [at(-box.halfLength, box.halfWidth - 4, 0.7), at(box.halfLength, box.halfWidth - 4, 0.7), at(box.halfLength, box.halfWidth, 0.7), at(-box.halfLength, box.halfWidth, 0.7)],
    ];
    for (const quad of strips) addQuad(list, projector, quad, edge, -9);
    // A red cross beside the box says what the strip is for.
    const cross = css(rgb(214, 64, 52), 0.95);
    const cx = box.halfLength + 34;
    addQuad(list, projector, [at(cx - 16, -5, 0.7), at(cx + 16, -5, 0.7), at(cx + 16, 5, 0.7), at(cx - 16, 5, 0.7)], cross, -9);
    addQuad(list, projector, [at(cx - 5, -16, 0.7), at(cx + 5, -16, 0.7), at(cx + 5, 16, 0.7), at(cx - 5, 16, 0.7)], cross, -9);
  }
  void palette;
}

function drawStripLights(ctx, projector, strip, dusk, time) {
  const fx = Math.sin(strip.heading), fz = -Math.cos(strip.heading);
  const rx = Math.cos(strip.heading), rz = Math.sin(strip.heading);
  const glow = 0.35 + dusk * 0.65;
  for (let along = -strip.length / 2; along <= strip.length / 2; along += 70) {
    for (const side of [-1, 1]) {
      const point = {
        x: strip.x + fx * along + rx * side * (strip.width / 2 + 3),
        y: strip.elevation + 1.6,
        z: strip.z + fz * along + rz * side * (strip.width / 2 + 3),
      };
      const screen = projector.project(point);
      if (screen.behind || screen.depth > 2600) continue;
      const radius = clamp(260 / screen.depth, 1.2, 5.5);
      const pulse = 0.85 + 0.15 * Math.sin(time * 3 + along * 0.05);
      ctx.fillStyle = `rgba(255,196,96,${0.28 * glow * pulse})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, radius * 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(255,226,160,${0.95 * glow})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2); ctx.fill();
    }
  }
}

// --- Town, trees, rocks ----------------------------------------------------

function addBox(list, projector, cx, baseY, cz, w, h, d, turn, wallColour, roofColour, palette, dusk) {
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const corner = (lx, ly, lz) => ({
    x: cx + lx * cos - lz * sin, y: baseY + ly, z: cz + lx * sin + lz * cos,
  });
  const hw = w / 2, hd = d / 2;
  const faces = [
    [corner(-hw, 0, hd), corner(hw, 0, hd), corner(hw, h, hd), corner(-hw, h, hd)],       // south
    [corner(hw, 0, -hd), corner(-hw, 0, -hd), corner(-hw, h, -hd), corner(hw, h, -hd)],   // north
    [corner(hw, 0, hd), corner(hw, 0, -hd), corner(hw, h, -hd), corner(hw, h, hd)],       // east
    [corner(-hw, 0, -hd), corner(-hw, 0, hd), corner(-hw, h, hd), corner(-hw, h, -hd)],   // west
  ];
  for (const face of faces) {
    const { light } = faceLight(face);
    const depth = centroidDepth(projector, face);
    let colour = shade(wallColour, (0.5 + 0.75 * light) * (1 - dusk * 0.2));
    colour = mixColour(colour, palette.haze, clamp((1 - Math.exp(-Math.max(0, depth) / 2400)) * 0.8, 0, 0.8));
    addQuad(list, projector, face, css(colour));
  }
  // Pitched roof: two slopes and two gable triangles.
  const ridge = h + Math.min(w, d) * 0.34;
  const roofFaces = [
    [corner(-hw - 1, h, hd + 1), corner(hw + 1, h, hd + 1), corner(hw + 1, ridge, 0), corner(-hw - 1, ridge, 0)],
    [corner(hw + 1, h, -hd - 1), corner(-hw - 1, h, -hd - 1), corner(-hw - 1, ridge, 0), corner(hw + 1, ridge, 0)],
    [corner(hw, h, hd), corner(hw, h, -hd), corner(hw, ridge, 0)],
    [corner(-hw, h, -hd), corner(-hw, h, hd), corner(-hw, ridge, 0)],
  ];
  for (const face of roofFaces) {
    const { light } = faceLight(face);
    const colour = shade(roofColour, (0.45 + 0.8 * light) * (1 - dusk * 0.2));
    addQuad(list, projector, face, css(colour));
  }
  return corner;
}

function hexToRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function addTown(list, projector, scenery, palette, dusk) {
  for (const building of scenery.buildings) {
    const depth = projector.toCamera({ x: building.x, y: TOWN.elevation, z: building.z }).z;
    if (depth < -80 || depth > 3200) continue;
    const corner = addBox(list, projector, building.x, TOWN.elevation, building.z,
      building.w, building.h, building.d, building.turn,
      hexToRgb(building.wall), hexToRgb(building.roof), palette, dusk);
    // Lit windows on the south face, warm against the dusk.
    if (depth < 1300) {
      const windowColour = building.lit
        ? css(mixColour(rgb(70, 60, 70), rgb(255, 196, 96), 0.35 + dusk * 0.65))
        : css(rgb(52, 58, 78));
      const cols = Math.max(2, Math.floor(building.w / 7));
      const rows = Math.max(1, Math.floor(building.h / 7));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lx = -building.w / 2 + (c + 0.5) * (building.w / cols);
          const ly = 3 + r * 6.5;
          addQuad(list, projector, [
            corner(lx - 1.3, ly, building.d / 2 + 0.15), corner(lx + 1.3, ly, building.d / 2 + 0.15),
            corner(lx + 1.3, ly + 2.6, building.d / 2 + 0.15), corner(lx - 1.3, ly + 2.6, building.d / 2 + 0.15),
          ], windowColour, -2);
        }
      }
    }
  }

  // Water tower: the town landmark every returning pilot looks for.
  const towerX = 822, towerZ = 905, baseY = TOWN.elevation, tankY = baseY + 42;
  const legColour = css(shade(rgb(96, 74, 66), 1 - dusk * 0.2));
  for (const [lx, lz] of [[-7, -7], [7, -7], [7, 7], [-7, 7]]) {
    list.push({
      kind: 'line', colour: legColour, width: 2.4,
      a: { x: towerX + lx, y: baseY, z: towerZ + lz },
      b: { x: towerX + lx * 0.62, y: tankY, z: towerZ + lz * 0.62 },
      depth: projector.toCamera({ x: towerX, y: tankY, z: towerZ }).z,
    });
  }
  const tankSides = 10;
  for (let i = 0; i < tankSides; i++) {
    const a0 = (i / tankSides) * Math.PI * 2;
    const a1 = ((i + 1) / tankSides) * Math.PI * 2;
    const face = [
      { x: towerX + Math.cos(a0) * 11, y: tankY, z: towerZ + Math.sin(a0) * 11 },
      { x: towerX + Math.cos(a1) * 11, y: tankY, z: towerZ + Math.sin(a1) * 11 },
      { x: towerX + Math.cos(a1) * 11, y: tankY + 15, z: towerZ + Math.sin(a1) * 11 },
      { x: towerX + Math.cos(a0) * 11, y: tankY + 15, z: towerZ + Math.sin(a0) * 11 },
    ];
    const { light } = faceLight(face);
    addQuad(list, projector, face, css(shade(rgb(196, 150, 110), (0.45 + 0.8 * light) * (1 - dusk * 0.2))));
    const roof = [
      { x: towerX + Math.cos(a0) * 12, y: tankY + 15, z: towerZ + Math.sin(a0) * 12 },
      { x: towerX + Math.cos(a1) * 12, y: tankY + 15, z: towerZ + Math.sin(a1) * 12 },
      { x: towerX, y: tankY + 22, z: towerZ },
    ];
    addQuad(list, projector, roof, css(shade(rgb(140, 74, 58), (0.45 + 0.8 * light) * (1 - dusk * 0.2))));
  }

  // Main street: a pale dirt road through town with lamp dots at dusk.
  addQuad(list, projector, [
    { x: 752, y: TOWN.elevation + 0.35, z: 800 }, { x: 788, y: TOWN.elevation + 0.35, z: 800 },
    { x: 788, y: TOWN.elevation + 0.35, z: 1260 }, { x: 752, y: TOWN.elevation + 0.35, z: 1260 },
  ], css(shade(rgb(188, 152, 112), 1 - dusk * 0.2)), -5);
}

function addPinesAndRocks(list, projector, scenery, palette, dusk, camera) {
  const rightGround = { x: camera.basis.right.x, z: camera.basis.right.z };
  const rightLen = Math.hypot(rightGround.x, rightGround.z) || 1;
  rightGround.x /= rightLen; rightGround.z /= rightLen;
  for (const pine of scenery.pines) {
    const dx = pine.x - camera.position.x, dz = pine.z - camera.position.z;
    if (dx * dx + dz * dz > 1900 * 1900) continue;
    const depth = projector.toCamera(pine).z;
    if (depth < 4) continue;
    const half = pine.size * 0.34;
    const lean = rightGround;
    const trunkTop = { x: pine.x, y: pine.y + pine.size * 0.32, z: pine.z };
    list.push({
      kind: 'line', colour: css(shade(rgb(84, 56, 40), 1 - dusk * 0.2)), width: clamp(90 / depth, 0.7, 3),
      a: { x: pine.x, y: pine.y, z: pine.z }, b: trunkTop, depth,
    });
    const green = mixColour(rgb(46, 84, 52), rgb(74, 104, 58), pine.tone);
    for (let tier = 0; tier < 2; tier++) {
      const baseY = pine.y + pine.size * (0.24 + tier * 0.34);
      const tipY = pine.y + pine.size * (0.72 + tier * 0.36);
      const tierHalf = half * (1 - tier * 0.38);
      const points = [
        { x: pine.x - lean.x * tierHalf, y: baseY, z: pine.z - lean.z * tierHalf },
        { x: pine.x + lean.x * tierHalf, y: baseY, z: pine.z + lean.z * tierHalf },
        { x: pine.x, y: tipY, z: pine.z },
      ];
      let colour = shade(green, (0.62 + tier * 0.22) * (1 - dusk * 0.22));
      colour = mixColour(colour, palette.haze, clamp((1 - Math.exp(-depth / 2400)) * 0.75, 0, 0.75));
      list.push({ kind: 'poly', points, colour: css(colour), depth });
    }
  }
  for (const rock of scenery.rocks) {
    const dx = rock.x - camera.position.x, dz = rock.z - camera.position.z;
    if (dx * dx + dz * dz > 1500 * 1500) continue;
    const depth = projector.toCamera(rock).z;
    if (depth < 4) continue;
    const s = rock.size;
    const cos = Math.cos(rock.turn), sin = Math.sin(rock.turn);
    const at = (lx, ly, lz) => ({ x: rock.x + lx * cos - lz * sin, y: rock.y + ly, z: rock.z + lx * sin + lz * cos });
    const apex = at(0, s * 0.85, 0);
    const base = [at(-s, 0, -s * 0.7), at(s, 0, -s * 0.6), at(s * 0.8, 0, s * 0.8), at(-s * 0.8, 0, s * 0.7)];
    const tone = mixColour(rgb(150, 88, 66), rgb(182, 116, 78), rock.tone);
    for (let i = 0; i < 4; i++) {
      const face = [base[i], base[(i + 1) % 4], apex];
      const { light } = faceLight(face);
      list.push({ kind: 'poly', points: face, colour: css(shade(tone, (0.5 + 0.75 * light) * (1 - dusk * 0.2))), depth });
    }
  }
}

// --- Rings, objective beacon, wildfire -------------------------------------

function drawRing(ctx, projector, ring, active, time, dusk) {
  const centre = projector.project(ring);
  if (centre.behind || centre.depth > 3200) return;
  const radiusPx = (ring.radius / centre.depth) * projector.focal;
  if (radiusPx < 3) return;
  const pulse = active ? 0.82 + 0.18 * Math.sin(time * 4) : 0.4;
  const tube = clamp(radiusPx * 0.075, 2, 15);
  ctx.save();
  ctx.shadowColor = active ? 'rgba(255,190,70,0.95)' : 'rgba(120,220,210,0.6)';
  ctx.shadowBlur = active ? 26 : 10;
  ctx.strokeStyle = active ? `rgba(255,205,84,${pulse})` : `rgba(110,216,204,${0.5 + dusk * 0.2})`;
  ctx.lineWidth = tube;
  ctx.beginPath();
  // The hoop stands vertical facing the pilot's line of flight; draw it as a
  // projected ellipse from sampled points so banking reads correctly.
  for (let i = 0; i <= 40; i++) {
    const angle = (i / 40) * Math.PI * 2;
    const point = {
      x: ring.x + Math.cos(angle) * ring.radius,
      y: ring.y + Math.sin(angle) * ring.radius,
      z: ring.z,
    };
    const screen = projector.project(point);
    if (i === 0) ctx.moveTo(screen.x, screen.y); else ctx.lineTo(screen.x, screen.y);
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = active ? 'rgba(255,246,214,0.95)' : 'rgba(220,255,250,0.55)';
  ctx.lineWidth = Math.max(1.4, tube * 0.34);
  ctx.stroke();
  ctx.restore();
  if (active) {
    ctx.fillStyle = 'rgba(255,214,110,0.10)';
    ctx.beginPath();
    ctx.arc(centre.x, centre.y, radiusPx * 0.94, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawObjectiveBeacon(ctx, projector, objective, time) {
  const groundY = Math.max(24, objective.y - 90);
  const base = projector.project({ x: objective.x, y: groundY, z: objective.z });
  const top = projector.project({ x: objective.x, y: objective.y + 130, z: objective.z });
  if (base.behind || top.behind) return;
  const beam = ctx.createLinearGradient(base.x, base.y, top.x, top.y);
  beam.addColorStop(0, 'rgba(255,205,84,0.34)');
  beam.addColorStop(1, 'rgba(255,205,84,0)');
  ctx.strokeStyle = beam;
  ctx.lineWidth = clamp(2400 / base.depth, 2, 16);
  ctx.beginPath();
  ctx.moveTo(base.x, base.y);
  ctx.lineTo(top.x, top.y);
  ctx.stroke();
  const marker = projector.project(objective);
  const bob = Math.sin(time * 3.2) * 5;
  const size = clamp(1500 / marker.depth, 7, 20);
  ctx.fillStyle = 'rgba(255,214,110,0.95)';
  ctx.beginPath();
  ctx.moveTo(marker.x, marker.y - size + bob);
  ctx.lineTo(marker.x + size * 0.7, marker.y + bob);
  ctx.lineTo(marker.x, marker.y + size + bob);
  ctx.lineTo(marker.x - size * 0.7, marker.y + bob);
  ctx.closePath();
  ctx.fill();
}

function addFire(list, projector, intensity, time, dusk, camera) {
  if (intensity <= 2) return;
  const fireY = heightAt(FIRE.x, FIRE.z);
  // Charred scar on the slope.
  const scar = [];
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2;
    const px = FIRE.x + Math.cos(angle) * FIRE.radius * 0.82;
    const pz = FIRE.z + Math.sin(angle) * FIRE.radius * 0.82;
    scar.push({ x: px, y: heightAt(px, pz) + 1.2, z: pz });
  }
  list.push({ kind: 'poly', points: scar, colour: css(shade(rgb(70, 46, 42), 1 - dusk * 0.1)), depth: projector.toCamera({ x: FIRE.x, y: fireY, z: FIRE.z }).z - 3 });

  const rightGround = { x: camera.basis.right.x, z: camera.basis.right.z };
  const rightLen = Math.hypot(rightGround.x, rightGround.z) || 1;
  rightGround.x /= rightLen; rightGround.z /= rightLen;
  const random = seededRandom(4242);
  const flameCount = Math.round(14 + intensity * 0.42);
  for (let i = 0; i < flameCount; i++) {
    const angle = random() * Math.PI * 2;
    const spread = Math.sqrt(random()) * FIRE.radius * 0.78;
    const fx = FIRE.x + Math.cos(angle) * spread;
    const fz = FIRE.z + Math.sin(angle) * spread;
    const fy = heightAt(fx, fz);
    const depth = projector.toCamera({ x: fx, y: fy, z: fz }).z;
    if (depth < 4) continue;
    const flicker = 0.75 + 0.45 * Math.sin(time * 9 + i * 2.39) * Math.sin(time * 5.1 + i);
    const height = (20 + random() * 26) * (intensity / 100) * flicker + 7;
    const half = 6 + random() * 8;
    const sway = Math.sin(time * 3 + i * 1.7) * 3.5;
    const outer = [
      { x: fx - rightGround.x * half, y: fy, z: fz - rightGround.z * half },
      { x: fx + rightGround.x * half, y: fy, z: fz + rightGround.z * half },
      { x: fx + sway, y: fy + height, z: fz },
    ];
    list.push({ kind: 'poly', points: outer, colour: 'rgba(232,96,32,0.88)', depth });
    const inner = [
      { x: fx - rightGround.x * half * 0.52, y: fy + 1, z: fz - rightGround.z * half * 0.52 },
      { x: fx + rightGround.x * half * 0.52, y: fy + 1, z: fz + rightGround.z * half * 0.52 },
      { x: fx + sway * 0.7, y: fy + height * 0.62, z: fz },
    ];
    list.push({ kind: 'poly', points: inner, colour: 'rgba(255,196,64,0.92)', depth: depth - 1 });
  }
}

// --- The bush plane ----------------------------------------------------------

function planeLocalToWorld(plane, basis) {
  return (lx, ly, lz) => ({
    x: plane.x + basis.right.x * lx + basis.up.x * ly + basis.forward.x * lz,
    y: plane.y + basis.right.y * lx + basis.up.y * ly + basis.forward.y * lz,
    z: plane.z + basis.right.z * lx + basis.up.z * ly + basis.forward.z * lz,
  });
}

function drawBushPlane(ctx, projector, plane, time, dusk) {
  const basis = orientationBasis(plane.heading, plane.pitch, plane.roll);
  const at = planeLocalToWorld(plane, basis);
  const list = [];
  const cream = rgb(244, 231, 204);
  const red = rgb(196, 52, 44);
  const darkGlass = rgb(34, 52, 74);
  const dim = 1 - dusk * 0.16;

  function panel(points, colour, alpha = 1) {
    const world = points.map(([lx, ly, lz]) => at(lx, ly, lz));
    const { light } = faceLight(world);
    const lit = shade(colour, (0.55 + 0.65 * light) * dim);
    list.push({ kind: 'poly', points: world, colour: css(lit, alpha), depth: centroidDepth(projector, world) });
  }
  function strut(a, b, colour, width) {
    const wa = at(...a), wb = at(...b);
    list.push({ kind: 'line', a: wa, b: wb, colour: css(shade(colour, dim)), width, depth: centroidDepth(projector, [wa, wb]) });
  }

  // Fuselage: tapered sections from spinner to tail, built as panels.
  const sections = [
    { z: 4.6, w: 0.55, top: 0.75, bottom: -0.7 },
    { z: 3.4, w: 0.85, top: 1.05, bottom: -0.95 },
    { z: 1.2, w: 0.95, top: 1.25, bottom: -1.0 },
    { z: -1.6, w: 0.8, top: 1.05, bottom: -0.8 },
    { z: -4.2, w: 0.42, top: 0.72, bottom: -0.35 },
    { z: -6.0, w: 0.16, top: 0.5, bottom: 0.05 },
  ];
  for (let i = 0; i < sections.length - 1; i++) {
    const a = sections[i], b = sections[i + 1];
    panel([[-a.w, a.top, a.z], [a.w, a.top, a.z], [b.w, b.top, b.z], [-b.w, b.top, b.z]], cream);                    // spine
    panel([[a.w, a.top, a.z], [a.w, a.bottom, a.z], [b.w, b.bottom, b.z], [b.w, b.top, b.z]], cream);               // right side
    panel([[-a.w, a.bottom, a.z], [-a.w, a.top, a.z], [-b.w, b.top, b.z], [-b.w, b.bottom, b.z]], cream);           // left side
    panel([[a.w, a.bottom, a.z], [-a.w, a.bottom, a.z], [-b.w, b.bottom, b.z], [b.w, b.bottom, b.z]], red);         // belly
    // Rescue cheatline along each flank.
    const midA = (a.top + a.bottom) / 2 - 0.12, midB = (b.top + b.bottom) / 2 - 0.12;
    panel([[a.w + 0.02, midA + 0.3, a.z], [a.w + 0.02, midA - 0.3, a.z], [b.w + 0.02, midB - 0.3, b.z], [b.w + 0.02, midB + 0.3, b.z]], red);
    panel([[-a.w - 0.02, midA - 0.3, a.z], [-a.w - 0.02, midA + 0.3, a.z], [-b.w - 0.02, midB + 0.3, b.z], [-b.w - 0.02, midB - 0.3, b.z]], red);
  }
  // Engine cowling face and cabin glass.
  panel([[-0.55, 0.75, 4.6], [0.55, 0.75, 4.6], [0.55, -0.7, 4.6], [-0.55, -0.7, 4.6]], red);
  panel([[-0.8, 1.28, 2.5], [0.8, 1.28, 2.5], [0.88, 0.55, 3.3], [-0.88, 0.55, 3.3]], darkGlass);
  panel([[0.96, 1.18, 2.3], [0.96, 0.5, 2.3], [0.9, 0.5, 0.2], [0.9, 1.18, 0.2]], darkGlass);
  panel([[-0.96, 0.5, 2.3], [-0.96, 1.18, 2.3], [-0.9, 1.18, 0.2], [-0.9, 0.5, 0.2]], darkGlass);

  // High wing with red tips, slight dihedral, and lift struts.
  for (const side of [-1, 1]) {
    const rootY = 1.42, tipY = 1.78, halfSpan = 6.4;
    panel([[0, rootY, 2.2], [side * halfSpan, tipY, 1.9], [side * halfSpan, tipY, 0.1], [0, rootY, 0.1]], cream);
    panel([[0, rootY - 0.16, 0.1], [side * halfSpan, tipY - 0.16, 0.1], [side * halfSpan, tipY, 0.1], [0, rootY, 0.1]], red);
    panel([[side * (halfSpan - 1.15), tipY - 0.05, 1.94], [side * halfSpan, tipY, 1.9], [side * halfSpan, tipY, 0.1], [side * (halfSpan - 1.15), tipY - 0.05, 0.14]], red);
    strut([side * 0.8, -0.75, 1.5], [side * 3.4, rootY + 0.12, 1.35], rgb(120, 96, 80), 3);
    strut([side * 0.8, -0.75, 0.4], [side * 3.4, rootY + 0.12, 0.55], rgb(120, 96, 80), 3);
    // Navigation light: red left, green right.
    const lightPoint = projector.project(at(side * halfSpan, tipY, 1.0));
    if (!lightPoint.behind) {
      ctx.fillStyle = side < 0 ? 'rgba(255,70,60,0.95)' : 'rgba(80,255,150,0.95)';
      ctx.beginPath(); ctx.arc(lightPoint.x, lightPoint.y, 3.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Tail feathers.
  panel([[-2.5, 0.62, -5.4], [2.5, 0.62, -5.4], [2.5, 0.62, -6.5], [-2.5, 0.62, -6.5]], cream);
  panel([[-2.5, 0.62, -6.5], [2.5, 0.62, -6.5], [2.5, 0.5, -6.5], [-2.5, 0.5, -6.5]], red);
  panel([[0, 0.5, -4.6], [0, 2.35, -5.9], [0, 2.35, -6.6], [0, 0.5, -6.6]], red);
  panel([[0.06, 1.5, -5.55], [0.06, 2.3, -5.95], [0.06, 2.3, -6.55], [0.06, 1.5, -6.55]], cream);
  panel([[-0.06, 2.3, -5.95], [-0.06, 1.5, -5.55], [-0.06, 1.5, -6.55], [-0.06, 2.3, -6.55]], cream);

  // Fixed gear with tundra tyres and a tail wheel.
  for (const side of [-1, 1]) {
    strut([side * 0.7, -0.85, 2.2], [side * 1.35, -2.05, 2.0], rgb(90, 80, 78), 4);
    strut([side * 0.7, -0.85, 0.9], [side * 1.35, -2.05, 2.0], rgb(90, 80, 78), 4);
    const wheel = [];
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2;
      wheel.push([side * 1.42, -2.05 + Math.sin(angle) * 0.52, 2.0 + Math.cos(angle) * 0.52]);
    }
    panel(wheel, rgb(38, 36, 40));
    panel([[side * 1.5, -1.8, 1.75], [side * 1.5, -1.8, 2.25], [side * 1.5, -2.3, 2.25], [side * 1.5, -2.3, 1.75]], rgb(170, 168, 170));
  }
  strut([0, 0.05, -5.9], [0, -0.55, -6.2], rgb(90, 80, 78), 3);

  // Belly water tank, visible when the fireline load is aboard.
  if (plane.water > 0.03) {
    panel([[-0.62, -1.0, 2.6], [0.62, -1.0, 2.6], [0.62, -1.55, 2.2], [-0.62, -1.55, 2.2]], rgb(52, 120, 150));
    panel([[0.62, -1.0, 2.6], [0.62, -1.0, 0.2], [0.62, -1.55, 0.2], [0.62, -1.55, 2.2]], rgb(44, 104, 134));
    panel([[-0.62, -1.0, 0.2], [-0.62, -1.0, 2.6], [-0.62, -1.55, 2.2], [-0.62, -1.55, 0.2]], rgb(44, 104, 134));
    panel([[-0.62, -1.55, 2.2], [0.62, -1.55, 2.2], [0.62, -1.55, 0.2], [-0.62, -1.55, 0.2]], rgb(38, 92, 120));
  }

  drawPolygonList(ctx, projector, list);

  // Propeller: blurred disc plus two blades frozen mid-swing.
  const hub = projector.project(at(0, 0.05, 4.95));
  const discTop = projector.project(at(0, 2.15, 4.95));
  const discSide = projector.project(at(2.15, 0.05, 4.95));
  if (!hub.behind) {
    const radiusY = Math.abs(hub.y - discTop.y);
    const radiusX = Math.max(4, Math.abs(discSide.x - hub.x));
    ctx.fillStyle = `rgba(40,34,40,${0.07 + plane.throttle * 0.07})`;
    ctx.beginPath();
    ctx.ellipse(hub.x, hub.y, radiusX, radiusY, -plane.roll * 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(240,230,210,0.22)';
    ctx.lineWidth = 2;
    ctx.stroke();
    const bladeAngle = time * (6 + plane.throttle * 46);
    ctx.strokeStyle = 'rgba(46,38,36,0.45)';
    ctx.lineWidth = Math.max(2, radiusY * 0.045);
    for (const flip of [0, Math.PI]) {
      ctx.beginPath();
      ctx.moveTo(hub.x, hub.y);
      ctx.lineTo(
        hub.x + Math.cos(bladeAngle + flip) * radiusX * 0.96,
        hub.y + Math.sin(bladeAngle + flip) * radiusY * 0.96,
      );
      ctx.stroke();
    }
    ctx.fillStyle = css(shade(red, dim));
    ctx.beginPath();
    ctx.arc(hub.x, hub.y, Math.max(3, radiusY * 0.14), 0, Math.PI * 2);
    ctx.fill();
  }
}

// --- Particles and trails ----------------------------------------------------

function drawParticles(ctx, projector, particles) {
  const sorted = [...particles].sort((a, b) =>
    projector.toCamera(b).z - projector.toCamera(a).z);
  for (const particle of sorted) {
    const screen = projector.project(particle);
    if (screen.behind || screen.depth > 3000) continue;
    const lifeRatio = clamp(particle.life / particle.maxLife, 0, 1);
    const radius = clamp((particle.size / screen.depth) * projector.focal, 0.8, 90);
    if (particle.kind === 'smoke') {
      ctx.fillStyle = `rgba(74,64,72,${0.34 * lifeRatio})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(120,104,108,${0.22 * lifeRatio})`;
      ctx.beginPath(); ctx.arc(screen.x - radius * 0.3, screen.y - radius * 0.35, radius * 0.7, 0, Math.PI * 2); ctx.fill();
    } else if (particle.kind === 'dust') {
      ctx.fillStyle = `rgba(216,178,128,${0.4 * lifeRatio})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2); ctx.fill();
    } else if (particle.kind === 'water') {
      ctx.strokeStyle = `rgba(120,220,240,${0.75 * lifeRatio})`;
      ctx.lineWidth = clamp(radius * 0.5, 1, 5);
      ctx.beginPath();
      ctx.moveTo(screen.x, screen.y);
      ctx.lineTo(screen.x - particle.vx * 0.12, screen.y - particle.vy * 0.12 - radius * 1.1);
      ctx.stroke();
      ctx.fillStyle = `rgba(190,240,252,${0.8 * lifeRatio})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, Math.max(1, radius * 0.45), 0, Math.PI * 2); ctx.fill();
    } else if (particle.kind === 'splash') {
      ctx.fillStyle = `rgba(210,246,252,${0.85 * lifeRatio})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2); ctx.fill();
    } else if (particle.kind === 'ember') {
      ctx.fillStyle = `rgba(255,${150 + (lifeRatio * 80) | 0},60,${0.9 * lifeRatio})`;
      ctx.beginPath(); ctx.arc(screen.x, screen.y, Math.max(1, radius * 0.4), 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawWingtipTrails(ctx, projector, trails) {
  for (const trail of trails) {
    if (trail.length < 2) continue;
    for (let i = 1; i < trail.length; i++) {
      const a = projector.project(trail[i - 1]);
      const b = projector.project(trail[i]);
      if (a.behind || b.behind) continue;
      const fade = i / trail.length;
      ctx.strokeStyle = `rgba(255,244,226,${fade * 0.4})`;
      ctx.lineWidth = 1 + fade * 2.4;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
}

function drawBirds(ctx, projector, birds, time) {
  ctx.strokeStyle = 'rgba(40,30,48,0.8)';
  ctx.lineWidth = 2;
  for (const bird of birds) {
    const angle = bird.phase + time * bird.speed;
    const point = {
      x: bird.cx + Math.cos(angle) * bird.radius,
      y: bird.cy + Math.sin(time * 0.7 + bird.phase) * 9,
      z: bird.cz + Math.sin(angle) * bird.radius,
    };
    const screen = projector.project(point);
    if (screen.behind || screen.depth > 1600) continue;
    const size = clamp(900 / screen.depth, 2, 11);
    const flap = Math.sin(time * 7 + bird.phase * 3) * size * 0.55;
    ctx.beginPath();
    ctx.moveTo(screen.x - size, screen.y + flap);
    ctx.quadraticCurveTo(screen.x - size * 0.4, screen.y - size * 0.35, screen.x, screen.y);
    ctx.quadraticCurveTo(screen.x + size * 0.4, screen.y - size * 0.35, screen.x + size, screen.y + flap);
    ctx.stroke();
  }
}

// --- Scene assembly ----------------------------------------------------------

export function createRenderer(canvas, scenery) {
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const cameraState = {
    position: { x: 0, y: 200, z: 1400 },
    heading: 0, pitch: -0.08, roll: 0,
    initialised: false,
  };

  function angleLerp(a, b, t) {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
  }

  function computeCamera(game) {
    const plane = game.plane;
    const dt = Math.max(game.dt, 1 / 240);
    let desired;
    let desiredHeading, desiredPitch, desiredRoll;
    let focal = height * 1.02;

    if (game.state === 'menu' && !game.shotMode) {
      // Slow orbit over the river bend and town while the menu is up.
      const t = game.time * 0.045;
      const centre = { x: riverCenterX(650), y: 130, z: 650 };
      desired = {
        x: centre.x + Math.sin(t) * 560,
        y: 300 + Math.sin(game.time * 0.11) * 36,
        z: centre.z + Math.cos(t) * 560,
      };
      desiredHeading = Math.atan2(centre.x - desired.x, -(centre.z - desired.z));
      desiredPitch = -0.14;
      desiredRoll = 0;
    } else if (game.cameraMode === 'cockpit') {
      const basis = orientationBasis(plane.heading, plane.pitch, plane.roll);
      desired = {
        x: plane.x + basis.up.x * 1.72 + basis.forward.x * 0.4,
        y: plane.y + basis.up.y * 1.72 + basis.forward.y * 0.4,
        z: plane.z + basis.up.z * 1.72 + basis.forward.z * 0.4,
      };
      desiredHeading = plane.heading;
      desiredPitch = plane.pitch - 0.075;
      desiredRoll = plane.roll;
      focal = height * 0.94;
    } else {
      // Chase: behind and above, lagging gently so the camera never fights.
      const back = {
        x: Math.sin(plane.heading), z: -Math.cos(plane.heading),
      };
      const distance = 27 + clamp(plane.speed - 50, 0, 30) * 0.14;
      desired = {
        x: plane.x - back.x * distance - Math.cos(plane.heading) * (game.cameraSide ?? 0),
        y: plane.y + 6.4 - plane.pitch * 9,
        z: plane.z - back.z * distance - Math.sin(plane.heading) * (game.cameraSide ?? 0),
      };
      const groundAtCamera = heightAt(desired.x, desired.z) + 4.5;
      if (desired.y < groundAtCamera) desired.y = groundAtCamera;
      const look = {
        x: plane.x + back.x * 62,
        y: plane.y + 3.6 + plane.pitch * 26,
        z: plane.z + back.z * 62,
      };
      desiredHeading = Math.atan2(look.x - desired.x, -(look.z - desired.z));
      const horizontal = Math.hypot(look.x - desired.x, look.z - desired.z);
      desiredPitch = Math.atan2(look.y - desired.y, horizontal);
      desiredRoll = plane.roll * 0.32;
      focal = height * (1.04 - clamp((plane.speed - 45) / 90, 0, 0.16));
    }

    if (!cameraState.initialised || game.cameraSnap || game.cameraMode === 'cockpit') {
      cameraState.position = { ...desired };
      cameraState.heading = desiredHeading;
      cameraState.pitch = desiredPitch;
      cameraState.roll = desiredRoll;
      cameraState.initialised = true;
    } else {
      const posBlend = 1 - Math.exp(-dt * 4.2);
      const rotBlend = 1 - Math.exp(-dt * 5.2);
      cameraState.position.x = lerp(cameraState.position.x, desired.x, posBlend);
      cameraState.position.y = lerp(cameraState.position.y, desired.y, posBlend);
      cameraState.position.z = lerp(cameraState.position.z, desired.z, posBlend);
      cameraState.heading = angleLerp(cameraState.heading, desiredHeading, rotBlend);
      cameraState.pitch = lerp(cameraState.pitch, desiredPitch, rotBlend);
      cameraState.roll = lerp(cameraState.roll, desiredRoll, rotBlend);
    }

    // Damage and stall buffet shake the airframe, and the camera with it.
    const shakeAmount = plane.shake * 0.55 + plane.buffet * 0.3;
    const shakenPosition = {
      x: cameraState.position.x + Math.sin(game.time * 47) * shakeAmount,
      y: cameraState.position.y + Math.sin(game.time * 59 + 1.3) * shakeAmount,
      z: cameraState.position.z + Math.cos(game.time * 53) * shakeAmount,
    };

    return {
      position: shakenPosition,
      basis: orientationBasis(cameraState.heading, cameraState.pitch, cameraState.roll),
      heading: cameraState.heading,
      pitch: cameraState.pitch,
      focal,
    };
  }

  function draw(game) {
    const palette = skyPalette(game.dusk);
    const camera = computeCamera(game);
    const projector = makeProjector(camera, width, height, camera.focal);
    projector.cameraPosition = camera.position;

    drawSky(ctx, projector, palette, game.dusk, game.time);
    drawClouds(ctx, projector, scenery.clouds, palette, game.time, camera.position.x, camera.position.z);

    const list = [];
    addTerrainGrid(list, projector, palette, game.dusk, camera.position.x, camera.position.z, 6800, 230, -3.2, 60);
    addTerrainGrid(list, projector, palette, game.dusk, camera.position.x, camera.position.z, 1820, 52, 0, 0);
    addRiver(list, projector, palette, game.dusk, game.time, camera.position.z);
    addStrip(list, projector, STRIPS.town, palette, game.dusk, false);
    addStrip(list, projector, STRIPS.mesa, palette, game.dusk, true);
    addTown(list, projector, scenery, palette, game.dusk);
    addPinesAndRocks(list, projector, scenery, palette, game.dusk, camera);
    addFire(list, projector, game.mission.fireIntensity, game.time, game.dusk, camera);
    drawPolygonList(ctx, projector, list);

    drawStripLights(ctx, projector, STRIPS.town, game.dusk, game.time);
    drawStripLights(ctx, projector, STRIPS.mesa, game.dusk, game.time);

    // Rings and the objective beacon float above the terrain pass so the
    // pilot can always read the job, even through a bend in the canyon.
    if (game.state !== 'menu' || game.shotMode) {
      if (game.mission.id === 'gates') {
        RINGS.forEach((ring, index) => {
          if (index >= game.mission.ringIndex) {
            drawRing(ctx, projector, ring, index === game.mission.ringIndex, game.time, game.dusk);
          }
        });
      } else if (game.objective) {
        drawObjectiveBeacon(ctx, projector, game.objective, game.time);
      }
    }

    drawBirds(ctx, projector, scenery.birds, game.time);
    drawWingtipTrails(ctx, projector, game.trails);
    drawParticles(ctx, projector, game.particles);

    if (game.cameraMode !== 'cockpit' && game.state !== 'menu') {
      drawBushPlane(ctx, projector, game.plane, game.time, game.dusk);
    }

    // Speed lines and a soft vignette sell velocity without stealing focus.
    const speedRatio = clamp((game.plane.speed - 52) / 36, 0, 1);
    if (speedRatio > 0 && game.state === 'flying') {
      ctx.strokeStyle = `rgba(255,244,226,${speedRatio * 0.28})`;
      ctx.lineWidth = 2;
      const random = seededRandom(99);
      for (let i = 0; i < 14; i++) {
        const angle = random() * Math.PI * 2;
        const inner = 300 + random() * 180;
        const outer = inner + 60 + random() * 90 * speedRatio;
        ctx.beginPath();
        ctx.moveTo(width / 2 + Math.cos(angle) * inner, height / 2 + Math.sin(angle) * inner * 0.62);
        ctx.lineTo(width / 2 + Math.cos(angle) * outer, height / 2 + Math.sin(angle) * outer * 0.62);
        ctx.stroke();
      }
    }
    const vignette = ctx.createRadialGradient(width / 2, height / 2, height * 0.52, width / 2, height / 2, height * 1.05);
    vignette.addColorStop(0, 'rgba(20,8,24,0)');
    vignette.addColorStop(1, `rgba(20,8,24,${0.26 + game.dusk * 0.14})`);
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);

    return projector;
  }

  return { draw, ctx, width, height };
}
