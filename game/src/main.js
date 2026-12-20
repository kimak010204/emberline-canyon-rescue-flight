// Emberline — Canyon Rescue Air Service. Boot, game loop and state machine:
// menu of sorties, flight, pause, and the debrief panel. Mission rules live
// in missions.js, the aircraft in flight.js, the country in world.js.

import { buildScenery, STRIPS, FIRE, RINGS, riverCenterX, heightAt, isOverRiver, clamp } from './world.js';
import { createPlane, placePlane, stepFlight, forwardVector, heightAboveGround } from './flight.js';
import {
  SORTIES, createMission, currentObjective, checkRingPassage, insideMesaBox, formatClock, gradeForScore,
} from './missions.js';
import { createRenderer, orientationBasis } from './render.js';
import { drawHud, drawCockpit, roundedRect } from './cockpit.js';
import { createInput } from './input.js';
import { createAudio } from './audio.js';

const canvas = document.getElementById('game');
const scenery = buildScenery();
const renderer = createRenderer(canvas, scenery);
const input = createInput(canvas);
const audio = createAudio();

const game = {
  state: 'menu',
  plane: createPlane(),
  mission: createMission('free'),
  objective: null,
  particles: [],
  trails: [[], []],
  cameraMode: 'chase',
  cameraSide: 0,
  cameraSnap: true,
  time: 0,
  dt: 1 / 60,
  dusk: 0.22,
  shotMode: false,
  frozen: false,
  landingGuidance: null,
  selectedSortie: 0,
  smokeAccumulator: 0,
  boundaryWarnedAt: -99,
  scoopBannerAt: -99,
};

function showBanner(text, seconds = 4) {
  game.mission.banner = text;
  game.mission.bannerTime = seconds;
}

function startSortie(sortieId) {
  game.plane = createPlane();
  placePlane(game.plane, {
    x: STRIPS.town.x, y: STRIPS.town.elevation + 2.1, z: STRIPS.town.z + 215,
    heading: 0, pitch: 0, roll: 0, speed: 0, throttle: 0,
    fuel: 1, hull: 100, water: sortieId === 'fireline' ? 1 : 0,
    onGround: true, lastLanding: '',
  });
  game.mission = createMission(sortieId);
  game.particles = [];
  game.trails = [[], []];
  game.state = 'flying';
  game.cameraMode = 'chase';
  game.cameraSide = 0;
  game.cameraSnap = true;
  game.dusk = { gates: 0.14, fireline: 0.3, medevac: 0.42, free: 0.24 }[sortieId] ?? 0.22;
  game.objective = currentObjective(game.mission, game.plane);
}

function finishSortie(won, title, lines) {
  const mission = game.mission;
  if (mission.finished) return;
  mission.finished = true;
  mission.failed = !won;
  mission.resultTitle = title;
  mission.resultLines = lines;
  game.state = 'debrief';
  if (won) audio.fanfare();
}

function completeSortie(bonusLines) {
  const mission = game.mission;
  const hullBonus = Math.round(game.plane.hull * 3);
  const fuelBonus = Math.round(game.plane.fuel * 250);
  mission.score += hullBonus + fuelBonus;
  finishSortie(true, 'Sortie complete', [
    ...bonusLines,
    `Hull bonus +${hullBonus} · fuel bonus +${fuelBonus}`,
    `Time ${formatClock(mission.elapsed)} · score ${mission.score} · ${gradeForScore(mission.score)}`,
  ]);
}

function failSortie(reason) {
  finishSortie(false, 'Sortie failed', [
    reason,
    `Score ${game.mission.score} · time ${formatClock(game.mission.elapsed)}`,
    'The canyon keeps the lesson. Fly it again.',
  ]);
}

// --- Particles ---------------------------------------------------------------

function spawnParticle(kind, x, y, z, vx, vy, vz, life, size) {
  if (game.particles.length > 950) game.particles.shift();
  game.particles.push({ kind, x, y, z, vx, vy, vz, life, maxLife: life, size });
}

