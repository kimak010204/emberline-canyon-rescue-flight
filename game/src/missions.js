// Emberline sorties: three jobs for a canyon rescue service plus free
// flight. Each sortie is a small chain of objectives with a score, a clock
// and honest ways to fail — fuel, hull and the ground all vote.

import { RINGS, STRIPS, FIRE, riverCenterX } from './world.js';

export const SORTIES = [
  {
    id: 'gates', key: '1', title: 'Canyon Gates',
    brief: 'Thread 8 rescue rings low over the river, in order, against the clock.',
    detail: 'Take off north from the town strip. Each ring pays 250; a fast, clean run pays more.',
  },
  {
    id: 'fireline', key: '2', title: 'Fireline Drop',
    brief: 'Carry a water load to the wildfire, knock the flames down, then land.',
    detail: 'Space releases the load. Miss the heart and you can scoop the river low to refill.',
  },
  {
    id: 'medevac', key: '3', title: 'Mesa Medevac',
    brief: 'Land in the marked box on the mesa-top strip, pick up the patient, bring them home.',
    detail: 'Gentle touchdown inside the box, then the same care back at the town strip.',
  },
  {
    id: 'free', key: '0', title: 'Free Flight',
    brief: 'Golden hour, a full tank and the whole canyon. No clock, no score to chase.',
    detail: 'Practise landings on both strips, skim the river, watch the light go.',
  },
];

export function createMission(sortieId) {
  const mission = {
    id: sortieId,
    phase: 'start',
    score: 0,
    elapsed: 0,
    ringIndex: 0,
    fireIntensity: 100,
    patientAboard: false,
    pickupTimer: 0,
    banner: '',
    bannerTime: 0,
    finished: false,
    failed: false,
    resultTitle: '',
    resultLines: [],
  };
  if (sortieId === 'gates') mission.banner = 'Take off north — first ring over the river';
  if (sortieId === 'fireline') mission.banner = 'Tank full — climb out and head for the smoke column';
  if (sortieId === 'medevac') mission.banner = 'Patient waiting on the mesa — take off north';
  if (sortieId === 'free') mission.banner = 'Free flight — the canyon is yours';
  mission.bannerTime = 6;
  return mission;
}

// Where the pilot should point the nose right now, and what to call it.
export function currentObjective(mission, plane) {
  if (mission.id === 'gates') {
    const ring = RINGS[Math.min(mission.ringIndex, RINGS.length - 1)];
    return {
      x: ring.x, y: ring.y, z: ring.z, ring: true, radius: ring.radius,
      label: `Ring ${Math.min(mission.ringIndex + 1, RINGS.length)} of ${RINGS.length}`,
    };
  }
  if (mission.id === 'fireline') {
    if (mission.fireIntensity > 20) {
      return {
        x: FIRE.x, y: 190, z: FIRE.z, ring: false, radius: FIRE.radius,
        label: plane.water > 0.05 ? 'Drop water on the fire heart' : 'Scoop the river low to refill',
      };
    }
    return {
      x: STRIPS.town.x, y: STRIPS.town.elevation + 30, z: STRIPS.town.z, ring: false, radius: 60,
      label: 'Fire down — land at the town strip',
    };
  }
  if (mission.id === 'medevac') {
    if (!mission.patientAboard) {
      return {
        x: STRIPS.mesa.x, y: STRIPS.mesa.elevation + 26, z: STRIPS.mesa.z, ring: false, radius: 55,
        label: 'Land in the mesa touchdown box',
      };
    }
    return {
      x: STRIPS.town.x, y: STRIPS.town.elevation + 30, z: STRIPS.town.z, ring: false, radius: 60,
      label: 'Patient aboard — land at town',
    };
  }
  return {
    x: riverCenterX(plane.z - 600), y: 180, z: plane.z - 600, ring: false, radius: 80,
    label: 'Free flight — explore the canyon',
  };
}

export function objectiveDistance(mission, plane) {
  const target = currentObjective(mission, plane);
  return Math.hypot(target.x - plane.x, target.z - plane.z);
}

// Ring passage: crossing the ring plane inside the hoop counts; clipping
// the rim costs hull and still counts, because the canyon is unforgiving
// enough already.
export function checkRingPassage(mission, plane, previous) {
  if (mission.id !== 'gates' || mission.ringIndex >= RINGS.length) return null;
  const ring = RINGS[mission.ringIndex];
  const before = previous.z - ring.z;
  const after = plane.z - ring.z;
  if (before === 0 || Math.sign(before) === Math.sign(after)) return null;
  const radial = Math.hypot(plane.x - ring.x, plane.y - ring.y);
  if (radial <= ring.radius) return { passed: true, clipped: false, radial };
  if (radial <= ring.radius + 9) return { passed: true, clipped: true, radial };
  return { passed: false, clipped: false, radial };
}

// The touchdown box on the mesa strip, marked in white on the dirt.
export function mesaTouchdownBox() {
  return { x: STRIPS.mesa.x, z: STRIPS.mesa.z, halfLength: 85, halfWidth: 19 };
}

export function insideMesaBox(x, z) {
  const box = mesaTouchdownBox();
  return Math.abs(x - box.x) <= box.halfLength && Math.abs(z - box.z) <= box.halfWidth;
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function gradeForScore(score) {
  if (score >= 2600) return 'Canyon legend';
  if (score >= 2000) return 'Rescue ace';
  if (score >= 1400) return 'Steady hand';
  if (score >= 800) return 'Getting the feel';
  return 'Alive to fly again';
}
