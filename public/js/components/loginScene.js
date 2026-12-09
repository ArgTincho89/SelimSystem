// Login backdrop: the money-flow ribbons of "Flujo del mes" become luminous threads that travel across the
// screen and converge into the brand mark, which glows each time money reaches it. A few threads leave the mark
// toward the login card. Presentation only: the canvas ignores pointer events and never touches the form.
//
//   const stop = LoginScene.mount(pageElement); // returns a function that stops and removes the scene
//   await stop.celebrate();                     // successful sign-in: threads rush into the mark, which bursts
const LoginScene = {
  mount(page) {
    const noop = () => {};
    noop.celebrate = () => Promise.resolve();
    if (!page || typeof document === 'undefined') return noop;
    const canvas = document.createElement('canvas');
    canvas.className = 'login-scene';
    canvas.setAttribute('aria-hidden', 'true');
    page.prepend(canvas);
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) { canvas.remove(); return noop; }

    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const state = {
      width: 0, height: 0, dpr: 1, start: performance.now(), last: performance.now(),
      threads: [], particles: [], glow: 0, pointer: { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 },
      colors: null, target: null, exit: null, frame: 0, stopped: false, celebrate: null
    };

    // Deterministic randomness so the composition is the same on every visit.
    let seed = 20260308;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

    const readColors = () => {
      const css = getComputedStyle(document.documentElement);
      const pick = (name, fallback) => (css.getPropertyValue(name) || '').trim() || fallback;
      state.colors = {
        accent: pick('--accent', '#4ECDC4'),
        second: pick('--login-flow-2', '#7aa7ff'),
        third: pick('--login-flow-3', '#f0b86e'),
        glow: pick('--login-glow', 'rgba(78, 205, 196, 0.55)')
      };
    };

    const centerOf = element => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const base = page.getBoundingClientRect();
      return { x: box.left - base.left + box.width / 2, y: box.top - base.top + box.height / 2, r: Math.max(box.width, box.height) / 2 };
    };

    const build = () => {
      seed = 20260308;
      const { width, height } = state;
      const mark = centerOf(page.querySelector('.login-brand-mark'));
      const card = page.querySelector('.login-card');
      state.target = mark || { x: width * 0.3, y: height * 0.4, r: 40 };
      const cardBox = card ? card.getBoundingClientRect() : null;
      const base = page.getBoundingClientRect();
      const wide = width >= 900;
      state.exit = cardBox && wide ? { x: cardBox.left - base.left, top: cardBox.top - base.top + 40, bottom: cardBox.bottom - base.top - 40 } : null;
      const palette = ['accent', 'accent', 'second', 'accent', 'third'];
      const count = wide ? 22 : 13;
      const threads = [];
      for (let i = 0; i < count; i += 1) {
        // Sources: the left edge on wide screens; both side edges (above the card) on phones.
        const fromRight = !wide && i % 2 === 1;
        const spread = wide ? height * 1.1 : Math.min(height * 0.55, state.target.y + 260);
        const sy = (wide ? -height * 0.05 : -40) + (i + rand() * 0.8) / count * spread;
        const sx = fromRight ? width + 30 : -30;
        // Wide screens: a fan from the left edge that flattens out and enters the mark horizontally.
        const reach = Math.max(120, state.target.x - 40);
        threads.push({
          kind: 'in', sx, sy,
          // Threads plug into the side of the mark they come from, never across the drawing.
          tx: state.target.x + (fromRight ? 1 : -1) * state.target.r * 0.92,
          ty: state.target.y + (rand() - 0.5) * state.target.r * 0.9,
          c1: wide ? { x: reach * (0.35 + rand() * 0.15), y: sy + (rand() - 0.5) * 40 } : { x: sx + (fromRight ? -1 : 1) * width * 0.35, y: sy + (rand() - 0.5) * 140 },
          c2: wide ? { x: state.target.x - reach * (0.3 + rand() * 0.2), y: state.target.y + (rand() - 0.5) * 50 } : { x: state.target.x + (fromRight ? 1 : -1) * (60 + rand() * 90), y: state.target.y + (rand() - 0.5) * 120 },
          color: palette[i % palette.length], width: 0.8 + rand() * 1.6, alpha: 0.18 + rand() * 0.32,
          delay: rand() * 0.9, phase: rand() * Math.PI * 2, sway: 10 + rand() * 26
        });
      }
      if (state.exit) {
        for (let i = 0; i < 5; i += 1) {
          const ey = state.exit.top + (i + 0.5) / 5 * (state.exit.bottom - state.exit.top);
          threads.push({
            kind: 'out', sx: state.target.x + state.target.r * 0.92, sy: state.target.y + (i - 2) * state.target.r * 0.18,
            c1: { x: state.target.x + 120 + rand() * 80, y: state.target.y + (rand() - 0.5) * 60 },
            c2: { x: state.exit.x - 140 - rand() * 60, y: ey + (rand() - 0.5) * 50 },
            ex: state.exit.x - 4, ey,
            color: i === 2 ? 'third' : 'accent', width: 1 + rand() * 1.1, alpha: 0.22 + rand() * 0.2,
            delay: 1 + rand() * 0.5, phase: rand() * Math.PI * 2, sway: 8 + rand() * 12
          });
        }
      }
      state.threads = threads;
      state.particles = [];
      const perThread = wide ? 3 : 2;
      threads.forEach((thread, index) => {
        for (let k = 0; k < (thread.kind === 'out' ? 2 : perThread); k += 1) {
          state.particles.push({ thread: index, t: rand(), speed: 0.05 + rand() * 0.09, size: 1.2 + rand() * 1.8 });
        }
      });
    };

    const resize = () => {
      const box = page.getBoundingClientRect();
      state.dpr = Math.min(window.devicePixelRatio || 1, 2);
      state.width = Math.max(1, Math.round(box.width));
      state.height = Math.max(1, Math.round(box.height));
      canvas.width = Math.round(state.width * state.dpr);
      canvas.height = Math.round(state.height * state.dpr);
      canvas.style.width = `${state.width}px`;
      canvas.style.height = `${state.height}px`;
      build();
      if (reduced) draw(performance.now(), true);
    };

    // Point on a thread at t, with its control points swaying gently and leaning toward the pointer.
    const geometry = (thread, now) => {
      const time = now / 1000;
      const lean = (state.pointer.y - 0.5) * 60;
      const wave = Math.sin(time * 0.6 + thread.phase) * thread.sway;
      const end = thread.kind === 'out' ? { x: thread.ex, y: thread.ey } : { x: thread.tx, y: thread.ty };
      return {
        p0: { x: thread.sx, y: thread.sy },
        p1: { x: thread.c1.x, y: thread.c1.y + wave + lean * 0.6 },
        p2: { x: thread.c2.x, y: thread.c2.y - wave * 0.6 + lean * 0.3 },
        p3: end
      };
    };
    const at = (g, t) => {
      const u = 1 - t;
      return {
        x: u * u * u * g.p0.x + 3 * u * u * t * g.p1.x + 3 * u * t * t * g.p2.x + t * t * t * g.p3.x,
        y: u * u * u * g.p0.y + 3 * u * u * t * g.p1.y + 3 * u * t * t * g.p2.y + t * t * t * g.p3.y
      };
    };

    const alphaColor = (color, alpha) => {
      const value = state.colors[color] || state.colors.accent;
      if (value.startsWith('#') && (value.length === 7 || value.length === 4)) {
        const hex = value.length === 4 ? value.slice(1).split('').map(ch => ch + ch).join('') : value.slice(1);
        const n = parseInt(hex, 16);
        return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
      }
      return value;
    };

    function draw(now, still = false) {
      const { width, height, dpr } = state;
      const elapsed = still ? 99 : (now - state.start) / 1000;
      const dt = Math.min(0.05, (now - state.last) / 1000);
      state.last = now;
      state.pointer.x += (state.pointer.tx - state.pointer.x) * 0.04;
      state.pointer.y += (state.pointer.ty - state.pointer.y) * 0.04;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.lineCap = 'round';

      // Successful sign-in: the threads are reeled into the mark while the money speeds up, then the mark bursts.
      const party = state.celebrate ? (now - state.celebrate) / 1000 : -1;
      const reel = party < 0 ? 0 : Math.pow(Math.min(1, party / 0.75), 2);
      const boost = party < 0 ? 1 : 1 + 12 * Math.min(1, party / 0.5);
      if (party >= 0) state.glow = 1;

      // Threads draw in once (staggered), then stay.
      const shapes = state.threads.map(thread => {
        const g = geometry(thread, still ? 0 : now);
        const progress = Math.max(0, Math.min(1, (elapsed - thread.delay) / 1.5));
        const eased = 1 - Math.pow(1 - progress, 3);
        const tail = thread.kind === 'in' ? reel * eased : 0;
        const fadeOut = thread.kind === 'out' && party >= 0 ? Math.max(0, 1 - party / 0.3) : 1;
        if (eased > tail && fadeOut > 0) {
          const first = at(g, tail);
          ctx.beginPath();
          ctx.moveTo(first.x, first.y);
          const steps = 48;
          for (let s = Math.floor(steps * tail) + 1; s <= Math.ceil(steps * eased); s += 1) {
            const p = at(g, Math.min(eased, s / steps));
            ctx.lineTo(p.x, p.y);
          }
          ctx.strokeStyle = alphaColor(thread.color, Math.min(0.85, thread.alpha * (1 + reel * 1.5)) * fadeOut);
          ctx.lineWidth = thread.width;
          ctx.stroke();
        }
        return { g, eased };
      });

      // Money travelling along the threads; arrivals feed the glow of the mark.
      state.particles.forEach(particle => {
        const thread = state.threads[particle.thread];
        const shape = shapes[particle.thread];
        if (!thread || shape.eased < 1 || particle.gone) return;
        if (party >= 0 && (thread.kind === 'out' || particle.t < reel)) { particle.gone = true; return; }
        if (!still) {
          particle.t += particle.speed * boost * dt;
          if (particle.t >= 1) {
            if (party >= 0) { particle.gone = true; return; }
            particle.t -= 1;
            if (thread.kind === 'in') state.glow = Math.min(1, state.glow + 0.16);
          }
        }
        const p = at(shape.g, particle.t);
        const fade = Math.min(1, particle.t * 6, (1 - particle.t) * 8);
        ctx.fillStyle = alphaColor(thread.color, 0.16 * fade);
        ctx.beginPath(); ctx.arc(p.x, p.y, particle.size * 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = alphaColor(thread.color, 0.9 * fade);
        ctx.beginPath(); ctx.arc(p.x, p.y, particle.size, 0, Math.PI * 2); ctx.fill();
      });

      // Halo behind the brand mark: breathes slowly and flares with each arrival.
      const target = state.target;
      if (target) {
        const intro = Math.min(1, Math.max(0, (elapsed - 0.8) / 1.2));
        const breath = 0.5 + 0.5 * Math.sin((still ? 0 : now) / 1400);
        const strength = intro * (0.35 + 0.25 * breath + 0.6 * state.glow);
        const radius = target.r * (2.4 + state.glow * 0.8);
        const halo = ctx.createRadialGradient(target.x, target.y, target.r * 0.2, target.x, target.y, radius);
        halo.addColorStop(0, alphaColor('accent', 0.32 * strength));
        halo.addColorStop(0.45, alphaColor('accent', 0.12 * strength));
        halo.addColorStop(1, alphaColor('accent', 0));
        ctx.fillStyle = halo;
        ctx.beginPath(); ctx.arc(target.x, target.y, radius, 0, Math.PI * 2); ctx.fill();
        page.style.setProperty('--login-mark-glow', strength.toFixed(3));

        // Burst: a flash and two shock rings that sweep the whole screen.
        if (party > 0.6) {
          const reach = Math.hypot(Math.max(target.x, width - target.x), Math.max(target.y, height - target.y));
          const flash = Math.min(1, (party - 0.6) / 0.7);
          const light = ctx.createRadialGradient(target.x, target.y, 0, target.x, target.y, target.r + flash * reach);
          light.addColorStop(0, alphaColor('accent', 0.45 * (1 - flash)));
          light.addColorStop(1, alphaColor('accent', 0));
          ctx.fillStyle = light;
          ctx.fillRect(0, 0, width, height);
          [0, 0.14].forEach((lag, ring) => {
            const k = Math.min(1, Math.max(0, (party - 0.6 - lag) / 0.75));
            if (k <= 0 || k >= 1) return;
            const grow = 1 - Math.pow(1 - k, 3);
            ctx.strokeStyle = alphaColor(ring ? 'second' : 'accent', 0.75 * (1 - k));
            ctx.lineWidth = 1 + 5 * (1 - k);
            ctx.beginPath(); ctx.arc(target.x, target.y, target.r + grow * reach, 0, Math.PI * 2); ctx.stroke();
          });
        }
      }
      state.glow = Math.max(0, state.glow - dt * 0.9);
    }

    const loop = now => {
      if (state.stopped) return;
      if (!canvas.isConnected) { stop(); return; }
      draw(now);
      state.frame = requestAnimationFrame(loop);
    };

    const onPointer = event => {
      const box = page.getBoundingClientRect();
      state.pointer.tx = (event.clientX - box.left) / Math.max(1, box.width);
      state.pointer.ty = (event.clientY - box.top) / Math.max(1, box.height);
    };
    const onVisibility = () => {
      if (reduced || state.stopped) return;
      cancelAnimationFrame(state.frame);
      if (!document.hidden) { state.last = performance.now(); state.frame = requestAnimationFrame(loop); }
    };
    const themeObserver = new MutationObserver(() => { readColors(); if (reduced) draw(performance.now(), true); });
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;

    function stop() {
      if (state.stopped) return;
      state.stopped = true;
      cancelAnimationFrame(state.frame);
      themeObserver.disconnect();
      if (resizeObserver) resizeObserver.disconnect();
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.remove();
    }

    // Plays the sign-in sequence and resolves when it is over (immediately when motion is reduced).
    stop.celebrate = () => new Promise(resolve => {
      if (reduced || state.stopped || document.hidden) { resolve(); return; }
      state.celebrate = performance.now();
      setTimeout(resolve, 1400);
    });

    readColors();
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    if (resizeObserver) resizeObserver.observe(page); else window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onPointer, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    // Layout settles after fonts load: measure on the next frame.
    requestAnimationFrame(() => {
      resize();
      if (!reduced) state.frame = requestAnimationFrame(loop);
    });
    return stop;
  }
};

if (typeof module !== 'undefined') module.exports = LoginScene;