function spawnFireSmoke(dt) {
  const intensity = game.mission.fireIntensity;
  if (intensity <= 2) return;
  game.smokeAccumulator += dt * (4 + intensity * 0.16);
  while (game.smokeAccumulator >= 1) {
    game.smokeAccumulator -= 1;
    const angle = Math.random() * Math.PI * 2;
    const spread = Math.sqrt(Math.random()) * FIRE.radius * 0.7;
    const x = FIRE.x + Math.cos(angle) * spread;
    const z = FIRE.z + Math.sin(angle) * spread;
    spawnParticle('smoke', x, heightAt(x, z) + 26, z,
      2.5 + Math.random() * 2, 13 + Math.random() * 8, -1.5,
      5.5 + Math.random() * 3.5, 15 + Math.random() * 17);
    if (Math.random() < 0.4) {
      spawnParticle('ember', x, heightAt(x, z) + 12, z,
        (Math.random() - 0.5) * 6, 9 + Math.random() * 9, (Math.random() - 0.5) * 6,
        1.6 + Math.random(), 3.2);
    }
  }
}

function updateParticles(dt) {
  const mission = game.mission;
  for (const particle of game.particles) {
    particle.life -= dt;
    if (particle.kind === 'water') {
      particle.vy -= 24 * dt;
      particle.vx *= 1 - dt * 0.35;
      particle.vz *= 1 - dt * 0.35;
    } else if (particle.kind === 'smoke') {
      particle.size += dt * 7;
      particle.vx += dt * 1.1;
    } else if (particle.kind === 'dust') {
      particle.size += dt * 5;
      particle.vy -= dt * 2.2;
    } else if (particle.kind === 'splash' || particle.kind === 'ember') {
      particle.vy -= 13 * dt;
    }
    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
    particle.z += particle.vz * dt;

    if (particle.kind === 'water' && particle.y <= heightAt(particle.x, particle.z) + 1) {
      particle.life = 0;
      const fireDistance = Math.hypot(particle.x - FIRE.x, particle.z - FIRE.z);
      if (mission.id === 'fireline' && fireDistance < FIRE.radius) {
        const heart = 1 - fireDistance / FIRE.radius;
        mission.fireIntensity = Math.max(0, mission.fireIntensity - (0.16 + heart * 0.5));
        if (Math.random() < 0.3) {
          spawnParticle('splash', particle.x, particle.y + 3, particle.z,
            (Math.random() - 0.5) * 7, 7 + Math.random() * 6, (Math.random() - 0.5) * 7, 0.8, 4.5);
        }
        if (mission.fireIntensity <= 20 && mission.phase !== 'returnHome') {
          mission.phase = 'returnHome';
          mission.score += 700;
          showBanner('Fire knocked down — bring her home to the town strip', 6);
          audio.chime();
        }
      } else if (Math.random() < 0.22) {
        spawnParticle('dust', particle.x, particle.y + 2, particle.z,
          (Math.random() - 0.5) * 5, 2.5, (Math.random() - 0.5) * 5, 1.1, 5);
      }
    }
  }
  game.particles = game.particles.filter((particle) => particle.life > 0);
}

function releaseWater() {
  const plane = game.plane;
  if (plane.water <= 0.03 || plane.onGround) return;
  const forward = forwardVector(plane);
  const amount = Math.round(plane.water * 280);
  for (let i = 0; i < amount; i++) {
    const delay = i / amount;
    spawnParticle('water',
      plane.x - forward.x * delay * 14 + (Math.random() - 0.5) * 3,
      plane.y - 2.2 - delay * 3,
      plane.z - forward.z * delay * 14 + (Math.random() - 0.5) * 3,
      forward.x * plane.speed * 0.94 + (Math.random() - 0.5) * 4,
      plane.verticalSpeed - 3 - Math.random() * 3,
      forward.z * plane.speed * 0.94 + (Math.random() - 0.5) * 4,
      7, 3.4 + Math.random() * 2.4);
  }
  plane.water = 0;
  audio.release();
  showBanner('Water away', 2.2);
}

