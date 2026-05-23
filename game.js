// War of Dots - a Galcon-style RTS where bases produce dots and send them to fight.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const restartBtn = document.getElementById('restart');

const W = canvas.width;
const H = canvas.height;

const OWNERS = {
  NEUTRAL: 0,
  PLAYER: 1,
  ENEMY: 2,
};

const COLORS = {
  [OWNERS.NEUTRAL]: '#7a8597',
  [OWNERS.PLAYER]: '#4ea3ff',
  [OWNERS.ENEMY]: '#ff5d6c',
};

// Game state
let bases = [];
let fleets = [];
let selectedBase = null;
let dragTarget = null; // {x, y} while dragging
let lastTick = performance.now();
let aiTimer = 0;
let gameOver = false;

function rand(min, max) {
  return Math.random() * (max - min) + min;
}

function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

class Base {
  constructor(x, y, owner, count, prodRate, radius) {
    this.x = x;
    this.y = y;
    this.owner = owner;
    this.count = count;
    this.prodRate = prodRate; // dots per second
    this.radius = radius;
    this.maxCount = 200;
  }

  update(dt) {
    if (this.owner !== OWNERS.NEUTRAL && this.count < this.maxCount) {
      this.count += this.prodRate * dt;
      if (this.count > this.maxCount) this.count = this.maxCount;
    }
  }

  draw(ctx) {
    const c = COLORS[this.owner];
    // Outer halo
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.radius + 6, 0, Math.PI * 2);
    ctx.strokeStyle = c + '55';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Body
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();

    // Selection ring
    if (selectedBase === this) {
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.radius + 12, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Count text
    ctx.fillStyle = '#0b0e14';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.floor(this.count), this.x, this.y);
  }

  contains(px, py) {
    return Math.hypot(px - this.x, py - this.y) <= this.radius;
  }
}

class Fleet {
  constructor(owner, count, fromBase, toBase) {
    this.owner = owner;
    this.count = count;
    this.from = fromBase;
    this.to = toBase;
    this.x = fromBase.x;
    this.y = fromBase.y;
    this.speed = 130; // px/sec
    this.dead = false;
  }

  update(dt) {
    const dx = this.to.x - this.x;
    const dy = this.to.y - this.y;
    const d = Math.hypot(dx, dy);
    const step = this.speed * dt;
    if (d <= step + this.to.radius) {
      this.arrive();
      this.dead = true;
      return;
    }
    this.x += (dx / d) * step;
    this.y += (dy / d) * step;
  }

  arrive() {
    const target = this.to;
    if (target.owner === this.owner) {
      target.count += this.count;
    } else {
      target.count -= this.count;
      if (target.count < 0) {
        target.owner = this.owner;
        target.count = -target.count;
      }
    }
    if (target.count > target.maxCount) target.count = target.maxCount;
  }

  draw(ctx) {
    const c = COLORS[this.owner];
    // Cluster of small dots representing the fleet, scaled by count.
    const n = Math.min(12, Math.max(3, Math.floor(this.count / 6)));
    const angle = Math.atan2(this.to.y - this.y, this.to.x - this.x);
    for (let i = 0; i < n; i++) {
      const offset = (i - n / 2) * 4;
      const px = this.x + Math.cos(angle + Math.PI / 2) * offset + rand(-1, 1);
      const py = this.y + Math.sin(angle + Math.PI / 2) * offset + rand(-1, 1);
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }
    // Count label
    ctx.fillStyle = '#e6e6e6';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.floor(this.count), this.x, this.y - 12);
  }
}

function setupGame() {
  bases = [];
  fleets = [];
  selectedBase = null;
  dragTarget = null;
  gameOver = false;
  aiTimer = 0;
  statusEl.textContent = 'Drag from your blue base to attack.';

  // Player base (left)
  bases.push(new Base(120, H / 2, OWNERS.PLAYER, 30, 2.0, 28));
  // Enemy base (right)
  bases.push(new Base(W - 120, H / 2, OWNERS.ENEMY, 30, 2.0, 28));

  // Neutral bases scattered in the middle
  const neutralCount = 6;
  const placed = [bases[0], bases[1]];
  let attempts = 0;
  while (placed.length < neutralCount + 2 && attempts < 500) {
    attempts++;
    const x = rand(220, W - 220);
    const y = rand(80, H - 80);
    const r = Math.floor(rand(18, 30));
    let ok = true;
    for (const b of placed) {
      if (Math.hypot(b.x - x, b.y - y) < r + b.radius + 60) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const startCount = Math.floor(rand(10, 35));
      const prod = rand(0.6, 1.4);
      const nb = new Base(x, y, OWNERS.NEUTRAL, startCount, prod, r);
      bases.push(nb);
      placed.push(nb);
    }
  }
}

// --- Input ---
function getMouse(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height),
  };
}

function baseAt(x, y) {
  for (const b of bases) {
    if (b.contains(x, y)) return b;
  }
  return null;
}

