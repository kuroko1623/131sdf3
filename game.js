// Speed Circuit - a top-down 2D racing game with AI opponents.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = canvas.width;
const H = canvas.height;

const speedEl = document.getElementById('speed');
const lapEl = document.getElementById('lap');
const timeEl = document.getElementById('time');
const positionEl = document.getElementById('position');
const messageEl = document.getElementById('message');
const restartBtn = document.getElementById('restart');

// ------------ Track ------------

const TRACK_WIDTH = 78;
const HALF_W = TRACK_WIDTH / 2;
const TOTAL_LAPS = 3;

// Control points define the centerline of the loop. Catmull-Rom interpolated.
const CONTROL_POINTS = [
  { x: 480, y: 90 },
  { x: 720, y: 110 },
  { x: 850, y: 220 },
  { x: 820, y: 360 },
  { x: 720, y: 470 },
  { x: 560, y: 510 },
  { x: 430, y: 430 },
  { x: 320, y: 510 },
  { x: 170, y: 480 },
  { x: 90, y: 340 },
  { x: 110, y: 200 },
  { x: 240, y: 110 },
];

let centerline = [];        // [{x, y, nx, ny}]
let trackOuter = [];
let trackInner = [];

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
}

function buildTrack() {
  centerline = [];
  const n = CONTROL_POINTS.length;
  const samples = 26;
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL_POINTS[(i - 1 + n) % n];
    const p1 = CONTROL_POINTS[i];
    const p2 = CONTROL_POINTS[(i + 1) % n];
    const p3 = CONTROL_POINTS[(i + 2) % n];
    for (let j = 0; j < samples; j++) {
      const t = j / samples;
      centerline.push(catmullRom(p0, p1, p2, p3, t));
    }
  }
  // Compute normals
  const N = centerline.length;
  for (let i = 0; i < N; i++) {
    const a = centerline[(i - 1 + N) % N];
    const b = centerline[(i + 1) % N];
    const dx = b.x - a.x, dy = b.y - a.y;
    const L = Math.hypot(dx, dy) || 1;
    centerline[i].nx = -dy / L;
    centerline[i].ny = dx / L;
  }
  trackOuter = centerline.map(p => ({ x: p.x + p.nx * HALF_W, y: p.y + p.ny * HALF_W }));
  trackInner = centerline.map(p => ({ x: p.x - p.nx * HALF_W, y: p.y - p.ny * HALF_W }));
}