function updateWingtipTrails(dt) {
  const plane = game.plane;
  const basis = orientationBasis(plane.heading, plane.pitch, plane.roll);
  const makingTrails = !plane.onGround && Math.abs(plane.roll) > 0.5 && plane.speed > 38;
  [-6.3, 6.3].forEach((side, index) => {
    const trail = game.trails[index];
    if (makingTrails) {
      trail.push({
        x: plane.x + basis.right.x * side + basis.up.x * 1.7,
        y: plane.y + basis.right.y * side + basis.up.y * 1.7,
        z: plane.z + basis.right.z * side + basis.up.z * 1.7,
      });
      if (trail.length > 44) trail.shift();
    } else if (trail.length > 0 && Math.random() < dt * 22) {
      trail.shift();
    }
  });
}

// --- Mission logic -------------------------------------------------------------

function handleFlightEvents(events) {
  const mission = game.mission;
  const plane = game.plane;
  for (const event of events) {
    if (event.type === 'liftoff') {
      showBanner('Airborne — climb out over the river', 3);
    } else if (event.type === 'boundary') {
      if (game.time - game.boundaryWarnedAt > 8) {
        game.boundaryWarnedAt = game.time;
        showBanner('Edge of the rescue area — turn back into the canyon', 4);
      }
    } else if (event.type === 'landing') {
      audio.thud();
      for (let i = 0; i < 22; i++) {
        spawnParticle('dust', plane.x + (Math.random() - 0.5) * 8, plane.y - 1, plane.z + (Math.random() - 0.5) * 8,
          (Math.random() - 0.5) * 9, 2 + Math.random() * 3, (Math.random() - 0.5) * 9, 1.4, 5);
      }
      const gradeBonus = event.grade === 'Greased it' ? 300 : event.grade === 'Firm but fine' ? 160 : 60;
      showBanner(`${plane.lastLanding} at ${event.strip === 'town' ? 'the town strip' : 'the mesa strip'}`, 4.5);
      if (mission.id === 'medevac' && event.strip === 'mesa' && !mission.patientAboard) {
        if (insideMesaBox(event.x, event.z) && event.sink < 4.6 && event.speed < 50) {
          mission.phase = 'pickup';
          mission.pickupTimer = 0;
          mission.score += gradeBonus;
          showBanner('In the box — loading the patient, hold position', 5);
        } else {
          showBanner('Down on the mesa, but outside the box — taxi in or go around', 5);
        }
      } else if (mission.id === 'medevac' && event.strip === 'town' && mission.patientAboard) {
        mission.score += gradeBonus + 900;
        completeSortie(['Patient delivered to Emberline town', `Landing: ${event.grade.toLowerCase()}`]);
      } else if (mission.id === 'fireline' && event.strip === 'town' && mission.fireIntensity <= 20) {
        mission.score += gradeBonus;
        completeSortie(['Wildfire knocked down and the plane home safe', `Landing: ${event.grade.toLowerCase()}`]);
      } else if (mission.id === 'free') {
        mission.score += gradeBonus;
      } else {
        mission.score += Math.round(gradeBonus / 2);
      }
    } else if (event.type === 'roughLanding') {
      audio.thud();
      showBanner(plane.lastLanding, 4.5);
    } else if (event.type === 'splash') {
      audio.splash();
      showBanner(plane.lastLanding, 4.5);
      if (plane.hull <= 0) failSortie('The river took the airframe.');
    } else if (event.type === 'crash') {
      audio.thud();
      showBanner(plane.lastLanding, 5);
      if (plane.hull <= 0) failSortie('The canyon wall won that argument.');
    } else if (event.type === 'destroyed') {
      failSortie('Hull integrity gone — the sortie ends here.');
    }
  }
}

