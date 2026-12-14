// VERAN Lance — original controller for battle.training (Armor)
// Squad: 2x MBT + 2x scout. Scouts take flank objectives early and spot;
// MBTs hold the centre / support, focus fire, halt-to-fire, kite at range.
"use strict";
const FP = 65536;
let H = null;            // hello payload
let W = 128, Ht = 128;
let passable = null;     // Uint8Array
let fields = [];         // BFS distance field per objective
let spawnField = null;   // BFS field to enemy spawn
let centreIdx = -1;
let lastSeen = new Map(); // enemy id -> {x,y,tick,kind,hpFrac}
let unitState = new Map(); // id -> {blockedTicks, evadeUntil, evadeDir}

function tileOf(v) { return Math.floor(v / FP); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function angDiff(a, b) { let d = (a - b) % 4096; if (d > 2048) d -= 4096; if (d < -2048) d += 4096; return d; }
function angTo(dx, dy) { return Math.round(Math.atan2(dy, dx) * 4096 / (Math.PI * 2)); }
function dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }

function bfs(sx, sy) {
  const dist = new Int32Array(W * Ht).fill(-1);
  const q = new Int32Array(W * Ht);
  let qh = 0, qt = 0;
  // seed nearest passable tile if objective tile itself is blocked
  let seed = -1;
  outer: for (let r = 0; r < 8; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = sx + dx, y = sy + dy;
      if (x < 0 || y < 0 || x >= W || y >= Ht) continue;
      if (passable[y * W + x]) { seed = y * W + x; break outer; }
    }
  }
  if (seed < 0) return dist;
  dist[seed] = 0; q[qt++] = seed;
  while (qh < qt) {
    const cur = q[qh++], cx = cur % W, cy = (cur / W) | 0, d = dist[cur] + 1;
    if (cx > 0 && passable[cur - 1] && dist[cur - 1] < 0) { dist[cur - 1] = d; q[qt++] = cur - 1; }
    if (cx < W - 1 && passable[cur + 1] && dist[cur + 1] < 0) { dist[cur + 1] = d; q[qt++] = cur + 1; }
    if (cy > 0 && passable[cur - W] && dist[cur - W] < 0) { dist[cur - W] = d; q[qt++] = cur - W; }
    if (cy < Ht - 1 && passable[cur + W] && dist[cur + W] < 0) { dist[cur + W] = d; q[qt++] = cur + W; }
  }
  return dist;
}

// Next waypoint (tile coords, floats) following a BFS gradient toward the field source.
function gradientStep(field, ux, uy, lookAhead) {
  let cx = clamp(tileOf(ux), 0, W - 1), cy = clamp(tileOf(uy), 0, Ht - 1);
  let best = field[cy * W + cx];
  if (best <= 0) return null;
  let bx = cx, by = cy;
  for (let step = 0; step < lookAhead; step++) {
    let improved = false;
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const nx = bx + dx, ny = by + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= Ht) continue;
      const d = field[ny * W + nx];
      if (d >= 0 && d < best) { best = d; bx = nx; by = ny; improved = true; }
    }
    if (!improved || best === 0) break;
  }
  return [bx + 0.5, by + 0.5];
}

// Rough line-of-sight: blocked by ruin/building tiles or a high ridge.
function losClear(ax, ay, bx, by) {
  const steps = 24;
  const ha = H.map.heights[clamp(tileOf(ay), 0, Ht - 1) * W + clamp(tileOf(ax), 0, W - 1)];
  const hb = H.map.heights[clamp(tileOf(by), 0, Ht - 1) * W + clamp(tileOf(bx), 0, W - 1)];
  for (let i = 2; i < steps - 1; i++) {
    const t = i / steps;
    const x = clamp(tileOf(ax + (bx - ax) * t), 0, W - 1);
    const y = clamp(tileOf(ay + (by - ay) * t), 0, Ht - 1);
    const terr = H.map.terrain[y * W + x];
    if (terr === 6 || terr === 8) return false;
    const hgt = H.map.heights[y * W + x];
    const line = ha + (hb - ha) * t + 26; // eye height allowance
    if (hgt > line) return false;
  }
  return true;
}

