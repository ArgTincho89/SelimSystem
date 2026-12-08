// Motion: the single requestAnimationFrame loop of the interface.
// Every JS-driven animation (chart sweeps and morphs, the money-flow hero, counting numbers, growing bars and screen
// entrances) registers a task here; one frame callback advances all of them, and the loop stops when idle.
// With prefers-reduced-motion every tween jumps to its final state.
const Motion = {
  tasks: new Set(),
  frame: 0,
  revealed: new WeakSet(),
  reducedQuery: typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null,

  get reduced() {
    return Boolean(this.reducedQuery && this.reducedQuery.matches);
  },

  ease: {
    linear: t => t,
    out: t => 1 - Math.pow(1 - t, 3),
    outQuint: t => 1 - Math.pow(1 - t, 5),
    inOut: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    outBack: t => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2)
  },

  // A task is called with the frame time; returning false removes it.
  schedule(task) {
    this.tasks.add(task);
    if (!this.frame) this.frame = requestAnimationFrame(now => this.tick(now));
    return () => this.tasks.delete(task);
  },

  tick(now) {
    this.frame = 0;
    [...this.tasks].forEach(task => {
      let keep = false;
      try { keep = task(now) !== false; } catch (error) { console.error('[Motion]', error); }
      if (!keep) this.tasks.delete(task);
    });
    if (this.tasks.size) this.frame = requestAnimationFrame(next => this.tick(next));
  },

  // Generic tween from 0 to 1. Returns a cancel function.
  tween({ duration = 700, delay = 0, ease = 'out', onUpdate, onDone } = {}) {
    const easing = typeof ease === 'function' ? ease : (this.ease[ease] || this.ease.out);
    if (this.reduced || duration <= 0) {
      onUpdate?.(1, 1);
      onDone?.();
      return () => {};
    }
    let start = null;
    let cancelled = false;
    const cancelTask = this.schedule(now => {
      if (cancelled) return false;
      if (start === null) start = now + delay;
      if (now < start) return true;
      const progress = Math.min(1, (now - start) / duration);
      onUpdate?.(easing(progress), progress);
      if (progress >= 1) {
        onDone?.();
        return false;
      }
      return true;
    });
    return () => { cancelled = true; cancelTask(); };
  },

  // Animates a numeric property kept on `holder`, retargeting smoothly when called again mid-flight.
  value(holder, key, to, { from, duration = 700, delay = 0, ease = 'out', onUpdate, onDone } = {}) {
    holder.__motionValues = holder.__motionValues || {};
    const state = holder.__motionValues[key] || (holder.__motionValues[key] = { value: from ?? 0, cancel: null });
    if (from !== undefined && !state.cancel) state.value = from;
    state.cancel?.();
    const start = state.value;
    state.cancel = this.tween({
      duration, delay, ease,
      onUpdate: eased => {
        state.value = start + (to - start) * eased;
        onUpdate?.(state.value);
      },
      onDone: () => { state.cancel = null; onDone?.(); }
    });
    return state.cancel;
  },

  // ---------- Numbers inside formatted text ("$ 1.234,50", "EUR 2.500,00 / USD 10,00") ----------

  numberFormatParts() {
    const locale = (typeof localStorage !== 'undefined' && localStorage.getItem('pate_locale')) || 'es-AR';
    if (this._partsLocale === locale && this._parts) return this._parts;
    let group = '.';
    let decimal = ',';
    try {
      new Intl.NumberFormat(locale).formatToParts(12345.6).forEach(part => {
        if (part.type === 'group') group = part.value;
        if (part.type === 'decimal') decimal = part.value;
      });
    } catch { /* keep es-AR separators */ }
    const esc = value => value.replace(/[.*+?^${}()|[\]\\\s]/g, match => (/\s/.test(match) ? '\\s' : `\\${match}`));
    const pattern = new RegExp(`\\d{1,3}(?:${esc(group)}\\d{3})+(?:${esc(decimal)}\\d+)?|\\d+(?:${esc(decimal)}\\d+)?`, 'g');
    this._partsLocale = locale;
    this._parts = { locale, group, decimal, pattern };
    return this._parts;
  },

  parseNumbers(text) {
    const { group, decimal, pattern } = this.numberFormatParts();
    const tokens = [];
    String(text || '').replace(pattern, (match, offset) => {
      const decimals = match.includes(decimal) ? match.split(decimal).pop().length : 0;
      const value = Number(match.split(group).join('').replace(decimal, '.'));
      tokens.push({ match, offset, value, decimals, grouped: match.includes(group) || value >= 1000 });
      return match;
    });
    return tokens;
  },

  formatNumber(value, decimals, grouped) {
    const { locale } = this.numberFormatParts();
    try {
      return new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped }).format(value);
    } catch {
      return value.toFixed(decimals);
    }
  },

  // Counts every number in `el`'s text from `fromText` (or zero) up to its final text, then restores the exact text.
  // Stops as soon as anything else rewrites the element (privacy toggles, re-renders).
  countText(el, { fromText = null, finalText = el.textContent, duration = 900, delay = 0 } = {}) {
    if (!el || !finalText) return;
    const targets = this.parseNumbers(finalText);
    if (!targets.length) { el.textContent = finalText; return; }
    const sources = fromText ? this.parseNumbers(fromText) : [];
    el.__countCancel?.();
    const render = eased => {
      let cursor = 0;
      let out = '';
      targets.forEach((token, index) => {
        const start = sources[index] ? sources[index].value : 0;
        const current = start + (token.value - start) * eased;
        out += finalText.slice(cursor, token.offset) + this.formatNumber(current, token.decimals, token.grouped);
        cursor = token.offset + token.match.length;
      });
      return out + finalText.slice(cursor);
    };
    if (this.reduced) { el.textContent = finalText; return; }
    let written = render(0);
    el.textContent = written;
    el.__countCancel = this.tween({
      duration, delay, ease: 'outQuint',
      onUpdate: eased => {
        if (el.textContent !== written) { el.__countCancel?.(); return; }
        written = eased >= 1 ? finalText : render(eased);
        el.textContent = written;
      },
      onDone: () => {
        if (el.textContent === written) el.textContent = finalText;
        el.__countCancel = null;
        // Layout helpers that measure text (e.g. fitted metric values) re-measure the final text.
        el.dispatchEvent(new CustomEvent('countend', { bubbles: true }));
      }
    });
  },

  // ---------- Screen entrances ----------

  COUNT_SELECTOR: '.stat-currency-amount, .stat-value:not(:has(*)), .account-card-balance, .summary-value, [data-count]',
  BAR_SELECTOR: '.category-bar-fill, .goal-progress-fill, .progress-fill, .goal-exceeded-over',

  // Staggered rise of the top-level blocks of a freshly rendered screen, numbers counting up and bars growing.
  reveal(root) {
    if (!root || root.dataset.morphing === 'true') return;
    const blocks = [...root.children].filter(node => !this.revealed.has(node)
      && !node.classList.contains('loading') && !node.classList.contains('fab') && node.tagName !== 'H1');
    if (!blocks.length) return;
    blocks.forEach(node => this.revealed.add(node));
    if (this.reduced) return;
    blocks.slice(0, 14).forEach((node, index) => {
      const delay = Math.min(index, 8) * 55;
      node.style.opacity = '0';
      node.style.transform = 'translateY(14px)';
      this.tween({
        duration: 620, delay, ease: 'outQuint',
        onUpdate: eased => {
          node.style.opacity = String(eased);
          node.style.transform = eased >= 1 ? '' : `translateY(${(1 - eased) * 14}px)`;
        },
        onDone: () => { node.style.opacity = ''; node.style.transform = ''; }
      });
    });
    this.animateContent(root, 120);
  },

  animateContent(root, baseDelay = 0) {
    if (this.reduced || !root) return;
    root.querySelectorAll(this.COUNT_SELECTOR).forEach((el, index) => {
      if (el.closest('[data-motion="off"]') || el.__counted) return;
      el.__counted = true;
      this.countText(el, { delay: baseDelay + Math.min(index, 10) * 40 });
    });
    root.querySelectorAll(this.BAR_SELECTOR).forEach((bar, index) => this.growBar(bar, baseDelay + Math.min(index, 16) * 35));
    this.staggerRows(root, baseDelay);
  },

  growBar(bar, delay = 0, fromWidth = '0%') {
    const target = bar.style.width;
    if (!target || bar.__grown) return;
    bar.__grown = true;
    const targetNumber = parseFloat(target);
    const unit = target.replace(/^[\d.\-]+/, '') || '%';
    const startNumber = parseFloat(fromWidth) || 0;
    if (!Number.isFinite(targetNumber)) return;
    bar.style.width = `${startNumber}${unit}`;
    this.tween({
      duration: 900, delay, ease: 'outQuint',
      onUpdate: eased => { bar.style.width = `${startNumber + (targetNumber - startNumber) * eased}${unit}`; },
      onDone: () => { bar.style.width = target; }
    });
  },

  // Lists (movements, records) slide in row by row the first time they appear.
  staggerRows(root, baseDelay = 0) {
    const rows = [...root.querySelectorAll('.transaction-item, .day-header, .asset-card, .records-row, .log-row')]
      .filter(row => !this.revealed.has(row)).slice(0, 18);
    rows.forEach((row, index) => {
      this.revealed.add(row);
      row.style.opacity = '0';
      this.tween({
        duration: 480, delay: baseDelay + 80 + index * 28, ease: 'out',
        onUpdate: eased => {
          row.style.opacity = String(eased);
          row.style.transform = eased >= 1 ? '' : `translateX(${(1 - eased) * -8}px)`;
        },
        onDone: () => { row.style.opacity = ''; row.style.transform = ''; }
      });
    });
  },

  // Watches the screen container: every time a screen renders new top-level blocks they enter once.
  watch(root) {
    if (!root || typeof MutationObserver === 'undefined') return;
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        this.reveal(root);
      });
    }).observe(root, { childList: true });
  },

  // ---------- Keyed morph: keep live nodes across a re-render ----------
  // `previous` holds the old nodes (detached), `next` the freshly rendered tree. Every [data-live-key] element of
  // `next` whose key existed before is swapped for the OLD node, which then animates to the new state:
  //  - elements with __liveUpdate (money-flow hero) receive the new data;
  //  - canvases keep drawing on the old canvas (charts.js follows __liveTarget) and morph from their last values;
  //  - number holders count from the old text to the new one;
  //  - bars slide from the old width to the new one.
  morph(previous, next) {
    const olds = new Map();
    previous.querySelectorAll('[data-live-key]').forEach(node => olds.set(node.dataset.liveKey, node));
    next.querySelectorAll('[data-live-key]').forEach(node => {
      const old = olds.get(node.dataset.liveKey);
      if (!old || old === node || old.tagName !== node.tagName) return;
      if (node.closest('[data-live-swapped]')) return;
      olds.delete(node.dataset.liveKey);
      if (old.__liveUpdate && node.__liveData !== undefined) {
        node.replaceWith(old);
        old.dataset.liveSwapped = 'true';
        old.__liveUpdate(node.__liveData);
        return;
      }
      if (node.tagName === 'CANVAS') {
        node.__liveTarget = old;
        copyAttributes(node, old, ['style', 'width', 'height']);
        node.replaceWith(old);
        return;
      }
      if (node.dataset.liveBar !== undefined) {
        const from = old.style.width;
        node.__grown = true;
        const target = node.style.width;
        node.style.width = from;
        requestAnimationFrame(() => { node.__grown = false; node.style.width = target; this.growBar(node, 0, from); });
        return;
      }
      if (node.children.length === 0 && old.children.length === 0) {
        const fromText = old.textContent;
        node.__counted = true;
        if (fromText !== node.textContent) this.countText(node, { fromText, duration: 700 });
      }
    });
    function copyAttributes(source, target, skip) {
      [...source.attributes].forEach(attribute => {
        if (!skip.includes(attribute.name)) target.setAttribute(attribute.name, attribute.value);
      });
    }
  }
};

if (typeof module !== 'undefined') module.exports = Motion;