// Returns { idx, t, distSq, projX, projY } for nearest point on centerline polyline.
function projectToCenterline(x, y) {
  let best = { idx: 0, t: 0, distSq: Infinity, projX: 0, projY: 0 };
  const N = centerline.length;
  for (let i = 0; i < N; i++) {
    const a = centerline[i];
    const b = centerline[(i + 1) % N];
    const dx = b.x - a.x, dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy || 1;
    let t = ((x - a.x) * dx + (y - a.y) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const d = (px - x) * (px - x) + (py - y) * (py - y);
    if (d < best.distSq) {
      best = { idx: i, t, distSq: d, projX: px, projY: py };
    }
  }
  return best;
}

// Progress in [0, 1) along the loop.
function progressFraction(proj) {
  return (proj.idx + proj.t) / centerline.length;
}

// ------------ Cars ------------

class Car {
  constructor(opts) {
    this.x = opts.x;
    this.y = opts.y;
    this.angle = opts.angle;
    this.color = opts.color;
    this.name = opts.name;
    this.isPlayer = !!opts.isPlayer;

    this.speed = 0;            // px/sec along heading
    this.length = 24;
    this.width = 12;

    // Tuning
    this.maxSpeed = opts.maxSpeed ?? 320;
    this.accel = 240;
    this.brakeForce = 380;
    this.reverseAccel = 140;
    this.maxReverse = -110;
    this.coastFriction = 70;
    this.offTrackFriction = 360;
    this.offTrackMaxSpeed = 150;
    this.steerRate = 2.8;      // radians/sec at full lock and high speed
    this.handbrakeDrag = 260;

    // Lap progress (unwrapped, in laps - starts at 0, finish at TOTAL_LAPS)
    this.lapProgress = 0;
    this._lastFrac = null;
    this.finished = false;
    this.finishTime = null;

    // For visuals
    this.skids = []; // {x, y, age}
    this.sliding = false;
  }

  get lap() {
    return Math.min(TOTAL_LAPS, Math.floor(this.lapProgress) + 1);
  }

  isOnTrack() {
    return projectToCenterline(this.x, this.y).distSq < HALF_W * HALF_W;
  }

  update(dt, input) {
    const onTrack = this.isOnTrack();
    const friction = onTrack ? this.coastFriction : this.offTrackFriction;
    const maxFwd = onTrack ? this.maxSpeed : this.offTrackMaxSpeed;

    // Throttle / brake
    if (input.forward) {
      this.speed += this.accel * dt;
    } else if (input.brake) {
      if (this.speed > 0) {
        this.speed -= this.brakeForce * dt;
        if (this.speed < 0) this.speed = 0;
      } else {
        this.speed -= this.reverseAccel * dt;
      }
    } else {
      // Coast: decay toward zero
      if (this.speed > 0) this.speed = Math.max(0, this.speed - friction * dt);
      else if (this.speed < 0) this.speed = Math.min(0, this.speed + friction * dt);
    }

    // Handbrake = strong drag + larger steer multiplier (drift-ish)
    let driftBoost = 1;
    if (input.handbrake) {
      const drag = this.handbrakeDrag * dt;
      if (this.speed > 0) this.speed = Math.max(0, this.speed - drag);
      else if (this.speed < 0) this.speed = Math.min(0, this.speed + drag);
      driftBoost = 1.6;
    }

    // Clamp speed
    if (this.speed > maxFwd) this.speed = maxFwd;
    if (this.speed < this.maxReverse) this.speed = this.maxReverse;

    // Steering scales with speed, more responsive than at zero
    const speedFactor = Math.min(1, Math.abs(this.speed) / 60);
    const dir = this.speed >= 0 ? 1 : -1;
    if (Math.abs(this.speed) > 2) {
      this.angle += input.steer * this.steerRate * speedFactor * dir * driftBoost * dt;
    }

    // Position
    const vx = Math.cos(this.angle) * this.speed;
    const vy = Math.sin(this.angle) * this.speed;
    this.x += vx * dt;
    this.y += vy * dt;

    // Sliding detection (for skid marks)
    this.sliding = (input.handbrake && Math.abs(this.speed) > 60) ||
                   (Math.abs(input.steer) > 0.4 && Math.abs(this.speed) > 220);

    if (this.sliding && Math.abs(this.speed) > 40) {
      // Drop two skid points (rear wheels)
      const back = -this.length / 2 + 2;
      const sideY = this.width / 2 - 1;
      const cos = Math.cos(this.angle), sin = Math.sin(this.angle);
      this.skids.push({ x: this.x + cos * back - sin * sideY, y: this.y + sin * back + cos * sideY, age: 0 });
      this.skids.push({ x: this.x + cos * back + sin * sideY, y: this.y + sin * back - cos * sideY, age: 0 });
    }
    // Age skids
    for (const s of this.skids) s.age += dt;
    while (this.skids.length > 240) this.skids.shift();
    this.skids = this.skids.filter(s => s.age < 6);

    this.updateLap();
  }

  updateLap() {
    if (this.finished) return;
    const proj = projectToCenterline(this.x, this.y);
    const frac = progressFraction(proj);
    if (this._lastFrac === null) {
      this._lastFrac = frac;
      return;
    }
    let delta = frac - this._lastFrac;
    // Wrap-around: finishing line crossing forward
    if (delta < -0.5) delta += 1;
    else if (delta > 0.5) delta -= 1;
    this.lapProgress += delta;
    this._lastFrac = frac;
    if (this.lapProgress >= TOTAL_LAPS) {
      this.finished = true;
    }
  }

  drawShadow(ctx) {
    ctx.save();
    ctx.translate(this.x + 2, this.y + 3);
    ctx.rotate(this.angle);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    roundRect(ctx, -this.length / 2, -this.width / 2, this.length, this.width, 3);
    ctx.fill();
    ctx.restore();
  }

  draw(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.angle);

    // Body
    ctx.fillStyle = this.color;
    roundRect(ctx, -this.length / 2, -this.width / 2, this.length, this.width, 3);
    ctx.fill();

    // Cockpit / windshield
    ctx.fillStyle = 'rgba(20, 30, 50, 0.85)';
    roundRect(ctx, -2, -this.width / 2 + 2, 7, this.width - 4, 1.5);
    ctx.fill();

    // Front bumper / nose
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(this.length / 2 - 3, -this.width / 2 + 2, 2, this.width - 4);

    // Outline
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 1;
    roundRect(ctx, -this.length / 2, -this.width / 2, this.length, this.width, 3);
    ctx.stroke();

    // Wheels
    ctx.fillStyle = '#111';
    ctx.fillRect(-this.length / 2 + 2, -this.width / 2 - 1.5, 4, 2);
    ctx.fillRect(-this.length / 2 + 2, this.width / 2 - 0.5, 4, 2);
    ctx.fillRect(this.length / 2 - 6, -this.width / 2 - 1.5, 4, 2);
    ctx.fillRect(this.length / 2 - 6, this.width / 2 - 0.5, 4, 2);

    ctx.restore();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// ------------ AI ------------

function aiInput(car, lookAhead = 22) {
  const proj = projectToCenterline(car.x, car.y);
  const N = centerline.length;
  const targetIdx = (proj.idx + lookAhead) % N;
  const target = centerline[targetIdx];

  const dx = target.x - car.x;
  const dy = target.y - car.y;
  const desiredAngle = Math.atan2(dy, dx);
  let diff = desiredAngle - car.angle;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  while (diff < -Math.PI) diff += 2 * Math.PI;

  // Steer in [-1,1]
  let steer = Math.max(-1, Math.min(1, diff * 1.6));

  // Look further ahead to estimate corner sharpness for braking
  const farIdx = (proj.idx + lookAhead + 18) % N;
  const far = centerline[farIdx];
  const farAngle = Math.atan2(far.y - target.y, far.x - target.x);
  let curveDiff = farAngle - desiredAngle;
  while (curveDiff > Math.PI) curveDiff -= 2 * Math.PI;
  while (curveDiff < -Math.PI) curveDiff += 2 * Math.PI;
  const sharpness = Math.abs(curveDiff);

  let forward = true;
  let brake = false;
  // If corner is sharp and we're fast, lift / brake
  if (sharpness > 0.55 && car.speed > car.maxSpeed * 0.7) {
    forward = false;
    brake = car.speed > car.maxSpeed * 0.85;
  }
  // If we're way off track, slow down to recover
  if (proj.distSq > HALF_W * HALF_W * 1.4 && car.speed > 120) {
    forward = false;
    brake = true;
  }

  return { forward, brake, steer, handbrake: false };
}

// ------------ Input ------------

const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' '].includes(e.key)) e.preventDefault();
  keys.add(e.key.toLowerCase());
  if (e.key.toLowerCase() === 'r') resetRace();
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.key.toLowerCase());
});