function updateMission(dt, previousPosition) {
  const mission = game.mission;
  const plane = game.plane;
  mission.elapsed += dt;
  mission.bannerTime = Math.max(0, mission.bannerTime - dt);
  game.dusk = Math.min(0.88, game.dusk + dt * 0.0035);

  if (mission.id === 'gates' && !mission.finished) {
    const passage = checkRingPassage(mission, plane, previousPosition);
    if (passage?.passed) {
      mission.ringIndex += 1;
      mission.score += 250;
      audio.chime();
      if (passage.clipped) {
        plane.hull -= 8;
        plane.shake = Math.max(plane.shake, 0.55);
        audio.thud();
        showBanner(`Clipped the rim of ring ${mission.ringIndex} — hull -8`, 3.5);
      } else {
        showBanner(`Ring ${mission.ringIndex} of ${RINGS.length} — clean through`, 3);
      }
      if (mission.ringIndex >= RINGS.length) {
        const timeBonus = Math.max(0, Math.round((260 - mission.elapsed) * 7));
        mission.score += timeBonus;
        completeSortie([`All ${RINGS.length} rescue rings threaded`, `Time bonus +${timeBonus}`]);
      }
    } else if (passage && !passage.passed) {
      showBanner('Missed the ring — circle back and thread it', 3.5);
    }
  }

  if (mission.id === 'fireline' && !mission.finished) {
    // Scoop the river: low, fast and straight over the water refills the tank.
    const scooping = !plane.onGround && isOverRiver(plane.x, plane.z) &&
      plane.y < 60 && plane.speed > 26 && plane.water < 1;
    if (scooping) {
      plane.water = Math.min(1, plane.water + dt * 0.42);
      for (let i = 0; i < 3; i++) {
        spawnParticle('splash', plane.x + (Math.random() - 0.5) * 6, plane.y - 2, plane.z + (Math.random() - 0.5) * 6,
          (Math.random() - 0.5) * 8, 5 + Math.random() * 6, (Math.random() - 0.5) * 8, 0.9, 4);
      }
      if (game.time - game.scoopBannerAt > 3) {
        game.scoopBannerAt = game.time;
        showBanner(plane.water >= 1 ? 'Tank full — back to the fire' : 'Scooping the river…', 2.4);
      }
      if (plane.water >= 1) audio.chime();
    }
    if (plane.onGround && plane.speed < 2 && mission.fireIntensity > 20) {
      plane.water = Math.min(1, plane.water + dt * 0.25);
    }
  }

  if (mission.id === 'medevac' && mission.phase === 'pickup' && !mission.patientAboard) {
    if (plane.onGround && insideMesaBox(plane.x, plane.z)) {
      mission.pickupTimer += dt;
      if (mission.pickupTimer >= 2.6) {
        mission.patientAboard = true;
        mission.phase = 'returnHome';
        mission.score += 600;
        audio.chime();
        showBanner('Patient aboard — take off and bring them home', 5.5);
      }
    } else if (!plane.onGround) {
      mission.phase = 'start';
      showBanner('Left without the patient — land in the box again', 4);
    }
  }

  if (!mission.finished && plane.hull <= 0) failSortie('Hull integrity gone.');
  if (!mission.finished && plane.fuel <= 0 && plane.onGround && plane.speed < 1.5) {
    failSortie('Out of fuel, down in the canyon.');
  }

  game.objective = currentObjective(mission, plane);
  updateLandingGuidance();
}

