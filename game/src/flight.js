// Emberline flight model: an honest little bush plane. Throttle makes
// thrust, speed makes lift, bank makes the turn, and below stall speed the
// wing lets go with a buffet and a dropping nose. Landings are graded on
// sink rate, alignment and where the wheels actually touch.

import { clamp, lerp, heightAt, isOverRiver, stripContains, STRIPS, WORLD } from './world.js';

export const PLANE = {
  stallSpeed: 24,        // m/s, about 47 kt
  rotateSpeed: 29,
  maxSpeed: 88,
  gearHeight: 2.1,
  fuelBurnPerSecond: 0.0038,
};

export function createPlane() {
  return {
    x: STRIPS.town.x, y: STRIPS.town.elevation + PLANE.gearHeight, z: STRIPS.town.z + 210,
    heading: 0, pitch: 0, roll: 0,
    speed: 0, throttle: 0, verticalSpeed: 0,
    onGround: true, airborneTime: 0,
    fuel: 1, hull: 100, water: 0,
    buffet: 0, shake: 0, lastLanding: '',
  };
}

export function placePlane(plane, spot) {
  Object.assign(plane, spot);
  plane.verticalSpeed = spot.verticalSpeed ?? 0;
  plane.buffet = 0;
  plane.shake = 0;
}

export function forwardVector(plane) {
  const cp = Math.cos(plane.pitch);
  return {
    x: Math.sin(plane.heading) * cp,
    y: Math.sin(plane.pitch),
    z: -Math.cos(plane.heading) * cp,
  };
}

