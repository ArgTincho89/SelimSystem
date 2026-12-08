// "Flujo del mes": the Home hero. A two-stage Sankey drawn in SVG — where the month's money came from (income by
// owner, or a shortfall), the month as one column, and where it went (top expense categories and savings).
// The SVG nodes stay alive: a new month or filter retargets every node and ribbon, which move from their previous
// size to the new one inside Motion's single animation loop. The first draw builds the flow like a pen stroke,
// left to right, the same continuous line as the SelimSystem mark.
const MoneyFlow = {
  NS: 'http://www.w3.org/2000/svg',
  MAX_EXPENSE_NODES: 6,

  // Builds the data model from the Home payloads (summary in the active currency).
  model(summary, owners = []) {
    const currency = summary?.activeCurrency || 'ARS';
    const income = Math.max(0, Number(summary?.ingresos) || 0);
    const expenses = Math.max(0, Number(summary?.gastosNetos) || 0);
    const savings = income - expenses;

    const holders = (summary?.incomeBreakdownByHolder || [])
      .filter(item => item.currency === currency && (Number(item.A) || 0) + (Number(item.B) || 0) > 0);
    const holderTotal = holders.reduce((sum, item) => sum + (Number(item.A) || 0) + (Number(item.B) || 0), 0);
    let sources = holders.length && holderTotal > 0
      ? holders.map(item => ({
        key: `in:${item.ownerId || item.ownerName}`,
        label: item.ownerName || 'Sin titular',
        value: income * (((Number(item.A) || 0) + (Number(item.B) || 0)) / holderTotal),
        tone: 'income',
        kind: 'income'
      }))
      : (income > 0 ? [{ key: 'in:all', label: 'Ingresos', value: income, tone: 'income', kind: 'income' }] : []);
    sources.sort((a, b) => b.value - a.value);
    if (savings < 0) sources.push({ key: 'in:shortfall', label: 'Faltante', sublabel: 'Gastos sobre ingresos', value: -savings, tone: 'danger', kind: 'savings' });

    const categories = (summary?.porCategoria || [])
      .filter(cat => !cat.parentId && cat.neto > 0)
      .sort((a, b) => b.neto - a.neto);
    const shown = categories.slice(0, this.MAX_EXPENSE_NODES - 1);
    const rest = categories.slice(this.MAX_EXPENSE_NODES - 1);
    let sinks = shown.map(cat => ({ key: `out:${cat.id || cat.nombre}`, label: cat.nombre, value: cat.neto, color: cat.color || '#8b8ea6', kind: 'net-expense' }));
    const restValue = rest.reduce((sum, cat) => sum + cat.neto, 0);
    const categorized = categories.reduce((sum, cat) => sum + cat.neto, 0);
    const uncategorized = Math.max(0, expenses - categorized);
    if (restValue + uncategorized > 0.5) {
      const restLabel = rest.length === 1 && uncategorized <= 0.5 ? rest[0].nombre
        : rest.length ? `Otras ${rest.length + (uncategorized > 0.5 ? 1 : 0)} categorías` : 'Sin categoría';
      sinks.push({ key: 'out:rest', label: restLabel, value: restValue + uncategorized, color: '#8b8ea6', kind: 'net-expense' });
    }
    if (savings > 0) sinks.push({ key: 'out:savings', label: 'Ahorro', value: savings, tone: 'income', kind: 'savings', emphasis: true });
    sources = sources.filter(node => node.value > 0);
    sinks = sinks.filter(node => node.value > 0);
    return { currency, income, expenses, savings, sources, sinks, owners: owners.length };
  },

  // Creates the hero element. `options.onSelect(kind)` opens the matching drill-down.
  create(model, options = {}) {
    const root = document.createElement('section');
    root.className = 'money-flow';
    root.dataset.liveKey = 'money-flow';
    root.setAttribute('aria-label', 'Flujo del dinero del mes');

    const head = document.createElement('div');
    head.className = 'money-flow-head';
    head.innerHTML = `
      <div class="money-flow-title">
        <h2>Flujo del mes</h2>
        <p class="money-flow-caption"></p>
        <div class="money-flow-currency" role="group" aria-label="Moneda del gráfico" hidden></div>
      </div>
      <dl class="money-flow-totals">
        <div class="money-flow-total" data-tone="income"><dt>Ingresos</dt><dd data-flow-total="income"></dd></div>
        <div class="money-flow-total" data-tone="expense"><dt>Gastos</dt><dd data-flow-total="expenses"></dd></div>
        <div class="money-flow-total" data-tone="savings"><dt>Ahorro <span class="money-flow-rate" data-flow-rate></span></dt><dd data-flow-total="savings"></dd></div>
      </dl>`;
    root.appendChild(head);

    const stage = document.createElement('div');
    stage.className = 'money-flow-stage';
    const svg = document.createElementNS(this.NS, 'svg');
    svg.setAttribute('class', 'money-flow-svg');
    svg.setAttribute('role', 'img');
    const ribbons = document.createElementNS(this.NS, 'g');
    ribbons.setAttribute('class', 'money-flow-ribbons');
    const nodes = document.createElementNS(this.NS, 'g');
    nodes.setAttribute('class', 'money-flow-nodes');
    const labels = document.createElementNS(this.NS, 'g');
    labels.setAttribute('class', 'money-flow-labels');
    svg.append(ribbons, nodes, labels);
    stage.appendChild(svg);
    const empty = document.createElement('p');
    empty.className = 'money-flow-empty';
    empty.textContent = 'Todavía no hay ingresos ni gastos en este mes. Cuando registres movimientos, acá vas a ver de dónde vino el dinero y a dónde fue.';
    stage.appendChild(empty);
    root.appendChild(stage);

    const state = {
      root, svg, ribbons, nodes, labels, empty, options,
      items: new Map(),
      values: new Map(),
      totals: { income: 0, expenses: 0, savings: 0 },
      model: null,
      build: 0,
      hidden: Boolean(options.hidden),
      width: 0,
      hover: null
    };
    root.__flow = state;
    root.__liveUpdate = data => this.update(root, data.model, data.options);
    root.__liveData = { model, options };

    if (typeof ResizeObserver !== 'undefined') {
      let lastWidth = 0;
      state.resizeObserver = new ResizeObserver(entries => {
        const width = Math.round(entries[0].contentRect.width);
        if (width && width !== lastWidth) {
          lastWidth = width;
          state.width = width;
          this.render(state);
        }
      });
      state.resizeObserver.observe(stage);
    }
    this.update(root, model, options, true);
    return root;
  },

  // One button per currency with movements in the month; hidden when there is only one.
  renderCurrencies(root, state, currencies, selected) {
    const group = root.querySelector('.money-flow-currency');
    if (!group) return;
    const list = Array.isArray(currencies) ? currencies : [];
    group.replaceChildren();
    group.hidden = list.length < 2;
    if (group.hidden) return;
    list.forEach(code => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'money-flow-currency-btn';
      button.textContent = code;
      button.setAttribute('aria-pressed', String(code === selected));
      button.setAttribute('aria-label', `Ver el flujo en ${code}`);
      button.addEventListener('click', () => {
        if (code !== selected && state.options.onCurrency) state.options.onCurrency(code);
      });
      group.appendChild(button);
    });
  },

  setHidden(root, hidden) {
    const state = root?.__flow;
    if (!state) return;
    state.hidden = hidden;
    this.writeTotals(state, state.totals, true);
    this.render(state);
  },

  update(root, model, options = {}, first = false) {
    const state = root.__flow;
    if (!state) return;
    if (options.onSelect) state.options.onSelect = options.onSelect;
    if (options.onCurrency) state.options.onCurrency = options.onCurrency;
    if (options.currencies !== undefined) this.renderCurrencies(root, state, options.currencies, options.selectedCurrency);
    if (options.hidden !== undefined) state.hidden = Boolean(options.hidden);
    if (options.caption !== undefined) root.querySelector('.money-flow-caption').textContent = options.caption;
    const previousTotals = { ...state.totals };
    state.model = model;
    const all = [...model.sources, ...model.sinks];
    const targetKeys = new Set(all.map(node => node.key));

    // Each node animates its displayed value; nodes that disappear shrink to zero first.
    state.values.forEach((entry, key) => { if (!targetKeys.has(key)) entry.leaving = true; });
    // Draw order follows the new model (Ahorro stays last); leaving nodes keep their old slot.
    state.values.forEach(entry => { if (entry.leaving) entry.rank = (entry.rank ?? 0) - 0.5; });
    all.forEach((node, index) => {
      const entry = state.values.get(node.key) || { value: 0, node };
      entry.rank = index;
      entry.node = node;
      entry.leaving = false;
      entry.from = entry.value;
      entry.to = node.value;
      state.values.set(node.key, entry);
    });
    state.values.forEach(entry => { if (entry.leaving) { entry.from = entry.value; entry.to = 0; } });
    const fromCenter = state.centerValue ?? 0;
    const toCenter = Math.max(model.income, model.expenses);

    state.cancel?.();
    const entrance = first || state.build < 1;
    if (typeof Motion === 'undefined') {
      state.values.forEach(entry => { entry.value = entry.to; });
      state.centerValue = toCenter;
      state.build = 1;
      this.cleanup(state);
      this.render(state);
    } else {
      state.cancel = Motion.tween({
        duration: entrance ? 1600 : 900,
        ease: entrance ? 'outQuint' : 'inOut',
        onUpdate: eased => {
          state.values.forEach(entry => { entry.value = entry.from + (entry.to - entry.from) * (entrance ? 1 : eased); });
          state.centerValue = entrance ? toCenter : fromCenter + (toCenter - fromCenter) * eased;
          if (entrance) state.build = eased;
          this.render(state);
        },
        onDone: () => {
          state.build = 1;
          this.cleanup(state);
          this.render(state);
        }
      });
    }
    state.totals = { income: model.income, expenses: model.expenses, savings: model.savings };
    this.writeTotals(state, previousTotals, first);
    state.svg.setAttribute('aria-label', this.describe(model, state.hidden));
  },

  cleanup(state) {
    state.values.forEach((entry, key) => {
      if (entry.leaving) {
        state.values.delete(key);
        const item = state.items.get(key);
        if (item) { item.ribbon.remove(); item.node.remove(); item.label.remove(); state.items.delete(key); }
      }
    });
  },

  money(value, currency) {
    return formatearMoneda(value, currency);
  },

  writeTotals(state, previous, first) {
    const currency = state.model?.currency || 'ARS';
    const rate = state.root.querySelector('[data-flow-rate]');
    if (rate) {
      const { income, savings } = state.totals;
      rate.textContent = !state.hidden && income > 0 ? `${Math.round((savings / income) * 100)}% de los ingresos` : '';
    }
    ['income', 'expenses', 'savings'].forEach(key => {
      const el = state.root.querySelector(`[data-flow-total="${key}"]`);
      if (!el) return;
      const value = state.totals[key] || 0;
      const text = state.hidden ? '••••••' : `${key === 'savings' && value > 0 ? '+' : ''}${this.money(value, currency)}`;
      el.closest('.money-flow-total').dataset.sign = value < 0 ? 'negative' : 'positive';
      if (state.hidden || typeof Motion === 'undefined') { el.textContent = text; return; }
      const fromText = first ? null : (previous && previous[key] !== undefined ? this.money(previous[key], currency) : null);
      el.textContent = fromText || text;
      Motion.countText(el, { fromText, finalText: text, duration: first ? 1300 : 800, delay: first ? 250 : 0 });
    });
  },

  describe(model, hidden) {
    if (!model.sources.length && !model.sinks.length) return 'Sin movimientos en el mes.';
    const fmt = value => (hidden ? 'importe oculto' : this.money(value, model.currency));
    const sinks = model.sinks.map(node => `${node.label} ${fmt(node.value)}`).join(', ');
    return `Ingresos ${fmt(model.income)}. Gastos ${fmt(model.expenses)}. Destinos: ${sinks}.`;
  },

  el(tag, attrs = {}) {
    const node = document.createElementNS(this.NS, tag);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
    return node;
  },

  // Creates (once) the live SVG nodes of a flow node: ribbon, bar and label.
  itemFor(state, key, side) {
    let item = state.items.get(key);
    if (item) return item;
    const ribbon = this.el('path', { class: 'money-flow-ribbon' });
    const node = this.el('rect', { class: 'money-flow-node', rx: '3' });
    const label = this.el('g', { class: `money-flow-label money-flow-label-${side}`, tabindex: '0', role: 'button' });
    const leader = this.el('path', { class: 'money-flow-leader' });
    const name = this.el('text', { class: 'money-flow-name' });
    const amount = this.el('text', { class: 'money-flow-amount' });
    const hit = this.el('rect', { class: 'money-flow-hit' });
    label.append(hit, leader, name, amount);
    state.ribbons.appendChild(ribbon);
    state.nodes.appendChild(node);
    state.labels.appendChild(label);
    item = { ribbon, node, label, leader, name, amount, hit, side };
    const activate = () => {
      const entry = state.values.get(key);
      if (entry && state.options.onSelect) state.options.onSelect(entry.node.kind);
    };
    const highlight = on => { state.hover = on ? key : null; this.render(state); };
    [ribbon, node, label].forEach(target => {
      target.addEventListener('pointerenter', () => highlight(true));
      target.addEventListener('pointerleave', () => highlight(false));
      target.addEventListener('click', activate);
    });
    label.addEventListener('focus', () => highlight(true));
    label.addEventListener('blur', () => highlight(false));
    label.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
    });
    state.items.set(key, item);
    return item;
  },

  // Spreads label centers so they never overlap, keeping them as close as possible to their nodes.
  relax(positions, minGap, top, bottom) {
    const sorted = positions.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
    for (let pass = 0; pass < 60; pass += 1) {
      for (let i = 1; i < sorted.length; i += 1) {
        const overlap = sorted[i - 1].y + minGap - sorted[i].y;
        if (overlap > 0) { sorted[i - 1].y -= overlap / 2; sorted[i].y += overlap / 2; }
      }
      if (sorted.length) {
        if (sorted[0].y < top) { const d = top - sorted[0].y; sorted.forEach(item => { item.y += d; }); }
        const last = sorted[sorted.length - 1];
        if (last.y > bottom) { const d = last.y - bottom; sorted.forEach(item => { item.y -= d; }); }
      }
    }
    const result = [];
    sorted.forEach(item => { result[item.index] = item.y; });
    return result;
  },

  render(state) {
    const model = state.model;
    if (!model) return;
    const width = state.width || state.svg.parentElement?.clientWidth || 0;
    if (!width) return;
    const narrow = width < 560;
    const entries = [...state.values.entries()].sort((a, b) => (a[1].rank ?? 0) - (b[1].rank ?? 0));
    const sources = entries.filter(([key]) => key.startsWith('in:')).map(([key, entry]) => ({ key, ...entry.node, value: Math.max(0, entry.value) }));
    const sinks = entries.filter(([key]) => key.startsWith('out:')).map(([key, entry]) => ({ key, ...entry.node, value: Math.max(0, entry.value) }));
    const isEmpty = !model.sources.length && !model.sinks.length && sources.every(node => node.value < 0.5) && sinks.every(node => node.value < 0.5);
    state.root.classList.toggle('is-empty', isEmpty);

    // Narrow screens drop the left label column: source names sit inside their own ribbon.
    const labelLeft = narrow ? 0 : Math.min(200, width * 0.2);
    const labelRight = narrow ? Math.round(width * 0.42) : Math.min(240, width * 0.24);
    const nodeW = narrow ? 7 : 10;
    const rowGap = narrow ? 38 : 42;
    const maxRows = Math.max(sources.length, sinks.length, 1);
    const height = Math.max(narrow ? 220 : 260, maxRows * rowGap + 24);
    const top = 14;
    const usable = height - top * 2;
    const xLeft = labelLeft;
    const xRight = width - labelRight - nodeW;
    // On narrow screens the first stage holds the source names, so it gets the wider share.
    const xCenter = narrow ? xLeft + (xRight - xLeft) * 0.6 : (xLeft + xRight) / 2;
    const center = Math.max(state.centerValue || 0, 1);
    const gapIn = sources.length > 1 ? Math.min(14, usable * 0.12 / (sources.length - 1)) : 0;
    const gapOut = sinks.length > 1 ? Math.min(12, usable * 0.22 / (sinks.length - 1)) : 0;
    const scale = Math.max(0, (usable - Math.max(gapIn * (sources.length - 1), gapOut * (sinks.length - 1))) / center);
    const build = state.build ?? 1;

    state.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    state.svg.setAttribute('height', String(height));
    state.svg.style.height = `${height}px`;

    const centerH = center * scale;
    const centerY = top + (usable - centerH) / 2;
    const stack = (list, gap) => {
      const total = list.reduce((sum, node) => sum + node.value * scale, 0) + gap * Math.max(0, list.length - 1);
      let y = top + (usable - total) / 2;
      return list.map(node => {
        const h = node.value * scale;
        const placed = { ...node, y, h };
        y += h + gap;
        return placed;
      });
    };
    const left = stack(sources, gapIn);
    const right = stack(sinks, gapOut);

    // Ribbons: left nodes enter the center column top to bottom; the center leaves to the right nodes the same way.
    const stageProgress = (stageIndex) => Math.min(1, Math.max(0, build * 2 - stageIndex * 0.85));
    const band = (x1, y1, h1, x2, y2, h2, progress) => {
      const xe = x1 + (x2 - x1) * progress;
      const t = progress;
      const mx = x1 + (xe - x1) / 2;
      const ye = y1 + (y2 - y1) * t;
      const he = h1 + (h2 - h1) * t;
      return `M${x1},${y1}C${mx},${y1} ${mx},${ye} ${xe},${ye}L${xe},${ye + he}C${mx},${ye + he} ${mx},${y1 + h1} ${x1},${y1 + h1}Z`;
    };

    let cursorIn = centerY;
    const accent = 'var(--income-color)';
    const danger = 'var(--danger)';
    const sourceShades = [accent, 'color-mix(in srgb, var(--income-color) 55%, var(--text-primary))', 'color-mix(in srgb, var(--income-color) 60%, var(--refund-color))', 'color-mix(in srgb, var(--income-color) 45%, var(--text-muted))'];
    const sourceIndex = new Map(left.map((node, index) => [node.key, index]));
    const colorOf = node => {
      if (node.tone === 'danger') return danger;
      if (node.key.startsWith('in:')) return sourceShades[(sourceIndex.get(node.key) || 0) % sourceShades.length];
      return node.tone === 'income' ? accent : node.color;
    };
    const hover = state.hover;
    const fmt = value => (state.hidden ? '••••••' : this.money(value, model.currency));
    const total = Math.max(model.income, model.expenses) || 1;

    const leftLabelY = this.relax(left.map(node => node.y + node.h / 2), narrow ? 36 : 38, top + 16, height - top - 16);
    left.forEach((node, index) => {
      const item = this.itemFor(state, node.key, 'left');
      const p = stageProgress(0);
      const hInCenter = node.h;
      item.ribbon.setAttribute('d', band(xLeft + nodeW, node.y, node.h, xCenter, cursorIn, hInCenter, p));
      item.ribbon.style.fill = colorOf(node);
      cursorIn += hInCenter;
      item.node.setAttribute('x', String(xLeft));
      item.node.setAttribute('y', String(node.y + node.h / 2 - (node.h * Math.min(1, build * 3)) / 2));
      item.node.setAttribute('width', String(nodeW));
      item.node.setAttribute('height', String(Math.max(0, node.h * Math.min(1, build * 3))));
      item.node.style.fill = colorOf(node);
      item.label.classList.toggle('is-inside', narrow);
      this.placeLabel(item, narrow ? {
        x: xLeft + nodeW + 8, y: leftLabelY[index], anchor: 'start', nodeY: leftLabelY[index], nodeX: xLeft + nodeW + 8,
        name: node.label, amount: fmt(node.value), narrow, width: Math.max(60, xCenter - xLeft - nodeW - 14)
      } : {
        x: xLeft - 12, y: leftLabelY[index], anchor: 'end', nodeY: node.y + node.h / 2, nodeX: xLeft - 3,
        name: node.label, amount: `${fmt(node.value)} · ${Math.round((node.value / total) * 100)}%`, narrow, width: labelLeft - 14
      });
      this.setDim(item, hover, node.key, build);
    });

    // Center column: the month.
    if (!state.centerNode) {
      state.centerNode = this.el('rect', { class: 'money-flow-center', rx: '3' });
      state.nodes.appendChild(state.centerNode);
    }
    state.centerNode.setAttribute('x', String(xCenter));
    state.centerNode.setAttribute('width', String(nodeW));
    const centerVisible = centerH * Math.min(1, Math.max(0, build * 2.2 - 0.6));
    state.centerNode.setAttribute('y', String(centerY + (centerH - centerVisible) / 2));
    state.centerNode.setAttribute('height', String(Math.max(0, centerVisible)));

    let cursorOut = centerY + Math.max(0, (centerH - right.reduce((sum, node) => sum + node.h, 0)) / 2);
    const rightLabelY = this.relax(right.map(node => node.y + node.h / 2), narrow ? 36 : 38, top + 16, height - top - 16);
    right.forEach((node, index) => {
      const item = this.itemFor(state, node.key, 'right');
      const p = stageProgress(1);
      item.ribbon.setAttribute('d', band(xCenter + nodeW, cursorOut, node.h, xRight, node.y, node.h, p));
      item.ribbon.style.fill = colorOf(node);
      cursorOut += node.h;
      const grow = Math.min(1, Math.max(0, build * 2 - 1.2) * 2.5);
      item.node.setAttribute('x', String(xRight));
      item.node.setAttribute('y', String(node.y + node.h / 2 - (node.h * grow) / 2));
      item.node.setAttribute('width', String(nodeW));
      item.node.setAttribute('height', String(Math.max(0, node.h * grow)));
      item.node.style.fill = colorOf(node);
      item.label.classList.toggle('is-emphasis', Boolean(node.emphasis));
      this.placeLabel(item, {
        x: xRight + nodeW + 12, y: rightLabelY[index], anchor: 'start', nodeY: node.y + node.h / 2, nodeX: xRight + nodeW + 3,
        name: node.label, amount: `${fmt(node.value)} · ${Math.round((node.value / total) * 100)}%`, narrow, width: labelRight - 14
      });
      this.setDim(item, hover, node.key, Math.min(1, Math.max(0, build * 2 - 1)));
    });

    // Geometry for the particles: each ribbon as a band between two vertical segments.
    let inCursor = centerY;
    let outCursor = centerY + Math.max(0, (centerH - right.reduce((sum, node) => sum + node.h, 0)) / 2);
    state.geometry = {
      narrow,
      left: left.filter(node => node.h > 0.5).map(node => {
        const band = { key: node.key, value: node.value, x1: xLeft + nodeW, y1: node.y, h1: node.h, x2: xCenter, y2: inCursor, h2: node.h };
        inCursor += node.h;
        return band;
      }),
      right: right.filter(node => node.h > 0.5).map(node => {
        const band = { key: node.key, value: node.value, x1: xCenter + nodeW, y1: outCursor, h1: node.h, x2: xRight, y2: node.y, h2: node.h };
        outCursor += node.h;
        return band;
      })
    };
    if (build >= 1) this.startParticles(state);
  },

  // ───────────── Particles: money travelling from each source, through the month, to each destination ─────────────

  pick(bands) {
    const total = bands.reduce((sum, band) => sum + band.value, 0);
    let roll = Math.random() * total;
    for (const band of bands) { roll -= band.value; if (roll <= 0) return band; }
    return bands[bands.length - 1];
  },

  spawn(state, particle, scatter) {
    const geometry = state.geometry;
    particle.from = this.pick(geometry.left).key;
    particle.to = this.pick(geometry.right).key;
    particle.laneIn = 0.12 + Math.random() * 0.76;
    particle.laneOut = 0.12 + Math.random() * 0.76;
    particle.speed = 0.00032 + Math.random() * 0.00018;
    particle.t = scatter ? Math.random() * 2 : 0;
    particle.r = 1.3 + Math.random() * 1.3;
  },

  bezier(band, lane, t) {
    const ya = band.y1 + band.h1 * lane;
    const yb = band.y2 + band.h2 * lane;
    const mx = (band.x1 + band.x2) / 2;
    const u = 1 - t;
    const x = u * u * u * band.x1 + 3 * u * u * t * mx + 3 * u * t * t * mx + t * t * t * band.x2;
    const y = u * u * u * ya + 3 * u * u * t * ya + 3 * u * t * t * yb + t * t * t * yb;
    return [x, y];
  },

  startParticles(state) {
    if (state.particleLoop || typeof Motion === 'undefined' || Motion.reduced) return;
    const geometry = state.geometry;
    if (!geometry || !geometry.left.length || !geometry.right.length) return;
    if (!state.particleLayer) {
      state.particleLayer = this.el('g', { class: 'money-flow-particles', 'aria-hidden': 'true' });
      state.svg.insertBefore(state.particleLayer, state.nodes);
      state.particles = [];
      if (typeof IntersectionObserver !== 'undefined') {
        state.visible = true;
        state.intersection = new IntersectionObserver(entries => {
          state.visible = entries[0].isIntersecting;
          if (state.visible) this.startParticles(state);
        });
        state.intersection.observe(state.root);
      }
      document.addEventListener('visibilitychange', () => { if (!document.hidden && state.root.isConnected) this.startParticles(state); });
    }
    const count = geometry.narrow ? 26 : 46;
    while (state.particles.length < count) {
      const dot = this.el('circle', { class: 'money-flow-particle', r: '2' });
      state.particleLayer.appendChild(dot);
      const particle = { dot };
      this.spawn(state, particle, true);
      state.particles.push(particle);
    }
    let last = null;
    state.particleLoop = Motion.schedule(now => {
      const g = state.geometry;
      const alive = state.root.isConnected && state.visible !== false && !document.hidden && !Motion.reduced && g && g.left.length && g.right.length;
      if (!alive) { state.particleLoop = null; return false; }
      const dt = last === null ? 16 : Math.min(48, now - last);
      last = now;
      const byKeyIn = new Map(g.left.map(band => [band.key, band]));
      const byKeyOut = new Map(g.right.map(band => [band.key, band]));
      state.particles.forEach(particle => {
        particle.t += dt * particle.speed;
        if (particle.t >= 2 || !byKeyIn.has(particle.from) || !byKeyOut.has(particle.to)) this.spawn(state, particle, false);
        const stage = particle.t < 1 ? 0 : 1;
        const local = stage === 0 ? particle.t : particle.t - 1;
        const band = stage === 0 ? byKeyIn.get(particle.from) : byKeyOut.get(particle.to);
        const [x, y] = this.bezier(band, stage === 0 ? particle.laneIn : particle.laneOut, local);
        const fade = Math.min(1, particle.t * 6, (2 - particle.t) * 6);
        const dim = state.hover && state.hover !== particle.from && state.hover !== particle.to ? 0.15 : 1;
        particle.dot.setAttribute('cx', x.toFixed(1));
        particle.dot.setAttribute('cy', y.toFixed(1));
        particle.dot.setAttribute('r', particle.r.toFixed(2));
        particle.dot.style.opacity = String(fade * dim);
      });
      return true;
    });
  },

  setDim(item, hover, key, opacity) {
    const dim = hover && hover !== key;
    item.ribbon.style.opacity = String((dim ? 0.12 : hover === key ? 0.62 : 1) * Math.min(1, opacity * 1.5));
    item.ribbon.classList.toggle('is-active', hover === key);
    item.label.style.opacity = String((dim ? 0.45 : 1) * Math.min(1, opacity * 1.4));
    item.node.style.opacity = String(Math.min(1, opacity * 2));
  },

  fit(text, maxWidth, size) {
    const approx = size * 0.52;
    const maxChars = Math.max(4, Math.floor(maxWidth / approx));
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
  },

  placeLabel(item, { x, y, anchor, nodeY, nodeX, name, amount, narrow, width }) {
    const nameSize = narrow ? 12.5 : 14;
    const amountSize = narrow ? 11 : 12.5;
    item.name.setAttribute('x', String(x));
    item.name.setAttribute('y', String(y - 3));
    item.name.setAttribute('text-anchor', anchor);
    item.name.textContent = this.fit(name, width, nameSize);
    item.amount.setAttribute('x', String(x));
    item.amount.setAttribute('y', String(y + amountSize + 1));
    item.amount.setAttribute('text-anchor', anchor);
    item.amount.textContent = this.fit(amount, width, amountSize);
    const dx = anchor === 'end' ? -1 : 1;
    const elbow = x - dx * 6;
    item.leader.setAttribute('d', Math.abs(y - nodeY) > 2 ? `M${nodeX},${nodeY}C${elbow},${nodeY} ${nodeX + dx * 2},${y} ${elbow},${y}` : '');
    item.hit.setAttribute('x', String(anchor === 'end' ? x - width : x - 4));
    item.hit.setAttribute('y', String(y - nameSize - 2));
    item.hit.setAttribute('width', String(width + 4));
    item.hit.setAttribute('height', String(nameSize + amountSize + 10));
    item.label.setAttribute('aria-label', `${name}: ${amount}`);
  }
};