function playerInput() {
  const forward = keys.has('w') || keys.has('arrowup');
  const brake = keys.has('s') || keys.has('arrowdown');
  let steer = 0;
  if (keys.has('a') || keys.has('arrowleft')) steer -= 1;
  if (keys.has('d') || keys.has('arrowright')) steer += 1;
  const handbrake = keys.has(' ');
  return { forward, brake, steer, handbrake };
}

// ------------ Race state ------------

let cars = [];
let player = null;
let raceStartTime = 0;
let raceTime = 0;
let raceState = 'countdown'; // 'countdown' | 'racing' | 'finished'
let countdown = 3.0;
let goTimer = 0;
let lastTick = performance.now();

function resetRace() {
  buildTrack();

  // Place cars near the start (centerline index 0), staggered.
  const startIdx = 0;
  const startPoint = centerline[startIdx];
  const next = centerline[(startIdx + 1) % centerline.length];
  const dirAngle = Math.atan2(next.y - startPoint.y, next.x - startPoint.x);
  const nx = centerline[startIdx].nx;
  const ny = centerline[startIdx].ny;

  cars = [];
  // Player on outer side
  player = new Car({
    x: startPoint.x + nx * 14,
    y: startPoint.y + ny * 14,
    angle: dirAngle,
    color: '#4ea3ff',
    name: 'You',
    isPlayer: true,
    maxSpeed: 320,
  });
  cars.push(player);

  // AI 1: inner front
  const ai1Pos = centerline[(startIdx - 6 + centerline.length) % centerline.length];
  const ai1Next = centerline[(startIdx - 5 + centerline.length) % centerline.length];
  cars.push(new Car({
    x: ai1Pos.x - ai1Pos.nx * 14,
    y: ai1Pos.y - ai1Pos.ny * 14,
    angle: Math.atan2(ai1Next.y - ai1Pos.y, ai1Next.x - ai1Pos.x),
    color: '#ff5d6c',
    name: 'Red',
    maxSpeed: 295,
  }));

  // AI 2: outer back
  const ai2Pos = centerline[(startIdx - 12 + centerline.length) % centerline.length];
  const ai2Next = centerline[(startIdx - 11 + centerline.length) % centerline.length];
  cars.push(new Car({
    x: ai2Pos.x + ai2Pos.nx * 14,
    y: ai2Pos.y + ai2Pos.ny * 14,
    angle: Math.atan2(ai2Next.y - ai2Pos.y, ai2Next.x - ai2Pos.x),
    color: '#ffcb45',
    name: 'Yellow',
    maxSpeed: 305,
  }));

  // Initialize lap progress baseline
  for (const c of cars) {
    c._lastFrac = progressFraction(projectToCenterline(c.x, c.y));
  }

  raceState = 'countdown';
  countdown = 3.0;
  raceTime = 0;
  raceStartTime = 0;
  hideMessage();
}

