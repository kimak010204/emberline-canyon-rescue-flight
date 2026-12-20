// Emberline cockpit and HUD: warm backlit steam gauges you can read at a
// glance — artificial horizon, altimeter, airspeed, heading tape, fuel and
// hull — plus a compact glass strip with the same numbers in chase view.

import { clamp, lerp } from './world.js';
import { altitudeFeet, speedKnots, headingDegrees, heightAboveGround } from './flight.js';
import { formatClock } from './missions.js';

const INK = '#fff4e0';
const AMBER = '#ffb85c';
const GLASS = 'rgba(24,16,34,0.62)';
const GLASS_EDGE = 'rgba(255,196,120,0.45)';

export function roundedRect(ctx, x, y, w, h, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function glassPanel(ctx, x, y, w, h, radius = 14) {
  roundedRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = GLASS;
  ctx.fill();
  ctx.strokeStyle = GLASS_EDGE;
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

function label(ctx, text, x, y, size = 13, colour = 'rgba(255,224,178,0.85)', align = 'center', weight = 600) {
  ctx.fillStyle = colour;
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, Arial, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function bar(ctx, x, y, w, h, ratio, colour, warnBelow = 0.22) {
  roundedRect(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = 'rgba(255,240,220,0.16)';
  ctx.fill();
  const filled = clamp(ratio, 0, 1);
  if (filled > 0.01) {
    roundedRect(ctx, x, y, Math.max(h, w * filled), h, h / 2);
    ctx.fillStyle = ratio < warnBelow ? '#ff6a52' : colour;
    ctx.fill();
  }
}

// --- Heading tape ------------------------------------------------------------

function drawHeadingTape(ctx, width, plane) {
  const tapeW = 430, tapeH = 44;
  const x = width / 2 - tapeW / 2, y = 16;
  glassPanel(ctx, x, y, tapeW, tapeH, 12);
  const heading = headingDegrees(plane);
  ctx.save();
  roundedRect(ctx, x + 4, y + 4, tapeW - 8, tapeH - 8, 9);
  ctx.clip();
  const pxPerDegree = tapeW / 110;
  for (let deg = Math.floor((heading - 60) / 5) * 5; deg <= heading + 60; deg += 5) {
    const wrapped = ((deg % 360) + 360) % 360;
    const sx = width / 2 + (deg - heading) * pxPerDegree;
    const major = wrapped % 30 === 0;
    ctx.strokeStyle = 'rgba(255,240,220,0.8)';
    ctx.lineWidth = major ? 2.2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(sx, y + tapeH - 8);
    ctx.lineTo(sx, y + tapeH - (major ? 20 : 14));
    ctx.stroke();
    if (major) {
      const names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
      label(ctx, names[wrapped] ?? String(wrapped / 10).padStart(2, '0'), sx, y + 15, 15, INK);
    }
  }
  ctx.restore();
  // Centre caret and digital readout.
  ctx.fillStyle = AMBER;
  ctx.beginPath();
  ctx.moveTo(width / 2 - 8, y + tapeH + 2);
  ctx.lineTo(width / 2 + 8, y + tapeH + 2);
  ctx.lineTo(width / 2, y + tapeH + 13);
  ctx.closePath();
  ctx.fill();
  label(ctx, `HDG ${String(Math.round(heading)).padStart(3, '0')}°`, width / 2, y + tapeH + 26, 15, INK);
}

// --- Objective, score, warnings ----------------------------------------------

function drawObjective(ctx, game, projector) {
  const { mission, plane, objective } = game;
  if (!objective) return;
  const distance = Math.hypot(objective.x - plane.x, objective.z - plane.z);
  glassPanel(ctx, 18, 16, 404, 62, 14);
  label(ctx, 'OBJECTIVE', 36, 34, 12, AMBER, 'left', 700);
  label(ctx, objective.label, 36, 57, 16.5, INK, 'left', 650);
  label(ctx, `${Math.round(distance)} m`, 404, 47, 19, AMBER, 'right', 750);

  // Direction arrow: on the target when visible, clamped to the screen edge
  // with a bearing arrow when it is not.
  const screen = projector.project(objective);
  const margin = 74;
  const onScreen = !screen.behind && screen.x > margin && screen.x < projector.width - margin &&
                   screen.y > 90 && screen.y < projector.height - 130;
  if (onScreen) {
    ctx.strokeStyle = 'rgba(255,205,84,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(screen.x, screen.y, 17 + Math.sin(game.time * 4) * 2.5, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const bearing = Math.atan2(objective.x - plane.x, -(objective.z - plane.z));
    let relative = bearing - plane.heading;
    while (relative > Math.PI) relative -= Math.PI * 2;
    while (relative < -Math.PI) relative += Math.PI * 2;
    const cx = projector.width / 2 + Math.sin(relative) * (projector.width / 2 - 92);
    const cy = projector.height / 2 - Math.cos(relative) * 190 + 30;
    ctx.save();
    ctx.translate(clamp(cx, 64, projector.width - 64), clamp(cy, 110, projector.height - 170));
    ctx.rotate(relative);
    ctx.fillStyle = 'rgba(255,205,84,0.95)';
    ctx.shadowColor = 'rgba(255,180,70,0.9)';
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(0, -21);
    ctx.lineTo(14, 13);
    ctx.lineTo(0, 5);
    ctx.lineTo(-14, 13);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  void mission;
}

function drawScoreAndClock(ctx, width, game) {
  const { mission } = game;
  glassPanel(ctx, width - 236, 16, 218, 62, 14);
  label(ctx, 'SCORE', width - 218, 34, 12, AMBER, 'left', 700);
  label(ctx, String(mission.score), width - 218, 57, 21, INK, 'left', 750);
  label(ctx, 'TIME', width - 112, 34, 12, AMBER, 'left', 700);
  label(ctx, formatClock(mission.elapsed), width - 112, 57, 21, INK, 'left', 750);
}

function drawWarnings(ctx, width, height, game) {
  const { plane } = game;
  const warnings = [];
  if (plane.buffet > 0.12 && !plane.onGround) warnings.push(['STALL', '#ff5a48']);
  if (plane.fuel < 0.16 && plane.fuel > 0) warnings.push(['FUEL LOW', '#ffb85c']);
  if (plane.fuel <= 0) warnings.push(['ENGINE OUT', '#ff5a48']);
  if (plane.hull < 35) warnings.push(['HULL CRITICAL', '#ff5a48']);
  if (!plane.onGround && heightAboveGround(plane) < 26 && plane.verticalSpeed < -7) {
    warnings.push(['SINK RATE', '#ff5a48']);
  }
  warnings.forEach(([text, colour], index) => {
    const y = height * 0.3 + index * 40;
    if (Math.sin(game.time * 9) > -0.35) {
      glassPanel(ctx, width / 2 - 105, y - 17, 210, 34, 9);
      label(ctx, text, width / 2, y, 19, colour, 'center', 800);
    }
  });
}

function drawBanner(ctx, width, game) {
  const { mission } = game;
  if (mission.bannerTime <= 0 || !mission.banner) return;
  const alpha = clamp(Math.min(mission.bannerTime, 1), 0, 1);
  ctx.save();
  ctx.globalAlpha = alpha;
  const text = mission.banner;
  ctx.font = '700 27px "Segoe UI", system-ui, Arial, sans-serif';
  const w = Math.min(width - 80, ctx.measureText(text).width + 64);
  glassPanel(ctx, width / 2 - w / 2, 118, w, 52, 16);
  label(ctx, text, width / 2, 145, 26, INK, 'center', 700);
  ctx.restore();
}

// --- Chase-view glass strip ----------------------------------------------------

function drawChaseStrip(ctx, width, height, game) {
  const { plane } = game;
  const stripW = 880, stripH = 86;
  const x = width / 2 - stripW / 2, y = height - stripH - 16;
  glassPanel(ctx, x, y, stripW, stripH, 18);

  const cells = [
    ['ALT', `${altitudeFeet(plane).toLocaleString('en-US')} ft`],
    ['SPD', `${speedKnots(plane)} kt`],
    ['HDG', `${String(Math.round(headingDegrees(plane))).padStart(3, '0')}°`],
    ['V/S', `${plane.verticalSpeed >= 0 ? '+' : ''}${Math.round(plane.verticalSpeed * 197)} fpm`],
  ];
  cells.forEach(([name, value], index) => {
    const cx = x + 86 + index * 150;
    label(ctx, name, cx, y + 24, 13, AMBER, 'center', 700);
    label(ctx, value, cx, y + 56, 27, INK, 'center', 750);
    if (index > 0) {
      ctx.strokeStyle = 'rgba(255,220,180,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 75, y + 14);
      ctx.lineTo(cx - 75, y + stripH - 14);
      ctx.stroke();
    }
  });

  const barsX = x + 668;
  label(ctx, 'THR', barsX, y + 20, 12, AMBER, 'left', 700);
  bar(ctx, barsX + 44, y + 14, 128, 11, plane.throttle, '#ffc46b', -1);
  label(ctx, `${Math.round(plane.throttle * 100)}%`, barsX + 180, y + 20, 13, INK, 'left', 700);
  label(ctx, 'FUEL', barsX, y + 45, 12, AMBER, 'left', 700);
  bar(ctx, barsX + 44, y + 39, 128, 11, plane.fuel, '#7fd8c8');
  label(ctx, 'HULL', barsX, y + 70, 12, AMBER, 'left', 700);
  bar(ctx, barsX + 44, y + 64, 128, 11, plane.hull / 100, '#9fe08a', 0.35);
  if (plane.water > 0.02) {
    label(ctx, `WATER ${Math.round(plane.water * 100)}%`, barsX + 180, y + 45, 12.5, '#9fe4f4', 'left', 700);
  }
}

export function drawHud(ctx, width, height, game, projector) {
  drawHeadingTape(ctx, width, game.plane);
  drawObjective(ctx, game, projector);
  drawScoreAndClock(ctx, width, game);
  drawBanner(ctx, width, game);
  drawWarnings(ctx, width, height, game);
  if (game.cameraMode !== 'cockpit') drawChaseStrip(ctx, width, height, game);
  if (game.cameraMode !== 'cockpit') {
    label(ctx, 'W/S throttle · Arrows/A/D stick · Q/E rudder · Space drop/brake · F camera · R restart · P pause',
      width / 2, height - 8, 12, 'rgba(255,236,210,0.55)');
  }
  if (game.landingGuidance) {
    const guidanceY = game.cameraMode === 'cockpit' ? height - 286 : height - 168;
    glassPanel(ctx, width / 2 - 250, guidanceY, 500, 40, 12);
    label(ctx, game.landingGuidance, width / 2, guidanceY + 20, 18, '#b8f2c8', 'center', 700);
  }
}

// --- Cockpit dashboard ---------------------------------------------------------

function gaugeBezel(ctx, cx, cy, radius) {
  const glow = ctx.createRadialGradient(cx, cy, radius * 0.2, cx, cy, radius * 1.25);
  glow.addColorStop(0, 'rgba(255,190,110,0.34)');
  glow.addColorStop(1, 'rgba(255,190,110,0)');
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(cx, cy, radius * 1.25, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#241a20';
  ctx.beginPath(); ctx.arc(cx, cy, radius + 7, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,140,0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();
  const face = ctx.createRadialGradient(cx, cy - radius * 0.3, radius * 0.15, cx, cy, radius);
  face.addColorStop(0, '#3a2c30');
  face.addColorStop(1, '#1d151c');
  ctx.fillStyle = face;
  ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill();
}

function dialTicks(ctx, cx, cy, radius, count, majorEvery, startAngle, sweep) {
  for (let i = 0; i <= count; i++) {
    const angle = startAngle + (i / count) * sweep;
    const major = i % majorEvery === 0;
    const inner = radius * (major ? 0.78 : 0.86);
    ctx.strokeStyle = major ? INK : 'rgba(255,240,220,0.6)';
    ctx.lineWidth = major ? 2.6 : 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
    ctx.lineTo(cx + Math.cos(angle) * radius * 0.95, cy + Math.sin(angle) * radius * 0.95);
    ctx.stroke();
  }
}

function needle(ctx, cx, cy, radius, angle, colour = '#ffd98a') {
  ctx.strokeStyle = colour;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(angle) * radius * 0.18, cy - Math.sin(angle) * radius * 0.18);
  ctx.lineTo(cx + Math.cos(angle) * radius * 0.82, cy + Math.sin(angle) * radius * 0.82);
  ctx.stroke();
  ctx.fillStyle = '#120c12';
  ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,140,0.7)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

function drawAirspeedGauge(ctx, cx, cy, radius, plane) {
  gaugeBezel(ctx, cx, cy, radius);
  const knots = speedKnots(plane);
  const start = Math.PI * 0.75, sweep = Math.PI * 1.5;
  const angleFor = (kt) => start + clamp(kt / 180, 0, 1) * sweep;
  // Coloured arcs: white flap range, green normal, yellow caution, red line.
  const arcs = [[47, 85, '#e8e2d4'], [55, 130, '#63c86e'], [130, 160, '#f2c14e'], [160, 180, '#e04a3a']];
  for (const [from, to, colour] of arcs) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.88, angleFor(from), angleFor(to));
    ctx.stroke();
  }
  dialTicks(ctx, cx, cy, radius * 0.8, 18, 2, start, sweep);
  for (let kt = 0; kt <= 180; kt += 20) {
    const angle = angleFor(kt);
    label(ctx, String(kt), cx + Math.cos(angle) * radius * 0.62, cy + Math.sin(angle) * radius * 0.62, 15, INK);
  }
  needle(ctx, cx, cy, radius, angleFor(knots));
  label(ctx, 'AIRSPEED', cx, cy + radius * 0.52, 12, AMBER, 'center', 700);
  label(ctx, `${knots} kt`, cx, cy + radius * 0.74, 16, INK, 'center', 750);
}

function drawHorizonGauge(ctx, cx, cy, radius, plane) {
  gaugeBezel(ctx, cx, cy, radius);
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(-plane.roll);
  const pitchOffset = clamp(plane.pitch, -0.6, 0.6) * radius * 1.5;
  const sky = ctx.createLinearGradient(0, -radius, 0, pitchOffset);
  sky.addColorStop(0, '#4a6fb8');
  sky.addColorStop(1, '#e8a06a');
  ctx.fillStyle = sky;
  ctx.fillRect(-radius * 1.6, -radius * 1.6, radius * 3.2, radius * 1.6 + pitchOffset);
  const ground = ctx.createLinearGradient(0, pitchOffset, 0, radius);
  ground.addColorStop(0, '#a85c3c');
  ground.addColorStop(1, '#5d3040');
  ctx.fillStyle = ground;
  ctx.fillRect(-radius * 1.6, pitchOffset, radius * 3.2, radius * 1.6);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(-radius * 1.6, pitchOffset);
  ctx.lineTo(radius * 1.6, pitchOffset);
  ctx.stroke();
  // Pitch ladder.
  ctx.lineWidth = 1.8;
  for (const step of [-20, -10, 10, 20]) {
    const y = pitchOffset - step * radius * 0.026;
    const half = Math.abs(step) === 10 ? radius * 0.34 : radius * 0.2;
    ctx.beginPath();
    ctx.moveTo(-half, y);
    ctx.lineTo(half, y);
    ctx.stroke();
  }
  ctx.restore();
  // Fixed aircraft symbol and bank pointer.
  ctx.strokeStyle = '#ffd23e';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - radius * 0.62, cy);
  ctx.lineTo(cx - radius * 0.2, cy);
  ctx.lineTo(cx - radius * 0.2, cy + radius * 0.13);
  ctx.moveTo(cx + radius * 0.62, cy);
  ctx.lineTo(cx + radius * 0.2, cy);
  ctx.lineTo(cx + radius * 0.2, cy + radius * 0.13);
  ctx.stroke();
  ctx.fillStyle = '#ffd23e';
  ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();
  label(ctx, 'ATTITUDE', cx, cy + radius * 0.78, 11.5, 'rgba(255,224,178,0.9)', 'center', 700);
}

function drawAltimeterGauge(ctx, cx, cy, radius, plane) {
  gaugeBezel(ctx, cx, cy, radius);
  const feet = altitudeFeet(plane);
  dialTicks(ctx, cx, cy, radius, 50, 5, -Math.PI / 2, Math.PI * 2);
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i / 10) * Math.PI * 2;
    label(ctx, String(i), cx + Math.cos(angle) * radius * 0.68, cy + Math.sin(angle) * radius * 0.68, 17, INK);
  }
  // Long needle: hundreds. Short needle: thousands.
  needle(ctx, cx, cy, radius * 0.62, -Math.PI / 2 + ((feet % 1000) / 1000) * Math.PI * 2, '#ffb85c');
  needle(ctx, cx, cy, radius, -Math.PI / 2 + ((feet % 1000) / 1000) * Math.PI * 2);
  label(ctx, 'ALTITUDE', cx, cy - radius * 0.42, 12, AMBER, 'center', 700);
  roundedRect(ctx, cx - 44, cy + radius * 0.4, 88, 30, 6);
  ctx.fillStyle = 'rgba(10,8,14,0.85)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,140,0.5)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  label(ctx, `${feet.toLocaleString('en-US')} ft`, cx, cy + radius * 0.4 + 15, 17, '#ffd98a', 'center', 750);
}

function drawVerticalSpeedGauge(ctx, cx, cy, radius, plane) {
  gaugeBezel(ctx, cx, cy, radius);
  const fpm = clamp(plane.verticalSpeed * 197, -2000, 2000);
  dialTicks(ctx, cx, cy, radius, 20, 5, Math.PI * 0.75, Math.PI * 1.5);
  for (const mark of [-2000, -1000, 0, 1000, 2000]) {
    const angle = Math.PI * 0.75 + ((mark + 2000) / 4000) * Math.PI * 1.5;
    label(ctx, mark === 0 ? '0' : `${Math.abs(mark) / 1000}`, cx + Math.cos(angle) * radius * 0.64,
      cy + Math.sin(angle) * radius * 0.64, 13, INK);
  }
  needle(ctx, cx, cy, radius, Math.PI * 0.75 + ((fpm + 2000) / 4000) * Math.PI * 1.5);
  label(ctx, 'VERT SPEED', cx, cy + radius * 0.58, 11, AMBER, 'center', 700);
}

export function drawCockpit(ctx, width, height, game) {
  const { plane } = game;
  // Window pillars and glareshield frame the view.
  ctx.fillStyle = '#1c1218';
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(118, 0); ctx.lineTo(196, height * 0.72); ctx.lineTo(0, height);
  ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(width, 0); ctx.lineTo(width - 118, 0); ctx.lineTo(width - 196, height * 0.72); ctx.lineTo(width, height);
  ctx.closePath(); ctx.fill();
  ctx.fillRect(0, 0, width, 26);
  // Windshield sheen.
  ctx.fillStyle = 'rgba(255,230,200,0.05)';
  ctx.beginPath();
  ctx.moveTo(width * 0.3, 26); ctx.lineTo(width * 0.46, 26); ctx.lineTo(width * 0.34, height * 0.66); ctx.lineTo(width * 0.2, height * 0.66);
  ctx.closePath(); ctx.fill();

  // Engine cowling nose below the windshield, prop arc above it.
  const nose = ctx.createLinearGradient(0, height * 0.6, 0, height * 0.78);
  nose.addColorStop(0, '#c23a30');
  nose.addColorStop(1, '#7e241f');
  ctx.fillStyle = nose;
  ctx.beginPath();
  ctx.moveTo(width * 0.36, height * 0.76);
  ctx.quadraticCurveTo(width * 0.5, height * 0.62, width * 0.64, height * 0.76);
  ctx.lineTo(width * 0.68, height * 0.8);
  ctx.lineTo(width * 0.32, height * 0.8);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = `rgba(40,30,36,${0.13 + plane.throttle * 0.1})`;
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.ellipse(width / 2, height * 0.7, 148, 112, 0, Math.PI * 1.1, Math.PI * 1.9);
  ctx.stroke();

  // Dashboard panel.
  const panelY = height - 218;
  const panel = ctx.createLinearGradient(0, panelY, 0, height);
  panel.addColorStop(0, '#3d2b2c');
  panel.addColorStop(0.14, '#2b1e22');
  panel.addColorStop(1, '#171014');
  ctx.fillStyle = panel;
  ctx.beginPath();
  ctx.moveTo(90, height);
  ctx.lineTo(150, panelY + 26);
  ctx.quadraticCurveTo(width / 2, panelY - 34, width - 150, panelY + 26);
  ctx.lineTo(width - 90, height);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,196,120,0.4)';
  ctx.lineWidth = 2;
  ctx.stroke();

  const gaugeY = panelY + 104;
  drawAirspeedGauge(ctx, 308, gaugeY, 82, plane);
  drawHorizonGauge(ctx, 522, gaugeY, 88, plane);
  drawAltimeterGauge(ctx, 736, gaugeY, 82, plane);
  drawVerticalSpeedGauge(ctx, 922, gaugeY, 66, plane);

  // Right stack: fuel, hull, water and the throttle quadrant.
  const stackX = 1024;
  label(ctx, 'FUEL', stackX, panelY + 48, 13, AMBER, 'left', 700);
  bar(ctx, stackX, panelY + 60, 150, 13, plane.fuel, '#7fd8c8');
  label(ctx, 'HULL', stackX, panelY + 92, 13, AMBER, 'left', 700);
  bar(ctx, stackX, panelY + 104, 150, 13, plane.hull / 100, '#9fe08a', 0.35);
  if (plane.water > 0.02) {
    label(ctx, 'WATER', stackX, panelY + 136, 13, '#9fe4f4', 'left', 700);
    bar(ctx, stackX, panelY + 148, 150, 13, plane.water, '#62c4e8', -1);
  }
  const leverX = 1136, leverTop = panelY + 34, leverBottom = panelY + 150;
  label(ctx, 'THROTTLE', leverX + 18, panelY + 20, 12, AMBER, 'center', 700);
  roundedRect(ctx, leverX, leverTop, 36, leverBottom - leverTop, 10);
  ctx.fillStyle = 'rgba(10,8,12,0.8)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,140,0.45)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  const leverY = lerp(leverBottom - 16, leverTop + 16, plane.throttle);
  ctx.strokeStyle = '#c8b8a8';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(leverX + 18, leverBottom - 6);
  ctx.lineTo(leverX + 18, leverY);
  ctx.stroke();
  ctx.fillStyle = '#d8402f';
  ctx.beginPath();
  ctx.arc(leverX + 18, leverY, 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  ctx.arc(leverX + 12, leverY - 5, 5, 0, Math.PI * 2);
  ctx.fill();
  label(ctx, `${Math.round(plane.throttle * 100)}%`, leverX + 18, panelY + 172, 15, INK, 'center', 750);

  // Yoke, turning with the ailerons.
  ctx.save();
  ctx.translate(width / 2 - 118, height - 26);
  ctx.rotate(plane.roll * 0.85);
  ctx.strokeStyle = '#14100f';
  ctx.lineWidth = 17;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-86, -52);
  ctx.quadraticCurveTo(-40, -6, 0, 6);
  ctx.quadraticCurveTo(40, -6, 86, -52);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,205,140,0.5)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-86, -58);
  ctx.quadraticCurveTo(-40, -12, 0, 0);
  ctx.quadraticCurveTo(40, -12, 86, -58);
  ctx.stroke();
  ctx.restore();

  label(ctx, 'EMBERLINE AIR SERVICE', 308, panelY + 200, 13, 'rgba(255,205,140,0.75)', 'center', 700);
  if (plane.buffet > 0.12 && !plane.onGround) {
    label(ctx, 'STALL', 922, panelY + 206, 16, Math.sin(game.time * 9) > 0 ? '#ff5a48' : 'rgba(255,90,72,0.4)', 'center', 800);
  }
}
