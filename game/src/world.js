// Emberline world: a seeded red-rock canyon carved by a turquoise river,
// flat-topped mesas, two dirt strips, a riverside town and a wildfire slope.
// Everything here is deterministic — the same seed always builds the same
// country, so a sortie can be learned, not just survived.

export const WORLD = {
  seed: 20261220,
  riverLevel: 23,
  sunDirection: normalize3(-0.78, 0.34, -0.3),
};

export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function lerp(a, b, t) { return a + (b - a) * t; }
export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
export function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

// Small seeded generator (mulberry32) so scenery never depends on chance.
export function seededRandom(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Value noise over a hashed integer lattice — smooth, cheap, repeatable.
function latticeHash(ix, iz) {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(WORLD.seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
export function valueNoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = latticeHash(ix, iz), b = latticeHash(ix + 1, iz);
  const c = latticeHash(ix, iz + 1), d = latticeHash(ix + 1, iz + 1);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sz) * 2 - 1;
}

// The river wanders north–south; the canyon is carved around this line.
export function riverCenterX(z) {
  return 430 * Math.sin(z * 0.00085) + 170 * Math.sin(z * 0.0021 + 1.7);
}

const MESAS = [
  { x: -950, z: -700, radius: 470, height: 338 },   // medevac mesa
  { x: 1280, z: -420, radius: 540, height: 362 },
  { x: -1380, z: 680, radius: 500, height: 332 },
  { x: 1340, z: 1800, radius: 520, height: 352 },
  { x: -760, z: -1820, radius: 640, height: 372 },
  { x: 1560, z: 760, radius: 520, height: 344 },
  { x: -1720, z: -420, radius: 560, height: 356 },
  { x: 420, z: -2280, radius: 700, height: 386 },
];

// Dirt strips: centre, heading (radians, 0 = north), size and elevation.
export const STRIPS = {
  town: { name: 'Emberline Town Strip', x: 560, z: 980, heading: 0, length: 560, width: 48, elevation: 46 },
  mesa: { name: 'Mesa Top Strip', x: -950, z: -700, heading: Math.PI / 2, length: 480, width: 46, elevation: 340 },
};

export const FIRE = { x: -430, z: -260, radius: 120 };
export const TOWN = { x: 740, z: 1020, radius: 270, elevation: 44 };

// Rescue rings strung low over the river, northbound.
export const RINGS = [
  { z: 450, offset: 0, y: 152 },
  { z: 100, offset: -55, y: 140 },
  { z: -250, offset: 60, y: 166 },
  { z: -600, offset: -40, y: 148 },
  { z: -950, offset: 55, y: 178 },
  { z: -1300, offset: -60, y: 156 },
  { z: -1650, offset: 35, y: 188 },
  { z: -2000, offset: 0, y: 208 },
].map((ring) => ({ x: riverCenterX(ring.z) + ring.offset, y: ring.y, z: ring.z, radius: 38 }));

function stripLocal(strip, x, z) {
  const dx = x - strip.x, dz = z - strip.z;
  const fx = Math.sin(strip.heading), fz = -Math.cos(strip.heading);
  const rx = Math.cos(strip.heading), rz = Math.sin(strip.heading);
  return { along: dx * fx + dz * fz, across: dx * rx + dz * rz };
}

export function stripContains(strip, x, z, padAlong = 0, padAcross = 0) {
  const local = stripLocal(strip, x, z);
  return Math.abs(local.along) <= strip.length / 2 + padAlong &&
         Math.abs(local.across) <= strip.width / 2 + padAcross;
}

export function heightAt(x, z) {
  const riverDistance = Math.abs(x - riverCenterX(z));
  const canyon = smoothstep(95, 800, riverDistance);
  const floor = 15 + 5 * valueNoise(x * 0.01, z * 0.01);
  const plateau = 252 + 58 * valueNoise(x * 0.0016 + 9, z * 0.0016) +
                  26 * valueNoise(x * 0.006, z * 0.006 + 4);
  let height = lerp(floor, plateau, Math.pow(canyon, 1.3));

  // Benches on the canyon walls: partial terracing reads as rock strata.
  const wall = 4 * canyon * (1 - canyon);
  if (wall > 0.02) {
    const step = 27;
    height = lerp(height, Math.round(height / step) * step, 0.42 * wall);
  }

  // Flat-topped mesas rise out of the plateau.
  for (const mesa of MESAS) {
    const q = Math.hypot(x - mesa.x, z - mesa.z) / mesa.radius;
    if (q < 1.25) {
      const cap = lerp(120, mesa.height, smoothstep(1.18, 0.66, q));
      height = Math.max(height, cap + 6 * valueNoise(x * 0.008, z * 0.008));
    }
  }

  // The town bench is graded flat so houses and the strip sit level.
  const townQ = Math.hypot(x - TOWN.x, z - TOWN.z) / TOWN.radius;
  if (townQ < 1.6) height = lerp(height, TOWN.elevation, smoothstep(1.55, 0.8, townQ));

  // Strips are graded flat with a soft shoulder into the surrounding rock.
  for (const strip of [STRIPS.town, STRIPS.mesa]) {
    const local = stripLocal(strip, x, z);
    const da = Math.max(0, Math.abs(local.along) - strip.length / 2);
    const dc = Math.max(0, Math.abs(local.across) - strip.width / 2);
    const outside = Math.hypot(da, dc);
    if (outside < 130) height = lerp(height, strip.elevation, smoothstep(130, 12, outside));
  }
  return height;
}

export function slopeAt(x, z) {
  const e = 14;
  const dx = heightAt(x + e, z) - heightAt(x - e, z);
  const dz = heightAt(x, z + e) - heightAt(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

export function isOverRiver(x, z) {
  return Math.abs(x - riverCenterX(z)) < 62;
}

// --- Scenery: buildings, pines, rocks, clouds, birds (all seeded) --------

export function buildScenery() {
  const random = seededRandom(WORLD.seed);
  const buildings = [];
  const roofTones = ['#8a4a38', '#6e3b4a', '#a05a3a', '#5d4a63', '#93503c'];
  const wallTones = ['#e8d3ae', '#dfc39c', '#e4cdb4', '#d9b48c', '#e9dcc0'];
  for (let i = 0; i < 30; i++) {
    const bx = 660 + random() * 230;
    const bz = 830 + random() * 400;
    if (Math.abs(bx - 770) < 26) continue; // keep the main street clear
    buildings.push({
      x: bx, z: bz,
      w: 16 + random() * 20, d: 14 + random() * 18, h: 9 + random() * 15,
      turn: (random() - 0.5) * 0.24,
      wall: wallTones[(random() * wallTones.length) | 0],
      roof: roofTones[(random() * roofTones.length) | 0],
      lit: random() > 0.35,
    });
  }

  const pines = [];
  let guard = 0;
  while (pines.length < 540 && guard++ < 7000) {
    const x = (random() - 0.5) * 4600;
    const z = (random() - 0.5) * 5000;
    const h = heightAt(x, z);
    if (h < 26 || h > 348) continue;
    if (isOverRiver(x, z)) continue;
    if (stripContains(STRIPS.town, x, z, 90, 90)) continue;
    if (stripContains(STRIPS.mesa, x, z, 90, 90)) continue;
    if (Math.hypot(x - TOWN.x, z - TOWN.z) < 240) continue;
    if (slopeAt(x, z) > 0.85) continue;
    pines.push({ x, z, y: h, size: 9 + random() * 9, tone: random() });
  }

  const rocks = [];
  guard = 0;
  while (rocks.length < 170 && guard++ < 3000) {
    const x = (random() - 0.5) * 4400;
    const z = (random() - 0.5) * 4800;
    const h = heightAt(x, z);
    if (h < 26 || isOverRiver(x, z)) continue;
    if (stripContains(STRIPS.town, x, z, 60, 60)) continue;
    if (stripContains(STRIPS.mesa, x, z, 60, 60)) continue;
    rocks.push({ x, z, y: h, size: 4 + random() * 11, turn: random() * Math.PI * 2, tone: random() });
  }

  const clouds = [];
  for (let i = 0; i < 46; i++) {
    clouds.push({
      x: (random() - 0.5) * 7000, z: (random() - 0.5) * 7000,
      y: 620 + random() * 260, scale: 130 + random() * 240, puff: random(),
    });
  }

  const birds = [];
  for (let i = 0; i < 9; i++) {
    birds.push({
      cx: riverCenterX(-400 + i * 170) + (random() - 0.5) * 240,
      cz: -700 + i * 190, cy: 240 + random() * 130,
      radius: 90 + random() * 130, speed: 0.05 + random() * 0.05, phase: random() * 6.28,
    });
  }

  return { buildings, pines, rocks, clouds, birds };
}