export function headingDegrees(plane) {
  const deg = (plane.heading * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

function angleDelta(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// Advance the aircraft one step. `controls` carries pilot intent in -1..1,
// `events` collects things the rest of the game should react to.
export function stepFlight(plane, controls, dt, events) {
  const authority = clamp(plane.speed / 46, 0.18, 1.15);

  // Throttle lever moves, engine answers a beat later through thrust below.
  plane.throttle = clamp(plane.throttle + controls.throttleRate * dt * 0.55, 0, 1);
  if (plane.fuel <= 0) plane.throttle = 0;
  plane.fuel = Math.max(0, plane.fuel - PLANE.fuelBurnPerSecond * (0.25 + plane.throttle) * dt);

  // Pitch and roll answer in proportion to air over the surfaces.
  const targetRoll = controls.roll * 1.05;
  plane.roll += (targetRoll - plane.roll) * Math.min(1, dt * (plane.onGround ? 6 : 3.4));
  if (plane.onGround) {
    const canRotate = plane.speed > PLANE.rotateSpeed;
    const wantPitch = canRotate ? clamp(controls.pitch, -0.05, 1) * 0.24 : 0;
    plane.pitch += (wantPitch - plane.pitch) * Math.min(1, dt * 4);
    plane.roll *= Math.max(0, 1 - dt * 5);
  } else {
    plane.pitch = clamp(plane.pitch + controls.pitch * dt * 0.85 * authority, -0.85, 0.8);
    plane.pitch += (0 - plane.pitch) * dt * 0.12; // gentle pitch stability
  }

  // Rudder yaws on the ground for taxi steering, coordinates in the air.
  const rudderRate = plane.onGround ? controls.rudder * 0.35 * clamp(plane.speed / 18, 0, 1)
                                     : controls.rudder * 0.16 * authority;
  plane.heading += rudderRate * dt;

  // Banked turn: the tilted lift vector does the steering.
  if (!plane.onGround && plane.speed > 8) {
    plane.heading += (Math.tan(plane.roll) * 9.81 / Math.max(plane.speed, 16)) * dt;
  }

  // Energy: thrust, drag, and gravity trading speed for height.
  const thrust = plane.throttle * 11.5;
  const drag = 0.002 * plane.speed * plane.speed + (plane.onGround ? 1.6 : 0.35);
  const gravityAlongPath = plane.onGround ? 0 : 9.81 * Math.sin(plane.pitch);
  plane.speed = clamp(plane.speed + (thrust - drag - gravityAlongPath) * dt, 0, PLANE.maxSpeed);
  if (plane.onGround && controls.brake) {
    plane.speed = Math.max(0, plane.speed - 13 * dt);
  }

  const forward = forwardVector(plane);
  plane.x += forward.x * plane.speed * dt;
  plane.z += forward.z * plane.speed * dt;

  const groundHere = heightAt(plane.x, plane.z);
  const overWater = isOverRiver(plane.x, plane.z);
  const surface = overWater ? WORLD.riverLevel : groundHere;

  if (plane.onGround) {
    plane.y = surface + PLANE.gearHeight;
    plane.verticalSpeed = 0;
    if (plane.speed > PLANE.rotateSpeed && plane.pitch > 0.1) {
      plane.onGround = false;
      plane.airborneTime = 0;
      events.push({ type: 'liftoff' });
    }
  } else {
    plane.airborneTime += dt;
    // Lift fades below stall speed; the sink builds and the nose drops.
    const liftRatio = clamp(plane.speed / PLANE.stallSpeed, 0, 1.25);
    const stallSink = liftRatio < 1 ? (1 - liftRatio) * 17 : 0;
    plane.buffet = liftRatio < 1 ? (1 - liftRatio) : 0;
    if (plane.buffet > 0.25) plane.pitch -= dt * 0.35 * plane.buffet;
    // Ground effect cushions the last few metres on approach.
    const heightAboveSurface = plane.y - surface;
    const groundEffect = heightAboveSurface < 9 ? (9 - heightAboveSurface) * 0.16 : 0;
    plane.verticalSpeed = plane.speed * Math.sin(plane.pitch) - stallSink + groundEffect;
    plane.y += plane.verticalSpeed * dt;

    if (plane.y <= surface + PLANE.gearHeight && plane.airborneTime > 0.4) {
      touchDown(plane, surface, overWater, events);
    }
  }

  // Keep the sortie inside the canyon country; the haze wall turns you back
  // with a warning rather than a wall of code.
  const bound = 2650;
  if (Math.abs(plane.x) > bound || Math.abs(plane.z) > bound) {
    plane.x = clamp(plane.x, -bound, bound);
    plane.z = clamp(plane.z, -bound, bound);
    events.push({ type: 'boundary' });
  }
  plane.y = Math.min(plane.y, 1150);
  plane.shake = Math.max(0, plane.shake - dt * 2.4);
}

function touchDown(plane, surface, overWater, events) {
  const sink = -plane.verticalSpeed;
  const onTown = stripContains(STRIPS.town, plane.x, plane.z);
  const onMesa = stripContains(STRIPS.mesa, plane.x, plane.z);
  const onStrip = onTown || onMesa;
  const strip = onTown ? STRIPS.town : STRIPS.mesa;
  const alignment = onStrip
    ? Math.min(Math.abs(angleDelta(plane.heading, strip.heading)),
               Math.abs(angleDelta(plane.heading, strip.heading + Math.PI)))
    : Math.PI;
  const banked = Math.abs(plane.roll);

  plane.y = surface + PLANE.gearHeight;
  plane.pitch = 0;
  plane.roll = 0;

  if (overWater && !onStrip) {
    const hard = sink > 4 || plane.speed > 46;
    plane.hull -= hard ? 55 : 22;
    plane.speed *= 0.25;
    plane.lastLanding = hard ? 'Ditched hard in the river' : 'Splashed down in the river';
    events.push({ type: 'splash', hard });
  } else if (sink > 9.5 || banked > 0.75 || (plane.speed > 62 && sink > 5)) {
    plane.hull -= 70;
    plane.speed *= 0.3;
    plane.lastLanding = 'Crashed — the airframe took it badly';
    events.push({ type: 'crash' });
  } else if (!onStrip) {
    const rough = sink > 3.2 || plane.speed > 44;
    plane.hull -= rough ? 30 : 12;
    plane.speed *= 0.45;
    plane.lastLanding = rough ? 'Rough off-strip arrival' : 'Put her down in the dirt';
    events.push({ type: 'roughLanding', rough });
  } else {
    let grade, damage = 0;
    if (sink < 1.6 && alignment < 0.16) grade = 'Greased it';
    else if (sink < 3.2 && alignment < 0.35) grade = 'Firm but fine';
    else { grade = 'Hard arrival'; damage = Math.round(6 + sink * 3.4); }
    plane.hull -= damage;
    plane.lastLanding = damage > 0 ? `${grade} — hull -${damage}` : grade;
    events.push({
      type: 'landing', strip: onTown ? 'town' : 'mesa',
      grade, damage, sink, alignment, speed: plane.speed,
      x: plane.x, z: plane.z,
    });
  }
  plane.onGround = true;
  plane.verticalSpeed = 0;
  plane.shake = Math.min(1, 0.3 + sink * 0.1);
  if (plane.hull <= 0) events.push({ type: 'destroyed' });
}

export function altitudeFeet(plane) {
  return Math.max(0, Math.round((plane.y - 15) * 3.281));
}
export function speedKnots(plane) {
  return Math.round(plane.speed * 1.944);
}
export function heightAboveGround(plane) {
  return plane.y - Math.max(heightAt(plane.x, plane.z), isOverRiver(plane.x, plane.z) ? WORLD.riverLevel : 0);
}
export { lerp };