function updateLandingGuidance() {
  const plane = game.plane;
  game.landingGuidance = null;
  if (plane.onGround || heightAboveGround(plane) > 175) return;
  for (const strip of [STRIPS.town, STRIPS.mesa]) {
    const distance = Math.hypot(strip.x - plane.x, strip.z - plane.z);
    if (distance > 1150) continue;
    const sinkFpm = Math.round(-plane.verticalSpeed * 197);
    const speed = Math.round(plane.speed * 1.944);
    const sinkWord = sinkFpm < 450 ? 'gentle' : sinkFpm < 800 ? 'firm' : 'TOO FAST DOWN';
    game.landingGuidance =
      `FINAL · ${strip === STRIPS.town ? 'town strip' : 'mesa strip'} ${Math.round(distance)} m · ${speed} kt · sink ${sinkFpm} fpm (${sinkWord})`;
    return;
  }
}

// --- Input and state changes ---------------------------------------------------

function handlePressedKeys(codes) {
  for (const code of codes) {
    if (code !== 'PointerDown') audio.ensureStarted();
    if (game.state === 'menu') {
      const index = SORTIES.findIndex((sortie) => `Digit${sortie.key}` === code);
      if (index >= 0) game.selectedSortie = index;
      if (code === 'Enter' || code === 'NumpadEnter') startSortie(SORTIES[game.selectedSortie].id);
      if (code === 'PointerDown') {
        const mx = input.mouse.x * canvas.width;
        const my = input.mouse.y * canvas.height;
        SORTIES.forEach((sortie, i) => {
          const card = menuCardRect(i);
          if (mx >= card.x && mx <= card.x + card.w && my >= card.y && my <= card.y + card.h) {
            game.selectedSortie = i;
            startSortie(sortie.id);
          }
        });
      }
    } else if (game.state === 'flying') {
      if (code === 'KeyF') {
        game.cameraMode = game.cameraMode === 'chase' ? 'cockpit' : 'chase';
        game.cameraSnap = true;
      }
      if (code === 'Space') releaseWater();
      if (code === 'KeyP' || code === 'Escape') game.state = 'paused';
      if (code === 'KeyR') startSortie(game.mission.id);
      if (code === 'KeyM') showBanner(audio.toggleMute() ? 'Sound muted' : 'Sound on', 2);
      if (code === 'KeyV') {
        input.mouse.stickEnabled = !input.mouse.stickEnabled;
        showBanner(input.mouse.stickEnabled ? 'Mouse stick on — move to steer' : 'Mouse stick off', 2.5);
      }
    } else if (game.state === 'paused') {
      if (code === 'KeyP' || code === 'Escape' || code === 'Enter') game.state = 'flying';
      if (code === 'KeyR') startSortie(game.mission.id);
      if (code === 'KeyQ') goToMenu();
    } else if (game.state === 'debrief') {
      if (code === 'KeyR') startSortie(game.mission.id);
      if (code === 'Enter' || code === 'Escape') goToMenu();
    }
  }
}

function goToMenu() {
  game.state = 'menu';
  game.plane = createPlane();
  game.mission = createMission('free');
  game.objective = null;
  game.particles = [];
  game.trails = [[], []];
  game.dusk = 0.22;
  game.cameraSnap = true;
}

// --- Menu and overlay drawing ----------------------------------------------------

function menuCardRect(index) {
  const cardW = 292, gap = 18;
  const totalW = cardW * 4 + gap * 3;
  return { x: canvas.width / 2 - totalW / 2 + index * (cardW + gap), y: 452, w: cardW, h: 168 };
}