restartBtn.addEventListener('click', resetRace);

// ------------ Collisions (car vs car) ------------

function resolveCollisions() {
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      const minD = (a.length + b.length) * 0.42; // approximate radius
      if (d > 0 && d < minD) {
        const overlap = (minD - d) / 2;
        const nx = dx / d, ny = dy / d;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;
        // Lose some speed in head-on / side hits
        a.speed *= 0.85;
        b.speed *= 0.85;
      }
    }
  }
}

// ------------ Rendering ------------

function drawTrack() {
  // Grass background already set on canvas. Add subtle pattern.
  ctx.fillStyle = '#1f3a1d';
  ctx.fillRect(0, 0, W, H);
  // Grass stripes
  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let y = 0; y < H; y += 30) {
    ctx.fillRect(0, y, W, 15);
  }

  // Track band
  const N = centerline.length;
  ctx.beginPath();
  ctx.moveTo(trackOuter[0].x, trackOuter[0].y);
  for (let i = 1; i < N; i++) ctx.lineTo(trackOuter[i].x, trackOuter[i].y);
  ctx.lineTo(trackOuter[0].x, trackOuter[0].y);
  for (let i = N - 1; i >= 0; i--) ctx.lineTo(trackInner[i].x, trackInner[i].y);
  ctx.closePath();
  ctx.fillStyle = '#3a3f4a';
  ctx.fill();

  // Track edges (curbs - red/white)
  for (let side = 0; side < 2; side++) {
    const arr = side === 0 ? trackOuter : trackInner;
    ctx.lineWidth = 3;
    ctx.lineCap = 'butt';
    for (let i = 0; i < N; i++) {
      const a = arr[i], b = arr[(i + 1) % N];
      ctx.strokeStyle = (i % 4 < 2) ? '#d8334a' : '#f5f5f5';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  // Dashed center line
  ctx.strokeStyle = 'rgba(255, 235, 110, 0.7)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 14]);
  ctx.beginPath();
  for (let i = 0; i < N; i++) {
    const p = centerline[i];
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);

  // Start / finish line: at index 0
  drawFinishLine();
}

function drawFinishLine() {
  const p = centerline[0];
  const cx = p.x, cy = p.y;
  const nx = p.nx, ny = p.ny;
  const tiles = 8;
  const tileSize = TRACK_WIDTH / tiles;
  // Draw across track (perpendicular along normal)
  const startX = cx - nx * HALF_W;
  const startY = cy - ny * HALF_W;
  const tx = -ny, ty = nx; // tangent
  for (let i = 0; i < tiles; i++) {
    for (let row = 0; row < 2; row++) {
      const black = (i + row) % 2 === 0;
      ctx.fillStyle = black ? '#0c0c0c' : '#f5f5f5';
      const x0 = startX + nx * (i * tileSize) + tx * (row * 6 - 6);
      const y0 = startY + ny * (i * tileSize) + ty * (row * 6 - 6);
      ctx.save();
      ctx.translate(x0, y0);
      ctx.rotate(Math.atan2(ny, nx));
      ctx.fillRect(0, 0, tileSize + 1, 6);
      ctx.restore();
    }
  }
}

function drawSkids(car) {
  for (const s of car.skids) {
    const alpha = Math.max(0, 1 - s.age / 6) * 0.45;
    ctx.fillStyle = `rgba(15, 15, 20, ${alpha})`;
    ctx.fillRect(s.x - 1.2, s.y - 1.2, 2.4, 2.4);
  }
}

function drawHud() {
  speedEl.textContent = Math.round(Math.abs(player.speed) * 0.8); // scale to "km/h"
  lapEl.textContent = `${player.lap} / ${TOTAL_LAPS}`;
  timeEl.textContent = raceTime.toFixed(2);

  // Position: rank by lapProgress (descending). Finished cars go by finishTime asc.
  const ranked = [...cars].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.lapProgress - a.lapProgress;
  });
  const pos = ranked.indexOf(player) + 1;
  positionEl.textContent = `${pos} / ${cars.length}`;
}

