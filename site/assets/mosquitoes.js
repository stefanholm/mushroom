(() => {
  'use strict';

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }

  const canvas = document.createElement('canvas');
  canvas.id = 'nr-forest-insects';
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    width: '100vw',
    height: '100vh',
    pointerEvents: 'none',
    zIndex: '9998',
  });
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let W = window.innerWidth;
  let H = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  function resize() {
    W = window.innerWidth;
    H = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const angleDiff = (a, b) => {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  // =========================================================
  // 1. FINARE, MINDRE DAMMPARTIKLAR / ORBS (subtila)
  // =========================================================
  const orbCount = W >= 760 ? 11 : 6;
  const orbs = [];
  for (let i = 0; i < orbCount; i++) {
    const isSoftOrb = i < Math.ceil(orbCount * 0.36);
    orbs.push({
      x: rand(0, W),
      y: rand(0, H),
      r: isSoftOrb ? rand(4.4, 8.4) : rand(1.4, 3.0),
      vx: rand(-4.5, 5.5),
      vy: rand(-7.5, -2.2),
      baseAlpha: isSoftOrb ? rand(0.11, 0.19) : rand(0.16, 0.28),
      phase: rand(0, Math.PI * 2),
      pulseSpeed: rand(0.4, 0.85),
      swayAmp: rand(4.0, 9.5),
      swaySpeed: rand(0.25, 0.58),
    });
  }

  function updateAndRenderOrbs(dt, now) {
    const t = now * 0.001;
    for (const o of orbs) {
      o.x += (o.vx + Math.sin(t * o.swaySpeed + o.phase) * o.swayAmp) * dt;
      o.y += o.vy * dt;

      const pad = o.r * 2 + 12;
      if (o.y < -pad) {
        o.y = H + pad;
        o.x = rand(0, W);
      } else if (o.y > H + pad) {
        o.y = -pad;
      }
      if (o.x < -pad) o.x = W + pad;
      else if (o.x > W + pad) o.x = -pad;

      const breathe = 0.55 + 0.45 * Math.sin(t * o.pulseSpeed + o.phase);
      const a = o.baseAlpha * breathe;

      const g = ctx.createRadialGradient(o.x, o.y, 0, o.x, o.y, o.r);
      g.addColorStop(0, `rgba(246, 238, 212, ${a.toFixed(3)})`);
      g.addColorStop(0.42, `rgba(232, 236, 220, ${(a * 0.46).toFixed(3)})`);
      g.addColorStop(1, 'rgba(210, 218, 208, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // =========================================================
  // 2. SPORADISK, SMAKFULL GULDGLANS PÅ GULDRAMAR
  // =========================================================
  const gleamSelector = '.brand-emblem, .family-tab.active, .sp-hero-box, .sp-hero-icon, aside.sp-cta-card, .btn-primary';
  const rimSelector = '.pricing-card, .price-card, [class*="pricing"] > div, [class*="price"] > div';
  let lastGleamEl = null;

  function triggerSporadicGleam() {
    if (!document.hidden) {
      // 1. Subtilt kantglitter på någon synlig kortram (ca 65% chans per cykel)
      const rimEls = Array.from(document.querySelectorAll(rimSelector)).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 120 && r.bottom > 0 && r.top < window.innerHeight;
      });
      if (rimEls.length && Math.random() < 0.65) {
        const rPick = rimEls[Math.floor(Math.random() * rimEls.length)];
        const isProCard = /pro|2027|mest komplett/i.test(rPick.textContent || '');
        rPick.style.setProperty('--nr-glitter-deg', `${Math.round(rand(15, 340))}deg`);
        rPick.classList.remove('nr-rim-glitter', 'is-pro', 'is-standard');
        void rPick.offsetWidth;
        rPick.classList.add('nr-rim-glitter', isProCard ? 'is-pro' : 'is-standard');
        setTimeout(() => {
          rPick.classList.remove('nr-rim-glitter', 'is-pro', 'is-standard');
        }, 1550);
      }

      // 2. Sporadisk guldglimt på befintliga guldramar
      const candidates = Array.from(document.querySelectorAll(gleamSelector)).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 20 && r.height > 20 && r.bottom > 0 && r.top < window.innerHeight;
      });
      if (candidates.length) {
        const pool = candidates.length > 1 ? candidates.filter((el) => el !== lastGleamEl) : candidates;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        lastGleamEl = pick;
        pick.classList.remove('nr-gleam-run');
        void pick.offsetWidth;
        pick.classList.add('nr-gleam-run');
        setTimeout(() => pick.classList.remove('nr-gleam-run'), 1600);
      }
    }
    setTimeout(triggerSporadicGleam, Math.round(rand(7500, 15000)));
  }
  setTimeout(triggerSporadicGleam, Math.round(rand(1800, 3200)));

  // =========================================================
  // 3. SMÄLLFLÄCKAR
  // =========================================================
  const splats = [];

  function addSplat(x, y, angle, scale) {
    const droplets = [];
    const n = 5 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2);
      const d = rand(4.0, 11.5) * scale;
      droplets.push({
        dx: Math.cos(a) * d,
        dy: Math.sin(a) * d,
        r: rand(0.7, 1.8) * scale,
      });
    }
    splats.push({ x, y, angle, scale, age: 0, life: 14.0, droplets });
  }

  function renderSplats(dt) {
    for (let i = splats.length - 1; i >= 0; i--) {
      const s = splats[i];
      s.age += dt;
      if (s.age >= s.life) {
        splats.splice(i, 1);
        continue;
      }

      const fade = s.age > s.life - 4.0 ? clamp((s.life - s.age) / 4.0, 0, 1) : 1;
      const pop = clamp(s.age / 0.08, 0.35, 1);

      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.globalAlpha = fade * 0.72;

      const grad = ctx.createRadialGradient(0, 0, 0.5, 0, 0, 8.8 * s.scale * pop);
      grad.addColorStop(0, 'rgba(44, 42, 38, 0.82)');
      grad.addColorStop(0.55, 'rgba(56, 53, 48, 0.48)');
      grad.addColorStop(1, 'rgba(36, 34, 30, 0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0, 7.6 * s.scale * pop, 5.6 * s.scale * pop, s.angle, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(52, 49, 44, 0.64)';
      for (const d of s.droplets) {
        ctx.beginPath();
        ctx.arc(d.dx * pop, d.dy * pop, d.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.rotate(s.angle);
      ctx.scale(s.scale * 0.82, s.scale * 0.82);
      ctx.fillStyle = 'rgba(176, 178, 176, 0.22)';
      ctx.beginPath();
      ctx.ellipse(-1.0, -2.8, 3.9, 1.35, -0.4, 0, Math.PI * 2);
      ctx.ellipse(-1.3, 2.6, 3.5, 1.2, 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(24, 24, 23, 0.84)';
      ctx.beginPath();
      ctx.ellipse(-0.6, 0, 3.5, 1.95, 0.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // =========================================================
  // 4. ENDA SKOGSFLUGAN (glesa besök, nedtonad, diffus skugga)
  // =========================================================
  function spawnEdgePoint() {
    const pad = 74;
    const side = Math.floor(Math.random() * 4);
    if (side === 0) return { x: -pad, y: rand(H * 0.22, H * 0.78), angle: rand(-0.25, 0.25) };
    if (side === 1) return { x: W + pad, y: rand(H * 0.22, H * 0.78), angle: Math.PI + rand(-0.25, 0.25) };
    if (side === 2) return { x: rand(W * 0.22, W * 0.78), y: -pad, angle: Math.PI / 2 + rand(-0.25, 0.25) };
    return { x: rand(W * 0.22, W * 0.78), y: H + pad, angle: -Math.PI / 2 + rand(-0.25, 0.25) };
  }

  function pickInteriorWaypoint(fromX, fromY) {
    const minDist = Math.min(W, H) * 0.28;
    let best = { x: rand(W * 0.22, W * 0.78), y: rand(H * 0.22, H * 0.78) };
    for (let i = 0; i < 10; i++) {
      const p = { x: rand(W * 0.18, W * 0.82), y: rand(H * 0.18, H * 0.82) };
      if (Math.hypot(p.x - fromX, p.y - fromY) >= minDist) return p;
      best = p;
    }
    return best;
  }

  function pickExitPoint(fromX, fromY, heading) {
    const dist = Math.hypot(W, H) * 0.9;
    const exitAng = heading + rand(-0.35, 0.35);
    return {
      x: fromX + Math.cos(exitAng) * dist,
      y: fromY + Math.sin(exitAng) * dist,
    };
  }

  function pickFlySpot() {
    const r = Math.random();
    if (r < 0.38) return { x: rand(W * 0.14, W * 0.30), y: rand(H * 0.22, H * 0.78) };
    if (r < 0.76) return { x: rand(W * 0.70, W * 0.86), y: rand(H * 0.22, H * 0.78) };
    return { x: rand(W * 0.26, W * 0.74), y: rand(H * 0.22, H * 0.76) };
  }

  const fly = {
    state: 'absent',
    timer: rand(14.0, 26.0), // Lugn start — dyker bara upp då och då
    x: -80,
    y: -80,
    z: 0.5,
    zTarget: 0.6,
    vx: 0,
    vy: 0,
    angle: 0,
    scale: 1.48,
    seed: rand(0, 1000),
    wingPhase: 0,
    wpX: W * 0.5,
    wpY: H * 0.5,
    passesLeft: 1,
    hasLanded: false,
    targetX: W * 0.5,
    targetY: H * 0.5,
    exitX: -120,
    exitY: -120,
    stepCooldown: 1.4,
    stepLeft: 0,
    stepSpeed: 0,
    scrollAccum: 0,
    spookTimer: 0,
  };

  function startLeaving(f) {
    const ex = pickExitPoint(f.x, f.y, f.angle);
    f.exitX = ex.x;
    f.exitY = ex.y;
    f.state = 'leaving';
    f.timer = 9.0;
  }

  function launchFromLanded(f, speedMin, speedMax) {
    const launch = f.angle + rand(-0.75, 0.75);
    f.state = 'takeoff';
    f.timer = rand(0.45, 0.72);
    f.vx = Math.cos(launch) * rand(speedMin, speedMax);
    f.vy = Math.sin(launch) * rand(speedMin, speedMax);
    f.zTarget = rand(0.75, 1.65);
    f.scrollAccum = 0;
    f.spookTimer = 0;
  }

  function updateFly(f, dt, now) {
    f.timer -= dt;

    if (f.state === 'absent') {
      if (f.timer <= 0) {
        const sp = spawnEdgePoint();
        const wp = pickInteriorWaypoint(sp.x, sp.y);
        f.x = sp.x;
        f.y = sp.y;
        f.wpX = wp.x;
        f.wpY = wp.y;
        f.angle = Math.atan2(wp.y - sp.y, wp.x - sp.x);
        const speed = rand(152, 192);
        f.vx = Math.cos(f.angle) * speed;
        f.vy = Math.sin(f.angle) * speed;
        f.z = rand(0.25, 1.35);
        f.zTarget = rand(0.18, 1.75);
        f.scale = rand(1.42, 1.56);
        f.passesLeft = Math.random() < 0.28 ? 2 : 1;
        f.hasLanded = false;
        f.scrollAccum = 0;
        f.spookTimer = 0;
        f.state = 'flying';
        f.timer = rand(4.5, 7.5);
      }
      return;
    }

    if (f.state === 'flying') {
      const t = now * 0.001 + f.seed;
      const dx = f.wpX - f.x;
      const dy = f.wpY - f.y;
      const dist = Math.hypot(dx, dy);

      const sway = Math.sin(t * 2.4) * 0.28 + Math.cos(t * 4.7) * 0.12;
      const desiredAng = Math.atan2(dy, dx) + sway * clamp(dist / 160, 0.15, 1.0);
      const cruise = 158 + Math.sin(t * 3.4) * 28;

      const steerRate = Math.min(1, dt * 6.8);
      f.vx += (Math.cos(desiredAng) * cruise - f.vx) * steerRate;
      f.vy += (Math.sin(desiredAng) * cruise - f.vy) * steerRate;
      f.x += f.vx * dt;
      f.y += f.vy * dt;

      if (Math.random() < dt * 0.52) {
        if (f.z > 0.85) {
          f.zTarget = rand(0.12, 0.52);
        } else {
          f.zTarget = Math.random() < 0.48 ? rand(1.65, 2.35) : rand(0.75, 1.45);
        }
      }
      const waveZ = Math.sin(t * 1.4) * 0.14;
      const desiredZ = clamp(f.zTarget + waveZ, 0.08, 2.38);
      f.z += (desiredZ - f.z) * Math.min(1, dt * 1.55);

      f.angle += angleDiff(f.angle, Math.atan2(f.vy, f.vx)) * Math.min(1, dt * 9.0);
      f.wingPhase += dt * 165;

      if (dist < 48 || f.timer <= 0) {
        f.passesLeft -= 1;
        if (f.passesLeft > 0) {
          const nextWp = pickInteriorWaypoint(f.x, f.y);
          f.wpX = nextWp.x;
          f.wpY = nextWp.y;
          f.timer = rand(4.5, 7.0);
        } else if (!f.hasLanded && Math.random() < 0.55) {
          const spot = pickFlySpot();
          f.targetX = spot.x;
          f.targetY = spot.y;
          f.state = 'approaching';
          f.timer = rand(4.0, 6.0);
        } else {
          startLeaving(f);
        }
      }
      return;
    }

    if (f.state === 'approaching') {
      const dx = f.targetX - f.x;
      const dy = f.targetY - f.y;
      const dist = Math.hypot(dx, dy);
      const t = now * 0.001 + f.seed;

      const swirl = clamp(dist / 150, 0, 1) * 0.28 * Math.sin(t * 3.6);
      const dir = Math.atan2(dy, dx) + swirl;
      const speed = clamp(dist * 2.05, 34, 168);

      f.vx += (Math.cos(dir) * speed - f.vx) * Math.min(1, dt * 5.2);
      f.vy += (Math.sin(dir) * speed - f.vy) * Math.min(1, dt * 5.2);
      f.x += f.vx * dt;
      f.y += f.vy * dt;

      const zGoal = clamp((dist - 8) / 145, 0, 0.72);
      f.z += (zGoal - f.z) * Math.min(1, dt * 3.8);

      f.angle += angleDiff(f.angle, Math.atan2(f.vy, f.vx)) * Math.min(1, dt * 9.0);
      f.wingPhase += dt * 145;

      if (dist < 9 && f.z < 0.04) {
        f.z = 0;
        f.vx = 0;
        f.vy = 0;
        f.hasLanded = true;
        f.scrollAccum = 0;
        f.spookTimer = 0;
        f.state = 'landed';
        f.timer = rand(2.8, 5.8);
        f.stepCooldown = rand(0.9, 2.0);
        f.stepLeft = 0;
      } else if (f.timer <= 0) {
        startLeaving(f);
      }
      return;
    }

    if (f.state === 'landed') {
      f.z = 0;

      if (f.spookTimer > 0) {
        f.spookTimer -= dt;
        if (f.spookTimer <= 0) {
          launchFromLanded(f, 138, 178);
          return;
        }
      }

      if (f.stepLeft > 0) {
        f.stepLeft -= dt;
        f.x = clamp(f.x + Math.cos(f.angle) * f.stepSpeed * dt, 32, W - 32);
        f.y = clamp(f.y + Math.sin(f.angle) * f.stepSpeed * dt, 32, H - 32);
      } else {
        f.stepCooldown -= dt;
        if (f.stepCooldown <= 0) {
          f.stepCooldown = rand(1.1, 2.4);
          if (Math.random() < 0.45) {
            f.angle += rand(-0.55, 0.55);
            f.stepLeft = rand(0.12, 0.24);
            f.stepSpeed = rand(28, 46);
          }
        }
      }

      if (f.timer <= 0) {
        launchFromLanded(f, 125, 160);
      }
      return;
    }

    if (f.state === 'takeoff') {
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += (f.zTarget - f.z) * Math.min(1, dt * 4.8);
      f.angle += angleDiff(f.angle, Math.atan2(f.vy, f.vx)) * Math.min(1, dt * 11.0);
      f.wingPhase += dt * 175;

      if (f.timer <= 0) {
        startLeaving(f);
      }
      return;
    }

    if (f.state === 'leaving') {
      const dx = f.exitX - f.x;
      const dy = f.exitY - f.y;
      const t = now * 0.001 + f.seed;
      const dir = Math.atan2(dy, dx) + Math.sin(t * 3.2) * 0.12;
      const speed = 198;

      f.vx += (Math.cos(dir) * speed - f.vx) * Math.min(1, dt * 4.8);
      f.vy += (Math.sin(dir) * speed - f.vy) * Math.min(1, dt * 4.8);
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += (2.15 - f.z) * Math.min(1, dt * 2.1);

      f.angle += angleDiff(f.angle, Math.atan2(f.vy, f.vx)) * Math.min(1, dt * 10.0);
      f.wingPhase += dt * 170;

      if (f.x < -140 || f.x > W + 140 || f.y < -140 || f.y > H + 140 || f.timer <= 0) {
        f.state = 'absent';
        // Lång lugn paus mellan besöken (1–2 minuter)
        f.timer = rand(65.0, 125.0);
      }
    }
  }

  function drawFlyWing(isShadow, len, wid) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.28, -wid * 0.62, len * 0.82, -wid * 0.56, len, -wid * 0.04);
    ctx.bezierCurveTo(len * 0.94, wid * 0.56, len * 0.42, wid * 0.72, 0, wid * 0.24);
    ctx.closePath();

    if (isShadow) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      ctx.fill();
      return;
    }

    const wg = ctx.createLinearGradient(0, -wid * 0.4, len, wid * 0.5);
    wg.addColorStop(0, 'rgba(146, 148, 146, 0.22)');
    wg.addColorStop(0.5, 'rgba(176, 178, 176, 0.13)');
    wg.addColorStop(1, 'rgba(158, 160, 158, 0.08)');
    ctx.fillStyle = wg;
    ctx.fill();

    ctx.strokeStyle = 'rgba(38, 38, 38, 0.42)';
    ctx.lineWidth = 0.42;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.28, -wid * 0.58, len * 0.80, -wid * 0.52, len * 0.98, -wid * 0.04);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(60, 60, 58, 0.24)';
    ctx.lineWidth = 0.24;
    ctx.beginPath();
    ctx.moveTo(len * 0.10, 0.04);
    ctx.quadraticCurveTo(len * 0.55, -wid * 0.16, len * 0.92, 0.04);
    ctx.moveTo(len * 0.14, 0.14);
    ctx.quadraticCurveTo(len * 0.52, wid * 0.20, len * 0.82, wid * 0.26);
    ctx.stroke();
  }

  function drawFlyShape(f, isShadow) {
    const flying = f.z > 0.03;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (!flying) {
      ctx.strokeStyle = isShadow ? 'rgba(0, 0, 0, 0.70)' : '#1a1a19';
      ctx.lineWidth = isShadow ? 0.8 : 0.56;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(1.8, side * 1.4);
        ctx.lineTo(3.1, side * 2.6);
        ctx.moveTo(0.2, side * 1.8);
        ctx.lineTo(0.1, side * 3.1);
        ctx.moveTo(-1.6, side * 1.7);
        ctx.lineTo(-3.1, side * 2.9);
        ctx.stroke();
      }
    }

    if (isShadow) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.86)';
      ctx.beginPath();
      ctx.ellipse(-2.9, 0, 3.4, 2.3, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const ag = ctx.createRadialGradient(-2.4, -0.7, 0.3, -2.9, 0, 3.8);
      ag.addColorStop(0, '#363735');
      ag.addColorStop(0.5, '#242523');
      ag.addColorStop(0.85, '#171817');
      ag.addColorStop(1, '#0f100f');
      ctx.fillStyle = ag;
      ctx.beginPath();
      ctx.ellipse(-2.9, 0, 3.4, 2.3, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(12, 12, 12, 0.45)';
      ctx.lineWidth = 0.36;
      for (const sx of [-1.6, -2.9, -4.2]) {
        ctx.beginPath();
        ctx.moveTo(sx, -1.95);
        ctx.quadraticCurveTo(sx - 0.35, 0, sx, 1.95);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(165, 167, 165, 0.10)';
      ctx.beginPath();
      ctx.ellipse(-2.4, -0.82, 1.4, 0.48, -0.15, 0, Math.PI * 2);
      ctx.fill();
    }

    if (isShadow) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
      ctx.beginPath();
      ctx.ellipse(1.1, 0, 2.15, 1.82, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const tg = ctx.createRadialGradient(1.3, -0.45, 0.25, 1.1, 0, 2.4);
      tg.addColorStop(0, '#3c3d3b');
      tg.addColorStop(0.55, '#262725');
      tg.addColorStop(1, '#141514');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.ellipse(1.1, 0, 2.15, 1.82, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(14, 14, 14, 0.54)';
      ctx.lineWidth = 0.35;
      for (const sy of [-0.6, 0.0, 0.6]) {
        ctx.beginPath();
        ctx.moveTo(-0.5, sy);
        ctx.lineTo(2.7, sy * 0.85);
        ctx.stroke();
      }
    }

    ctx.fillStyle = isShadow ? 'rgba(0, 0, 0, 0.88)' : '#1c1c1b';
    ctx.beginPath();
    ctx.ellipse(3.35, 0, 1.02, 1.45, 0, 0, Math.PI * 2);
    ctx.fill();

    if (!isShadow) {
      for (const side of [-1, 1]) {
        const eg = ctx.createRadialGradient(3.55, side * 0.72, 0.12, 3.45, side * 0.78, 1.0);
        eg.addColorStop(0, '#332c2a');
        eg.addColorStop(0.65, '#211d1c');
        eg.addColorStop(1, '#131110');
        ctx.fillStyle = eg;
        ctx.beginPath();
        ctx.ellipse(3.45, side * 0.78, 0.86, 0.72, side * 0.22, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(185, 185, 182, 0.12)';
        ctx.beginPath();
        ctx.arc(3.60, side * 0.64, 0.18, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (flying) {
      const beat = Math.sin(f.wingPhase);
      for (const side of [-1, 1]) {
        if (!isShadow) {
          ctx.save();
          ctx.translate(0.9, side * 1.1);
          ctx.rotate(side * 1.38);
          ctx.fillStyle = 'rgba(176, 178, 176, 0.08)';
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, 7.4, -0.50, 0.50);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        const sweeps = isShadow ? [0] : [-0.24, 0.20];
        for (let k = 0; k < sweeps.length; k++) {
          ctx.save();
          ctx.translate(0.9, side * 1.1);
          ctx.rotate(side * (1.35 + beat * 0.44 + sweeps[k]));
          ctx.scale(1, side);
          ctx.globalAlpha *= (isShadow ? 1 : k === 0 ? 0.64 : 0.34);
          drawFlyWing(isShadow, 7.4, 2.6);
          ctx.restore();
        }
      }
    } else {
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(0.85, side * 0.95);
        ctx.rotate(Math.PI + side * -0.44);
        ctx.scale(1, side);
        drawFlyWing(isShadow, 8.0, 2.75);
        ctx.restore();
      }
    }
  }

  function drawNaturalShimmer(f, now) {
    const t = now * 0.001 + f.seed;
    const sheen = 0.5 + 0.5 * Math.sin(t * 4.6);
    const heightBoost = clamp(f.z / 2.0, 0, 1);
    const alpha = (0.14 + sheen * 0.20) * (0.75 + heightBoost * 0.45);

    ctx.save();
    const sg = ctx.createLinearGradient(-4.5, -2.5, 4.2, 2.5);
    sg.addColorStop(0.0, 'rgba(220, 226, 222, 0)');
    sg.addColorStop(0.38, `rgba(232, 236, 228, ${(alpha * 0.55).toFixed(3)})`);
    sg.addColorStop(0.52, `rgba(248, 244, 226, ${alpha.toFixed(3)})`);
    sg.addColorStop(0.68, `rgba(210, 222, 216, ${(alpha * 0.45).toFixed(3)})`);
    sg.addColorStop(1.0, 'rgba(220, 226, 222, 0)');

    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.ellipse(-2.6, 0, 3.2, 2.05, 0, 0, Math.PI * 2);
    ctx.ellipse(1.1, 0, 2.05, 1.72, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function renderFly(f) {
    if (f.state === 'absent') return;
    if (f.x < -180 || f.x > W + 180 || f.y < -180 || f.y > H + 180) return;

    const liftScale = f.scale * (1 + Math.pow(Math.max(0, f.z), 1.18) * 0.78);
    const shadowScale = f.scale * (1 + f.z * 0.16);
    const shadowOffsetX = 2.4 + f.z * 26.0;
    const shadowOffsetY = 3.0 + f.z * 32.0;
    const shadowAlpha = clamp(0.46 - f.z * 0.18, 0.10, 0.46);

    ctx.save();
    ctx.translate(f.x + shadowOffsetX, f.y + shadowOffsetY);
    ctx.rotate(f.angle);
    ctx.scale(shadowScale, shadowScale);
    ctx.globalAlpha = shadowAlpha;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 4.0 + f.z * 16.0;
    drawFlyShape(f, true);
    ctx.restore();

    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.angle);
    ctx.scale(liftScale, liftScale);
    drawFlyShape(f, false);
    drawNaturalShimmer(f, performance.now());
    ctx.restore();
  }

  // =========================================================
  // 5. INTERAKTION & LOOP
  // =========================================================
  let lastScrollY = window.scrollY || window.pageYOffset || 0;
  window.addEventListener('scroll', () => {
    const sy = window.scrollY || window.pageYOffset || 0;
    const dy = Math.abs(sy - lastScrollY);
    lastScrollY = sy;

    if (fly.state === 'landed' && fly.spookTimer <= 0) {
      fly.scrollAccum += dy;
      if (fly.scrollAccum > 45) {
        if (fly.scrollAccum > 160 || Math.random() < 0.72) {
          fly.spookTimer = rand(0.08, 0.22);
        } else {
          fly.scrollAccum = 0;
        }
      }
    }
  }, { passive: true });

  window.addEventListener('pointerdown', (e) => {
    const px = e.clientX;
    const py = e.clientY;

    if (fly.state !== 'absent') {
      const liftScale = fly.scale * (1 + Math.pow(Math.max(0, fly.z), 1.18) * 0.78);
      const hitRadius = Math.max(28, 22 * liftScale);
      const dx = fly.x - px;
      const dy = fly.y - py;
      if (dx * dx + dy * dy <= hitRadius * hitRadius) {
        addSplat(fly.x, fly.y, fly.angle, fly.scale * (1 + fly.z * 0.12));
        fly.state = 'absent';
        fly.timer = rand(85.0, 150.0);
      }
    }
  }, { passive: true });

  let last = performance.now();
  let rafId = 0;

  function frame(now) {
    rafId = requestAnimationFrame(frame);
    if (document.hidden) {
      last = now;
      return;
    }
    const dt = Math.min((now - last) * 0.001, 0.05);
    last = now;

    ctx.clearRect(0, 0, W, H);
    updateAndRenderOrbs(dt, now);
    renderSplats(dt);
    updateFly(fly, dt, now);
    renderFly(fly);
  }

  rafId = requestAnimationFrame(frame);
  window.addEventListener('pagehide', () => cancelAnimationFrame(rafId));
})();