function drawMenu(ctx) {
  const { width, height } = canvas;
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, 'rgba(26,10,34,0.42)');
  shade.addColorStop(0.55, 'rgba(26,10,34,0.08)');
  shade.addColorStop(1, 'rgba(20,8,28,0.62)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 16;
  ctx.fillStyle = '#ffd98a';
  ctx.font = '800 84px Georgia, "Times New Roman", serif';
  ctx.fillText('EMBERLINE', width / 2, 104);
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#fff2dc';
  ctx.font = '600 25px "Segoe UI", system-ui, Arial, sans-serif';
  ctx.fillText('Canyon Rescue Air Service — golden hour, red rock, one sturdy bush plane', width / 2, 164);
  ctx.font = '500 18px "Segoe UI", system-ui, Arial, sans-serif';
  ctx.fillStyle = 'rgba(255,238,214,0.88)';
  ctx.fillText('Thread the rescue rings · drop water on the wildfire · land the mesa medevac', width / 2, 200);
  ctx.shadowBlur = 0;

  SORTIES.forEach((sortie, index) => {
    const card = menuCardRect(index);
    const selected = index === game.selectedSortie;
    roundedRect(ctx, card.x, card.y, card.w, card.h, 18);
    ctx.fillStyle = selected ? 'rgba(64,30,44,0.88)' : 'rgba(24,14,34,0.72)';
    ctx.fill();
    ctx.strokeStyle = selected ? '#ffbe5c' : 'rgba(255,205,150,0.4)';
    ctx.lineWidth = selected ? 3 : 1.5;
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffb85c';
    ctx.font = '800 15px "Segoe UI", system-ui, Arial, sans-serif';
    ctx.fillText(`PRESS ${sortie.key}`, card.x + 22, card.y + 30);
    ctx.fillStyle = '#fff4e0';
    ctx.font = '750 27px "Segoe UI", system-ui, Arial, sans-serif';
    ctx.fillText(sortie.title, card.x + 22, card.y + 64);
    ctx.fillStyle = 'rgba(255,240,222,0.92)';
    ctx.font = '500 16.5px "Segoe UI", system-ui, Arial, sans-serif';
    wrapText(ctx, sortie.brief, card.x + 22, card.y + 98, card.w - 44, 23);
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd98a';
  ctx.font = '750 21px "Segoe UI", system-ui, Arial, sans-serif';
  ctx.fillText('Press 1 / 2 / 3 / 0 to choose · Enter or click a card to fly', width / 2, 656);
  ctx.fillStyle = 'rgba(255,238,214,0.85)';
  ctx.font = '500 16px "Segoe UI", system-ui, Arial, sans-serif';
  ctx.fillText('W/S throttle · Arrow keys + A/D stick · Q/E rudder · Space drop water / brake · F cockpit · V mouse stick · M mute', width / 2, 688);
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  let cursorY = y;
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (ctx.measureText(trial).width > maxWidth && line) {
      ctx.fillText(line, x, cursorY);
      line = word;
      cursorY += lineHeight;
    } else {
      line = trial;
    }
  }
  if (line) ctx.fillText(line, x, cursorY);
}

function drawOverlayPanel(ctx, title, lines, footer) {
  const { width, height } = canvas;
  ctx.fillStyle = 'rgba(18,8,26,0.55)';
  ctx.fillRect(0, 0, width, height);
  const panelW = 640, panelH = 150 + lines.length * 38;
  const x = width / 2 - panelW / 2, y = height / 2 - panelH / 2;
  roundedRect(ctx, x, y, panelW, panelH, 22);
  ctx.fillStyle = 'rgba(34,18,40,0.94)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,190,110,0.65)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffd98a';
  ctx.font = '800 42px Georgia, "Times New Roman", serif';
  ctx.fillText(title, width / 2, y + 56);
  ctx.fillStyle = '#fff2dc';
  ctx.font = '550 20px "Segoe UI", system-ui, Arial, sans-serif';
  lines.forEach((line, index) => ctx.fillText(line, width / 2, y + 112 + index * 38));
  ctx.fillStyle = 'rgba(255,220,180,0.85)';
  ctx.font = '650 17px "Segoe UI", system-ui, Arial, sans-serif';
  ctx.fillText(footer, width / 2, y + panelH - 34);
}

// --- Composed screenshot states --------------------------------------------------
// Real gameplay states, frozen mid-sortie, so a headless capture shows the
// game exactly as a pilot would meet it.

function prefillSmoke(count, baseY) {
  for (let i = 0; i < count; i++) {
    const rise = i / count;
    const x = FIRE.x + rise * 95 + Math.sin(i * 1.7) * 16;
    const z = FIRE.z - rise * 42 + Math.cos(i * 2.3) * 13;
    game.particles.push({
      kind: 'smoke', x, y: baseY + 30 + rise * 235, z,
      vx: 3, vy: 12, vz: -1, life: 6, maxLife: 7, size: 12 + rise * 30,
    });
    if (i % 3 === 0) {
      game.particles.push({
        kind: 'ember', x: FIRE.x + Math.sin(i * 3.1) * 55, y: baseY + 18 + (i % 5) * 9,
        z: FIRE.z + Math.cos(i * 2.7) * 55, vx: 1, vy: 8, vz: 0, life: 1.6, maxLife: 2, size: 3.4,
      });
    }
  }
}

function setupShot(shotNumber) {
  game.shotMode = true;
  game.frozen = true;
  game.time = 14.2;
  game.dt = 1 / 60;
  game.state = 'flying';
  game.cameraSnap = true;
  game.particles = [];
  game.trails = [[], []];

  if (shotNumber === 1) {
    game.mission = createMission('gates');
    game.mission.elapsed = 41;
    game.mission.score = 0;
    showBanner('Canyon Gates — thread the glowing ring', 9);
    placePlane(game.plane, {
      x: riverCenterX(720), y: 152, z: 720,
      heading: -0.06, pitch: 0.035, roll: -0.31,
      speed: 54, throttle: 0.8, fuel: 0.88, hull: 100, water: 0, onGround: false,
    });
    game.cameraMode = 'chase';
    game.cameraSide = -3.5;
    game.dusk = 0.16;
  } else if (shotNumber === 2) {
    game.mission = createMission('medevac');
    game.mission.elapsed = 226;
    game.mission.score = 0;
    showBanner('Mesa strip ahead — land in the white box', 9);
    placePlane(game.plane, {
      x: -512, y: STRIPS.mesa.elevation + 57, z: STRIPS.mesa.z + 6,
      heading: -Math.PI / 2, pitch: -0.055, roll: 0.045,
      speed: 39, throttle: 0.42, fuel: 0.74, hull: 100, water: 0, onGround: false,
      verticalSpeed: -3.1,
    });
    game.cameraMode = 'cockpit';
    game.dusk = 0.34;
    game.landingGuidance = 'FINAL · mesa strip 438 m · 76 kt · sink 610 fpm (firm)';
  } else if (shotNumber === 3) {
    game.mission = createMission('fireline');
    game.mission.elapsed = 168;
    game.mission.score = 300;
    game.mission.fireIntensity = 74;
    showBanner('Water away — knock down the fire heart', 9);
    const heading = Math.atan2(FIRE.x - (-36), -(FIRE.z - 158));
    placePlane(game.plane, {
      x: -36, y: 266, z: 158,
      heading, pitch: -0.045, roll: 0.22,
      speed: 50, throttle: 0.66, fuel: 0.81, hull: 96, water: 0.34, onGround: false,
      verticalSpeed: -2.4,
    });
    game.cameraMode = 'chase';
    game.cameraSide = 9;
    game.dusk = 0.3;
    // A falling sheet of water between the plane and the flames.
    const forward = forwardVector(game.plane);
    for (let i = 0; i < 130; i++) {
      const t = i / 130;
      const spread = Math.sin(i * 12.9898) * 13 * t;
      game.particles.push({
        kind: 'water',
        x: game.plane.x + forward.x * (34 + t * 255) + spread,
        y: game.plane.y - 5 - t * t * 118 + Math.cos(i * 7.3) * 3.2,
        z: game.plane.z + forward.z * (34 + t * 255) + Math.cos(i * 9.1) * 13 * t,
        vx: forward.x * 42, vy: -6 - t * 22, vz: forward.z * 42,
        life: 5, maxLife: 6, size: 2.1 + (i % 3) * 0.7,
      });
    }
    prefillSmoke(20, heightAt(FIRE.x, FIRE.z));
  } else if (shotNumber === 4) {
    game.mission = createMission('medevac');
    game.mission.elapsed = 411;
    game.mission.score = 1250;
    game.mission.patientAboard = true;
    game.mission.phase = 'returnHome';
    showBanner('Patient aboard — final approach, town strip lit', 9);
    placePlane(game.plane, {
      x: STRIPS.town.x + 7, y: STRIPS.town.elevation + 63, z: STRIPS.town.z + 690,
      heading: -0.02, pitch: -0.06, roll: 0.05,
      speed: 37, throttle: 0.38, fuel: 0.58, hull: 94, water: 0, onGround: false,
      verticalSpeed: -2.9,
    });
    game.cameraMode = 'chase';
    game.cameraSide = 8;
    game.dusk = 0.68;
    game.landingGuidance = 'FINAL · town strip 690 m · 72 kt · sink 570 fpm (firm)';
  }
  game.objective = currentObjective(game.mission, game.plane);
  if (shotNumber !== 2 && shotNumber !== 4) game.landingGuidance = null;
}

// --- Frame loop ------------------------------------------------------------------

let lastTimestamp = performance.now();

function frame(timestamp) {
  const rawDt = Math.min(0.05, Math.max(0.001, (timestamp - lastTimestamp) / 1000));
  lastTimestamp = timestamp;
  game.dt = rawDt;

  handlePressedKeys(input.consumePressed());

  if (game.state === 'flying' && !game.frozen) {
    game.time += rawDt;
    const previousPosition = { x: game.plane.x, y: game.plane.y, z: game.plane.z };
    const events = [];
    stepFlight(game.plane, input.readControls(), rawDt, events);
    handleFlightEvents(events);
    if (game.state === 'flying') updateMission(rawDt, previousPosition);
    spawnFireSmoke(rawDt);
    updateParticles(rawDt);
    updateWingtipTrails(rawDt);
    // Dust kicked up by a fast dirt rollout.
    if (game.plane.onGround && game.plane.speed > 14 && Math.random() < rawDt * 26) {
      spawnParticle('dust', game.plane.x, game.plane.y - 1.4, game.plane.z,
        (Math.random() - 0.5) * 6, 2.4, (Math.random() - 0.5) * 6, 1.2, 5);
    }
  } else if (game.state === 'menu') {
    game.time += rawDt;
    spawnFireSmoke(rawDt);
    updateParticles(rawDt);
  }

  const projector = renderer.draw(game);
  const ctx = renderer.ctx;
  if (game.state === 'menu') {
    drawMenu(ctx);
  } else {
    if (game.cameraMode === 'cockpit') drawCockpit(ctx, canvas.width, canvas.height, game);
    drawHud(ctx, canvas.width, canvas.height, game, projector);
    if (game.state === 'paused') {
      drawOverlayPanel(ctx, 'Paused', [
        `${SORTIES.find((s) => s.id === game.mission.id)?.title ?? 'Sortie'} · score ${game.mission.score} · ${formatClock(game.mission.elapsed)}`,
        'W/S throttle · arrows/A/D stick · Q/E rudder',
        'Space drop water / brake · F camera · V mouse stick · M mute',
      ], 'P resume · R restart sortie · Q back to menu');
    } else if (game.state === 'debrief') {
      drawOverlayPanel(ctx, game.mission.resultTitle, game.mission.resultLines,
        'R fly it again · Enter back to menu');
    }
  }

  audio.update(game.plane, game.state === 'flying');
  game.cameraSnap = false;
  requestAnimationFrame(frame);
}

// Boot: a ?shot=1..4 parameter composes a frozen sortie moment; otherwise
// the menu opens over the canyon at golden hour.
const shotParam = new URLSearchParams(window.location.search).get('shot');
if (shotParam && ['1', '2', '3', '4'].includes(shotParam)) {
  setupShot(Number(shotParam));
} else {
  game.objective = null;
}
requestAnimationFrame(frame);