function showMessage(html) {
  messageEl.innerHTML = html;
  messageEl.classList.add('show');
}
function hideMessage() {
  messageEl.classList.remove('show');
  messageEl.innerHTML = '';
}

// ------------ Main loop ------------

function loop(now) {
  const dt = Math.min(0.04, (now - lastTick) / 1000);
  lastTick = now;

  // Update game state
  if (raceState === 'countdown') {
    countdown -= dt;
    if (countdown <= 0) {
      raceState = 'racing';
      raceStartTime = now;
      goTimer = 0.7;
      showMessage(`<div style="color:#7dffa5">GO!</div>`);
    } else {
      showMessage(`<div>${Math.ceil(countdown)}</div><span class="sub">Get ready</span>`);
    }
  } else if (raceState === 'racing') {
    if (goTimer > 0) {
      goTimer -= dt;
      if (goTimer <= 0) hideMessage();
    }
    raceTime = (now - raceStartTime) / 1000;
    // Update player
    player.update(dt, playerInput());
    // Update AI
    for (let i = 1; i < cars.length; i++) {
      cars[i].update(dt, aiInput(cars[i]));
    }
    resolveCollisions();
    // Stamp finish time
    for (const c of cars) {
      if (c.finished && c.finishTime === null) c.finishTime = raceTime;
    }
    // Check end: race ends when player finishes or all cars finish.
    if (player.finished) {
      raceState = 'finished';
      const ranked = [...cars].sort((a, b) => {
        if (a.finished && b.finished) return a.finishTime - b.finishTime;
        if (a.finished) return -1;
        if (b.finished) return 1;
        return b.lapProgress - a.lapProgress;
      });
      const pos = ranked.indexOf(player) + 1;
      const placeText = pos === 1 ? '1st - You Win!' : pos === 2 ? '2nd Place' : '3rd Place';
      showMessage(`<div>${placeText}</div><span class="sub">Time ${player.finishTime.toFixed(2)}s &middot; Press R to restart</span>`);
    }
  }

  // Render
  drawTrack();
  // Skids under cars
  for (const c of cars) drawSkids(c);
  // Shadows
  for (const c of cars) c.drawShadow(ctx);
  // Cars
  for (const c of cars) c.draw(ctx);

  drawHud();
  requestAnimationFrame(loop);
}

resetRace();
showMessage(`<div>3</div><span class="sub">Get ready</span>`);
requestAnimationFrame(loop);