function driveToward(u, txTiles, tyTiles, speedFrac) {
  const dx = txTiles * FP - u.x, dy = tyTiles * FP - u.y;
  const want = angTo(dx, dy);
  const diff = angDiff(want, u.heading);
  const steer = clamp(Math.round(diff * 90), -FP, FP);
  let throttle;
  const ad = Math.abs(diff);
  if (ad > 900) throttle = Math.round(FP * 0.25 * speedFrac);
  else if (ad > 450) throttle = Math.round(FP * 0.6 * speedFrac);
  else throttle = Math.round(FP * speedFrac);
  return { throttle, steer };
}

globalThis.controller = {
  draft(h) { return ["mbt", "mbt", "scout", "scout"]; },

  hello(h) {
    H = h; W = h.map.width; Ht = h.map.height;
    passable = new Uint8Array(W * Ht);
    const ts = h.rules.terrainSpeed;
    for (let i = 0; i < W * Ht; i++) passable[i] = ts[h.map.terrain[i]] > 0 ? 1 : 0;
    fields = h.objectives.map(o => bfs(tileOf(o.x), tileOf(o.y)));
    const es = h.map.spawns[1 - h.side];
    spawnField = bfs(es[0], es[1]);
    // centre objective = closest to map centre
    let bestD = 1e18; centreIdx = -1;
    h.objectives.forEach((o, i) => {
      const d = dist2(o.x, o.y, W * FP / 2, Ht * FP / 2);
      if (d < bestD) { bestD = d; centreIdx = i; }
    });
    lastSeen = new Map(); unitState = new Map();
  },

  tick(o) {
    if (!o.canMove) return { units: o.units.filter(u => u.alive).map(u => ({ id: u.id })) };
    const rules = H.rules;
    const mine = o.units.filter(u => u.alive);
    const contacts = o.contacts || [];
    for (const c of contacts) lastSeen.set(c.id, { x: c.x, y: c.y, tick: o.tick, kind: c.kind, hpFrac: c.hpFrac, heading: c.heading, speed: c.speed });
    for (const [id, s] of lastSeen) if (o.tick - s.tick > 400) lastSeen.delete(id);

    const flankIdx = H.objectives.map((_, i) => i).filter(i => i !== centreIdx);
    const scouts = mine.filter(u => u.kind === "scout");
    const mbts = mine.filter(u => u.kind === "mbt");
    const orders = [];

    // Focus-fire target: armed, lowest effective hp, prefer visible to many
    function pickTarget(u, maxRangeTiles) {
      let best = null, bestScore = 1e18;
      for (const c of contacts) {
        const d = Math.sqrt(dist2(u.x, u.y, c.x, c.y)) / FP;
        if (d > maxRangeTiles + 6) continue;
        const armed = c.kind !== "drone" && c.kind !== "engineer";
        let score = c.hpFrac / FP * 100 + d * 1.2 + (armed ? 0 : 60);
        if (c.kind === "artillery" || c.kind === "missile") score -= 25;
        if (score < bestScore) { bestScore = score; best = c; }
      }
      return best;
    }

    for (const u of mine) {
      const spec = rules.units[u.kind];
      const rangeTiles = spec.gun.maxRange / FP;
      const st = unitState.get(u.id) || { blockedTicks: 0, evadeUntil: 0, evadeDir: 1 };
      unitState.set(u.id, st);
      if (u.blocked) st.blockedTicks++; else st.blockedTicks = 0;

      const order = { id: u.id };
      const target = pickTarget(u, rangeTiles);
      let moveGoal = null;   // [xTiles, yTiles] direct steering goal
      let field = null;      // BFS field to follow
      let speed = 1;
      let holdPosition = false;

      // --- decide movement goal by role ---
      if (u.kind === "scout") {
        const idx = scouts.indexOf(u);
        const myFlank = flankIdx.length ? flankIdx[idx % flankIdx.length] : centreIdx;
        const obj = o.objectives[myFlank];
        const dObj = Math.sqrt(dist2(u.x, u.y, obj.x, obj.y)) / FP;
        const radiusTiles = obj.radius / FP;
        const enemyNear = contacts.some(c => c.kind !== "drone" && dist2(u.x, u.y, c.x, c.y) < (16 * FP) ** 2);
        if (obj.owner === o.side && !enemyNear && o.tick > 1800 && idx === 0) { // v2: keep one scout anchoring flank
          // flank secured: scout ahead toward centre / enemy side to spot
          field = fields[centreIdx];
          if (Math.sqrt(dist2(u.x, u.y, H.objectives[centreIdx].x, H.objectives[centreIdx].y)) / FP < radiusTiles + 6) holdPosition = true;
        } else if (dObj > radiusTiles * 0.7) {
          field = fields[myFlank];
        } else {
          holdPosition = true; // sit on the point
          if (enemyNear && u.hp < u.maxHp * 0.45) { holdPosition = false; field = fields[centreIdx]; }
        }
      } else { // mbt
        const idx = mbts.indexOf(u);
        // both MBTs converge on centre, offset laterally; if no centre fight, support weaker flank
        const obj = o.objectives[centreIdx];
        const dObj = Math.sqrt(dist2(u.x, u.y, obj.x, obj.y)) / FP;
        const radiusTiles = obj.radius / FP;
        const centreContested = obj.state === "contested" || obj.owner !== o.side;
        if (dObj > radiusTiles + 2) field = fields[centreIdx];
        else if (centreContested) { field = fields[centreIdx]; if (dObj < radiusTiles * 0.8) holdPosition = true; }
        else {
          // centre held: push toward enemy spawn to hunt / pressure, but stay grouped
          const lead = o.score[o.side] - o.score[1 - o.side];
          // v2: do not abandon centre for spawn push unless lead is decisive
          if (lead > 8000 && idx === 0) field = spawnField;
          else holdPosition = true;
        }
        // lateral offset so the two MBTs don't stack
        if (field && idx === 1) speed = 0.92;
      }

      // --- combat positioning overrides ---
      let canFire = false;
      if (target) {
        const d = Math.sqrt(dist2(u.x, u.y, target.x, target.y)) / FP;
        const clear = losClear(u.x, u.y, target.x, target.y);
        const ideal = u.kind === "mbt" ? 22 : 13;
        if (d < rangeTiles * 0.97 && clear && u.reload === 0) canFire = true;
        if (u.kind === "mbt") {
          if (d < 15) { // too close: back off toward our side while turret stays on target
            const away = Math.atan2(u.y - target.y, u.x - target.x);
            moveGoal = [u.x / FP + Math.cos(away) * 10, u.y / FP + Math.sin(away) * 10];
            field = null; holdPosition = false;
          } else if (d > rangeTiles * 0.9 || !clear) {
            moveGoal = [target.x / FP, target.y / FP]; field = null; holdPosition = false;
          } else if (u.reload > 0 && d > ideal) {
            moveGoal = [target.x / FP, target.y / FP]; field = null;
          }
        } else { // scout: keep distance, don't duel MBTs head-on
          if (d < 12) {
            const away = Math.atan2(u.y - target.y, u.x - target.x) + 0.7 * st.evadeDir;
            moveGoal = [u.x / FP + Math.cos(away) * 10, u.y / FP + Math.sin(away) * 10];
            field = null; holdPosition = false;
          }
        }
      }

      // dodge incoming artillery
      for (const inc of (o.incoming || [])) {
        if (dist2(u.x, u.y, inc.x, inc.y) < (5 * FP) ** 2) {
          const away = Math.atan2(u.y - inc.y, u.x - inc.x) + Math.PI / 2;
          moveGoal = [u.x / FP + Math.cos(away) * 8, u.y / FP + Math.sin(away) * 8];
          field = null; holdPosition = false; canFire = false;
        }
      }

      // --- movement order ---
      if (canFire) {
        order.throttle = 0; // halt to fire: no move dispersion
        order.steer = 0;
        if (u.kind === "scout") { // gun rides hull: face target
          const diff = angDiff(angTo(target.x - u.x, target.y - u.y), u.heading);
          order.steer = clamp(Math.round(diff * 90), -FP, FP);
          if (Math.abs(diff) > 120) canFire = false;
        }
      } else if (st.blockedTicks > 25) {
        order.throttle = -Math.round(FP * 0.6);
        order.steer = FP * st.evadeDir;
        if (st.blockedTicks > 45) { st.blockedTicks = 0; st.evadeDir *= -1; }
      } else if (holdPosition) {
        order.throttle = 0; order.steer = 0;
        // face likely enemy approach (toward enemy spawn)
        const es = H.map.spawns[1 - o.side];
        const diff = angDiff(angTo(es[0] * FP - u.x, es[1] * FP - u.y), u.heading);
        order.steer = clamp(Math.round(diff * 60), -FP, FP);
      } else {
        let goal = moveGoal;
        if (!goal && field) goal = gradientStep(field, u.x, u.y, 3);
        if (goal) {
          // separation from allies
          let gx = goal[0], gy = goal[1];
          for (const a of mine) {
            if (a.id === u.id || a.kind === "drone") continue;
            const d2 = dist2(u.x, u.y, a.x, a.y);
            if (d2 < (3.2 * FP) ** 2 && d2 > 0) {
              const d = Math.sqrt(d2) / FP;
              gx += (u.x - a.x) / FP / d * 1.6;
              gy += (u.y - a.y) / FP / d * 1.6;
            }
          }
          const mv = driveToward(u, gx, gy, speed);
          order.throttle = mv.throttle; order.steer = mv.steer;
        } else { order.throttle = 0; order.steer = 0; }
      }

      // --- aim & fire (lead the target) ---
      if (target) {
        const d = Math.sqrt(dist2(u.x, u.y, target.x, target.y)) / FP;
        const shellTilesPerTick = spec.gun.shellSpeed / FP;
        const flightTicks = shellTilesPerTick > 0 ? d / shellTilesPerTick : 0;
        const tvx = Math.cos(target.heading * Math.PI * 2 / 4096) * target.speed;
        const tvy = Math.sin(target.heading * Math.PI * 2 / 4096) * target.speed;
        const aimX = Math.round(target.x + tvx * flightTicks);
        const aimY = Math.round(target.y + tvy * flightTicks);
        order.aimAt = [aimX, aimY];
        if (canFire) {
          // friendly-fire check: no ally near the firing line
          let laneClear = true;
          for (const a of mine) {
            if (a.id === u.id || a.kind === "drone") continue;
            const vx = target.x - u.x, vy = target.y - u.y;
            const len2 = vx * vx + vy * vy;
            if (!len2) continue;
            const t = clamp(((a.x - u.x) * vx + (a.y - u.y) * vy) / len2, 0, 1);
            const px = u.x + vx * t, py = u.y + vy * t;
            if (t > 0.05 && t < 0.98 && dist2(a.x, a.y, px, py) < (1.4 * FP) ** 2) { laneClear = false; break; }
          }
          if (laneClear) order.fire = [aimX, aimY];
        }
      } else if (u.kind === "mbt") {
        // turret toward last seen enemy or enemy spawn
        let aim = null, freshest = -1;
        for (const s of lastSeen.values()) if (s.tick > freshest) { freshest = s.tick; aim = s; }
        if (aim) order.aimAt = [Math.round(aim.x), Math.round(aim.y)];
      }

      orders.push(order);
    }
    return { units: orders };
  },
};