canvas.addEventListener('mousedown', (e) => {
  if (gameOver) return;
  const m = getMouse(e);
  const b = baseAt(m.x, m.y);
  if (b && b.owner === OWNERS.PLAYER) {
    selectedBase = b;
    dragTarget = { x: m.x, y: m.y };
  }
});

canvas.addEventListener('mousemove', (e) => {
  if (selectedBase) {
    const m = getMouse(e);
    dragTarget = { x: m.x, y: m.y };
  }
});

canvas.addEventListener('mouseup', (e) => {
  if (!selectedBase) return;
  const m = getMouse(e);
  const target = baseAt(m.x, m.y);
  if (target && target !== selectedBase) {
    sendFleet(selectedBase, target);
  }
  selectedBase = null;
  dragTarget = null;
});

canvas.addEventListener('mouseleave', () => {
  selectedBase = null;
  dragTarget = null;
});

restartBtn.addEventListener('click', setupGame);

function sendFleet(from, to) {
  const sendCount = Math.floor(from.count / 2);
  if (sendCount < 1) return;
  from.count -= sendCount;
  fleets.push(new Fleet(from.owner, sendCount, from, to));
}

// --- Simple AI: every few seconds, pick weakest neighbor and attack from strongest base ---
function updateAI(dt) {
  aiTimer -= dt;
  if (aiTimer > 0) return;
  aiTimer = rand(1.4, 2.6);

  const myBases = bases.filter((b) => b.owner === OWNERS.ENEMY);
  if (myBases.length === 0) return;

  // Pick strongest base with > 20 dots
  myBases.sort((a, b) => b.count - a.count);
  const source = myBases[0];
  if (source.count < 20) return;

  // Pick best target: weakest non-enemy base, weighted by distance
  const candidates = bases.filter((b) => b.owner !== OWNERS.ENEMY);
  if (candidates.length === 0) return;

  let best = null;
  let bestScore = -Infinity;
  for (const t of candidates) {
    const d = dist(source, t);
    // Lower count + closer = better. Prefer player bases when AI is strong.
    const playerBonus = t.owner === OWNERS.PLAYER && source.count > t.count + 15 ? 30 : 0;
    const score = -t.count - d * 0.05 + playerBonus;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }

  if (best && source.count > best.count * 1.1) {
    sendFleet(source, best);
  }
}

function checkVictory() {
  if (gameOver) return;
  const playerOwns = bases.some((b) => b.owner === OWNERS.PLAYER);
  const playerInFlight = fleets.some((f) => f.owner === OWNERS.PLAYER);
  const enemyOwns = bases.some((b) => b.owner === OWNERS.ENEMY);
  const enemyInFlight = fleets.some((f) => f.owner === OWNERS.ENEMY);

  if (!enemyOwns && !enemyInFlight) {
    gameOver = true;
    statusEl.textContent = 'Victory. You wiped them out.';
  } else if (!playerOwns && !playerInFlight) {
    gameOver = true;
    statusEl.textContent = 'Defeat. Press Restart to try again.';
  }
}

// --- Render helpers ---
function drawDragLine() {
  if (!selectedBase || !dragTarget) return;
  ctx.beginPath();
  ctx.moveTo(selectedBase.x, selectedBase.y);
  ctx.lineTo(dragTarget.x, dragTarget.y);
  ctx.strokeStyle = '#ffffff77';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 6]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Highlight valid target if hovering one
  const hover = baseAt(dragTarget.x, dragTarget.y);
  if (hover && hover !== selectedBase) {
    ctx.beginPath();
    ctx.arc(hover.x, hover.y, hover.radius + 8, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffffaa';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawHudOverlay() {
  // Tally in corners
  const playerTotal = bases
    .filter((b) => b.owner === OWNERS.PLAYER)
    .reduce((s, b) => s + Math.floor(b.count), 0);
  const enemyTotal = bases
    .filter((b) => b.owner === OWNERS.ENEMY)
    .reduce((s, b) => s + Math.floor(b.count), 0);

  ctx.font = 'bold 13px sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = COLORS[OWNERS.PLAYER];
  ctx.fillText(`You: ${playerTotal}`, 12, 10);
  ctx.textAlign = 'right';
  ctx.fillStyle = COLORS[OWNERS.ENEMY];
  ctx.fillText(`Enemy: ${enemyTotal}`, W - 12, 10);
}

// --- Main loop ---
function loop(now) {
  const dt = Math.min(0.05, (now - lastTick) / 1000);
  lastTick = now;

  if (!gameOver) {
    for (const b of bases) b.update(dt);
    for (const f of fleets) f.update(dt);
    fleets = fleets.filter((f) => !f.dead);
    updateAI(dt);
    checkVictory();
  }

  // Render
  ctx.clearRect(0, 0, W, H);
  for (const b of bases) b.draw(ctx);
  for (const f of fleets) f.draw(ctx);
  drawDragLine();
  drawHudOverlay();

  requestAnimationFrame(loop);
}

setupGame();
requestAnimationFrame(loop);
