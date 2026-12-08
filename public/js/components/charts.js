// Hand-drawn canvas charts (donut, bars, lines). Same public API as before; every chart now keeps its state on the
// canvas, so a first draw builds the chart from zero (sweep, growth, stroke) and a later draw on the same canvas, or on
// a canvas that replaced it (Motion.morph sets __liveTarget), moves from the previous values to the new ones.
// All animation frames run inside Motion's single requestAnimationFrame loop.
const Charts = {
  FONT: "'Onest', ui-sans-serif, system-ui, sans-serif",

  // Theme-aware canvas colors (see utils/theme.js); charts redraw when the theme changes.
  color(name, fallback) {
    return typeof Theme !== 'undefined' ? Theme.color(name, fallback) : fallback;
  },

  resolve(canvas) {
    let target = canvas;
    while (target && target.__liveTarget) target = target.__liveTarget;
    return target;
  },

  redraw(container) {
    if (!container) return;
    container.querySelectorAll('canvas').forEach(canvas => canvas.__chartDraw?.());
  },

  copyCanvas(source, target) {
    if (!source?.__chartRender || !target) return;
    target.__chartRender = source.__chartRender;
    target.__chartDraw = () => target.__chartRender(target);
    target.__chartDraw();
  },

  // Sizes the backing store only when the CSS size changes and returns a context scaled to CSS pixels.
  prepare(canvas, width, height) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    if (canvas.style.width !== `${w}px`) canvas.style.width = `${w}px`;
    if (canvas.style.height !== `${h}px`) canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return ctx;
  },

  font(weight, size) {
    return `${weight} ${size}px ${this.FONT}`;
  },

  bindTooltip(canvas, hitTest, accessiblePoints) {
    canvas = this.resolve(canvas);
    canvas.__chartHitTest = hitTest;
    canvas.__chartAccessiblePoints = accessiblePoints || [];
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Enter Escape');
    canvas.setAttribute('aria-description', 'Pasa el puntero sobre los datos o usa las flechas y Enter para explorar. Escape oculta el detalle.');

    if (canvas.__chartTooltip && canvas.parentElement && canvas.__chartTooltip.parentElement !== canvas.parentElement) {
      canvas.parentElement.style.position = 'relative';
      canvas.parentElement.appendChild(canvas.__chartTooltip);
    }

    if (!canvas.__chartTooltip && canvas.parentElement) {
      const tooltip = document.createElement('div');
      tooltip.className = 'chart-tooltip';
      tooltip.id = `chart-tooltip-${Math.random().toString(36).slice(2)}`;
      tooltip.setAttribute('role', 'status');
      tooltip.setAttribute('aria-live', 'polite');
      tooltip.hidden = true;
      canvas.parentElement.style.position = 'relative';
      canvas.parentElement.appendChild(tooltip);
      canvas.__chartTooltip = tooltip;
      canvas.setAttribute('aria-describedby', tooltip.id);

      const hide = () => {
        tooltip.hidden = true;
        canvas.__chartHover = null;
        canvas.__chartDraw?.();
      };
      const show = (point) => {
        if (!point) return hide();
        tooltip.textContent = point.text;
        tooltip.hidden = false;
        const host = canvas.parentElement;
        const parentRect = host.getBoundingClientRect();
        const canvasRect = canvas.getBoundingClientRect();
        const x = canvasRect.left - parentRect.left + (point.x ?? canvas.clientWidth / 2);
        const y = canvasRect.top - parentRect.top + (point.y ?? 12);
        const width = tooltip.offsetWidth || 160;
        tooltip.style.left = `${Math.max(8, Math.min(x - width / 2, parentRect.width - width - 8))}px`;
        tooltip.style.top = `${Math.max(4, y - 44)}px`;
        if (canvas.__chartHover !== point.index) {
          canvas.__chartHover = point.index;
          canvas.__chartDraw?.();
        }
      };
      canvas.addEventListener('pointermove', event => {
        const rect = canvas.getBoundingClientRect();
        const x = (event.clientX - rect.left) * (canvas.clientWidth / rect.width);
        const y = (event.clientY - rect.top) * (canvas.clientHeight / rect.height);
        show(canvas.__chartHitTest?.(x, y));
      });
      canvas.addEventListener('pointerleave', hide);
      canvas.addEventListener('blur', hide);
      canvas.addEventListener('keydown', event => {
        const points = canvas.__chartAccessiblePoints || [];
        if (event.key === 'Escape') {
          hide();
          return;
        }
        if (!points.length || !['ArrowRight', 'ArrowLeft', 'Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        if (event.key === 'Enter' || event.key === ' ') {
          canvas.__chartKeyboardIndex = canvas.__chartKeyboardIndex ?? 0;
        } else {
          const direction = event.key === 'ArrowRight' ? 1 : -1;
          const index = canvas.__chartKeyboardIndex ?? (direction > 0 ? -1 : 0);
          canvas.__chartKeyboardIndex = (index + direction + points.length) % points.length;
        }
        show(points[canvas.__chartKeyboardIndex]);
      });
    }
  },

  // Starts (or retargets) the animation of a chart. `state.from` → `state.to` with `progress` 0..1; `entrance`
  // also animates the build-up (sweep / growth / stroke) the first time the chart is drawn.
  animate(canvas, state, entrance) {
    canvas.__chartAnim?.();
    if (typeof Motion === 'undefined') {
      state.progress = 1;
      state.build = 1;
      canvas.__chartDraw();
      return;
    }
    state.progress = 0;
    state.build = entrance ? 0 : 1;
    canvas.__chartAnim = Motion.tween({
      duration: entrance ? 1150 : 760,
      ease: entrance ? 'outQuint' : 'inOut',
      onUpdate: eased => {
        state.progress = eased;
        if (entrance) state.build = eased;
        canvas.__chartDraw();
      },
      onDone: () => { canvas.__chartAnim = null; }
    });
  },

  lerp(a, b, t) {
    return a + (b - a) * t;
  },

  // ---------------- Donut ----------------

  // `currency` is optional: without it amounts use the app currency, as before.
  drawDonut(canvas, segments, size, currency = null) {
    canvas = this.resolve(canvas);
    if (!canvas) return;
    const previous = canvas.__chart?.type === 'donut' ? canvas.__chart : null;
    const fromValues = previous ? this.donutCurrentValues(previous) : null;
    const state = {
      type: 'donut',
      size,
      currency,
      to: segments.map(segment => ({ ...segment })),
      from: fromValues,
      progress: 1,
      build: 1
    };
    canvas.__chart = state;
    canvas.__chartRender = target => {
      this.renderDonut(target, { ...state, progress: 1, build: 1 });
      // Copies (the Inicio favourite replica) need their own hover and keyboard tooltip, like bars and lines get.
      if (target !== canvas && target.__chartBound !== state) {
        target.__chartBound = state;
        this.bindDonutTooltip(target, state);
      }
    };
    canvas.__chartDraw = () => this.renderDonut(canvas, state);
    this.bindDonutTooltip(canvas, state);
    this.animate(canvas, state, !previous);
  },

  // Union of labels: values move label by label; a new label grows from 0, a removed one shrinks to 0.
  donutDisplaySegments(state) {
    const t = state.progress ?? 1;
    if (!state.from) return state.to.map(segment => ({ ...segment }));
    const fromMap = new Map(state.from.map(segment => [segment.label, segment]));
    const result = state.to.map(segment => {
      const old = fromMap.get(segment.label);
      fromMap.delete(segment.label);
      return { ...segment, value: this.lerp(old ? old.value : 0, segment.value, t) };
    });
    fromMap.forEach(old => {
      if (t < 1) result.push({ ...old, value: this.lerp(old.value, 0, t) });
    });
    return result;
  },

  donutCurrentValues(state) {
    return this.donutDisplaySegments(state).map(segment => ({ ...segment, value: segment.value * (state.build ?? 1) }));
  },

  donutGeometry(canvas, state) {
    const compact = Boolean(canvas.closest('.desktop-favorite-replica'));
    let size = compact ? 64 : state.size;
    size = Math.min(size, canvas.parentElement?.clientWidth || size);
    const radius = size / 2 - (compact ? 3 : 8);
    const thickness = compact ? 9 : Math.max(14, radius * 0.24);
    return { compact, size, cx: size / 2, cy: size / 2, radius, inner: radius - thickness, thickness };
  },

  donutMoney(state, value) {
    return state && state.currency ? formatearMoneda(value, state.currency) : formatearEuro(value);
  },

  renderDonut(canvas, state) {
    if (!canvas.isConnected && !canvas.closest) return;
    const geometry = this.donutGeometry(canvas, state);
    const { compact, size, cx, cy, radius, thickness } = geometry;
    const ctx = this.prepare(canvas, size, size);
    const segments = this.donutDisplaySegments(state);
    const total = segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0);
    const mid = radius - thickness / 2;

    ctx.lineWidth = thickness;
    ctx.strokeStyle = this.color('--chart-track', 'rgba(174,177,196,0.1)');
    ctx.beginPath();
    ctx.arc(cx, cy, mid, 0, Math.PI * 2);
    ctx.stroke();
    if (total <= 0) return;

    const build = state.build ?? 1;
    const sweepTotal = Math.PI * 2 * build;
    const gap = segments.length > 1 ? Math.min(0.035, 0.6 / segments.length) : 0;
    let angle = -Math.PI / 2;
    segments.forEach((segment, index) => {
      const slice = (Math.max(0, segment.value) / total) * sweepTotal;
      if (slice <= 0.0005) { angle += slice; return; }
      const hovered = canvas.__chartHover === index;
      ctx.beginPath();
      ctx.lineWidth = hovered ? thickness + 5 : thickness;
      ctx.strokeStyle = segment.color;
      ctx.lineCap = 'butt';
      ctx.arc(cx, cy, mid, angle + gap / 2, angle + Math.max(gap / 2, slice - gap / 2));
      ctx.stroke();
      angle += slice;
    });

    const totalTarget = state.to.reduce((sum, segment) => sum + Math.max(0, segment.value), 0);
    const fromTotal = state.from ? state.from.reduce((sum, segment) => sum + Math.max(0, segment.value), 0) : 0;
    const shownTotal = this.lerp(fromTotal, totalTarget, state.progress ?? 1);
    ctx.fillStyle = this.color('--text-primary', '#eceef4');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = this.donutMoney(state, Math.round(shownTotal * 100) / 100);
    let fontSize = compact ? 9 : Math.min(19, Math.max(13, radius * 0.2));
    ctx.font = this.font(700, fontSize);
    while (!compact && ctx.measureText(label).width > (radius - thickness) * 1.75 && fontSize > 10) {
      fontSize -= 1;
      ctx.font = this.font(700, fontSize);
    }
    ctx.fillText(label, cx, cy - (compact ? 0 : 7));
    if (!compact) {
      ctx.font = this.font(500, 11.5);
      ctx.fillStyle = this.color('--text-muted', '#8b8ea6');
      ctx.fillText('Total', cx, cy + 12);
    }
  },

  bindDonutTooltip(canvas, state) {
    const total = state.to.reduce((sum, segment) => sum + segment.value, 0);
    if (total <= 0 || !canvas.parentElement) return;
    const text = segment => `${segment.label}: ${this.donutMoney(state, segment.value)} (${((segment.value / total) * 100).toFixed(1)}%)`;
    const points = state.to.map((segment, index) => ({ text: text(segment), x: canvas.clientWidth / 2 || state.size / 2, y: 18, index }));
    this.bindTooltip(canvas, (x, y) => {
      const { cx, cy, radius, inner } = this.donutGeometry(canvas, state);
      const distance = Math.hypot(x - cx, y - cy);
      if (distance < inner - 2 || distance > radius + 4.5) return null; // half-pixel slack: pointer coordinates are sub-pixel
      let angle = Math.atan2(y - cy, x - cx) + Math.PI / 2;
      if (angle < 0) angle += Math.PI * 2;
      let accumulated = 0;
      for (let index = 0; index < state.to.length; index += 1) {
        accumulated += (state.to[index].value / total) * Math.PI * 2;
        if (angle <= accumulated) return { text: text(state.to[index]), x, y, index };
      }
      return null;
    }, points);
  },

  // ---------------- Bars ----------------

  drawBarChart(canvas, data, options = {}) {
    canvas = this.resolve(canvas);
    if (!canvas) return;
    const previous = canvas.__chart?.type === 'bar' ? canvas.__chart : null;
    const state = {
      type: 'bar',
      options,
      to: data.map(item => ({ ...item })),
      from: previous ? this.barCurrentValues(previous) : null,
      fromMax: previous ? previous.displayMax : null,
      progress: 1,
      build: 1
    };
    canvas.__chart = state;
    canvas.__chartRender = target => this.renderBars(target, { ...state, progress: 1, build: 1 });
    canvas.__chartDraw = () => this.renderBars(canvas, state);
    this.animate(canvas, state, !previous);
  },

  barDisplay(state) {
    const t = state.progress ?? 1;
    const fromMap = new Map((state.from || []).map(item => [item.label, item.value]));
    return state.to.map(item => ({
      ...item,
      value: this.lerp(state.from ? (fromMap.get(item.label) ?? 0) : item.value, item.value, state.from ? t : 1)
    }));
  },

  barCurrentValues(state) {
    return this.barDisplay(state).map(item => ({ ...item, value: item.value * (state.build ?? 1) }));
  },

  barLayout(canvas, state) {
    const compact = Boolean(canvas.closest('.desktop-favorite-replica'));
    const w = (canvas.parentElement?.clientWidth || 0) - (compact ? 16 : 0);
    const h = compact ? 54 : state.options.height || 190;
    const padding = compact ? { top: 4, right: 4, bottom: 18, left: 32 } : { top: 12, right: 6, bottom: 34, left: 62 };
    const count = Math.max(1, state.to.length);
    const chartW = w - padding.left - padding.right;
    const chartH = h - padding.top - padding.bottom;
    const gap = chartW / count;
    const barWidth = Math.min(gap * 0.56, 36);
    return { compact, w, h, padding, chartW, chartH, gap, barWidth };
  },

  renderBars(canvas, state) {
    const layout = this.barLayout(canvas, state);
    const { compact, w, h, padding, chartW, chartH, gap, barWidth } = layout;
    if (w <= 0) return;
    const ctx = this.prepare(canvas, w, h);
    if (!state.to.length) return;
    const t = state.progress ?? 1;
    const build = state.build ?? 1;
    const data = this.barDisplay(state);
    const targetMax = Math.max(...state.to.map(item => item.value), 1);
    const maxVal = state.fromMax ? this.lerp(state.fromMax, targetMax, t) : targetMax;
    state.displayMax = maxVal;

    const gridSteps = compact ? 2 : 4;
    ctx.lineWidth = 1;
    for (let i = 0; i <= gridSteps; i += 1) {
      const y = Math.round(padding.top + (chartH / gridSteps) * i) + 0.5;
      ctx.strokeStyle = this.color('--chart-grid', 'rgba(174,177,196,0.12)');
      ctx.setLineDash(i === gridSteps ? [] : [2, 4]);
      ctx.beginPath();
      ctx.moveTo(padding.left, y);
      ctx.lineTo(w - padding.right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = this.color('--chart-label', '#8b8ea6');
      ctx.font = this.font(500, compact ? 8 : 10.5);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatearEuro(maxVal - (maxVal / gridSteps) * i), padding.left - 8, y);
    }

    data.forEach((item, index) => {
      const x = padding.left + gap * index + (gap - barWidth) / 2;
      const stagger = Math.min(1, Math.max(0, build * 1.35 - index * (0.35 / Math.max(1, data.length))));
      const barH = Math.max(0, (item.value / maxVal) * chartH * stagger);
      const y = padding.top + chartH - barH;
      const r = Math.min(6, barWidth / 2, barH);
      ctx.globalAlpha = canvas.__chartHover === undefined || canvas.__chartHover === null || canvas.__chartHover === index ? 1 : 0.45;
      ctx.fillStyle = item.color || this.color('--accent', '#4ECDC4');
      ctx.beginPath();
      ctx.moveTo(x, padding.top + chartH);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + barWidth - r, y);
      ctx.quadraticCurveTo(x + barWidth, y, x + barWidth, y + r);
      ctx.lineTo(x + barWidth, padding.top + chartH);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = this.color('--chart-label', '#8b8ea6');
      ctx.font = this.font(500, compact ? 8 : 10.5);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const label = item.label.length > 7 ? `${item.label.slice(0, 6)}.` : item.label;
      ctx.fillText(label, x + barWidth / 2, padding.top + chartH + 9);
    });

    const options = state.options;
    const total = state.to.reduce((sum, item) => sum + Math.abs(item.value), 0);
    const text = item => `${options.seriesLabel ? `${options.seriesLabel} · ` : ''}${item.label}: ${formatearEuro(item.value)}${total > 0 ? ` (${((Math.abs(item.value) / total) * 100).toFixed(1)}%)` : ''}`;
    const points = state.to.map((item, index) => ({ text: text(item), x: padding.left + gap * index + gap / 2, y: padding.top + chartH / 2, index }));
    if (!canvas.__chartBound || canvas.__chartBound !== state) {
      canvas.__chartBound = state;
      this.bindTooltip(canvas, (x, y) => {
        const index = Math.floor((x - padding.left) / gap);
        if (index < 0 || index >= state.to.length) return null;
        const item = state.to[index];
        const barX = padding.left + gap * index + (gap - barWidth) / 2;
        const barY = padding.top + chartH - (item.value / targetMax) * chartH;
        if (x < barX - 4 || x > barX + barWidth + 4 || y < barY - 6 || y > padding.top + chartH) return null;
        return { ...points[index], y: barY };
      }, points);
    }
  },

  // ---------------- Lines ----------------

  drawLineChart(canvas, datasets, labels, options = {}) {
    canvas = this.resolve(canvas);
    if (!canvas) return;
    const previous = canvas.__chart?.type === 'line' && canvas.__chart.labels.length === labels.length ? canvas.__chart : null;
    const state = {
      type: 'line',
      options,
      labels: [...labels],
      to: datasets.map(dataset => ({ ...dataset, data: [...dataset.data] })),
      from: previous ? this.lineCurrentValues(previous) : null,
      progress: 1,
      build: 1
    };
    canvas.__chart = state;
    canvas.__chartRender = target => this.renderLines(target, { ...state, progress: 1, build: 1 });
    canvas.__chartDraw = () => this.renderLines(canvas, state);
    this.animate(canvas, state, !previous);
  },

  lineDisplay(state) {
    const t = state.progress ?? 1;
    return state.to.map((dataset, datasetIndex) => {
      const old = state.from?.find(item => item.label === dataset.label) || state.from?.[datasetIndex];
      return { ...dataset, data: dataset.data.map((value, index) => (old ? this.lerp(old.data[index] ?? 0, value, t) : value)) };
    });
  },

  lineCurrentValues(state) {
    return this.lineDisplay(state);
  },

  renderLines(canvas, state) {
    const compact = Boolean(canvas.closest('.desktop-favorite-replica'));
    const options = state.options;
    const w = (canvas.parentElement?.clientWidth || 0) - (compact ? 16 : 0);
    const h = compact ? 54 : options.height || 210;
    if (w <= 0) return;
    const ctx = this.prepare(canvas, w, h);
    const labels = state.labels;
    if (!state.to.length || !labels.length) return;
    const padding = compact ? { top: 4, right: 4, bottom: 18, left: 32 } : { top: 12, right: 10, bottom: 34, left: 62 };
    const chartW = w - padding.left - padding.right;
    const chartH = h - padding.top - padding.bottom;
    const datasets = this.lineDisplay(state);
    const allVals = datasets.flatMap(dataset => dataset.data);
    const maxVal = Math.max(...allVals, 1);
    const minVal = Math.min(0, ...allVals);
    const range = maxVal - minVal || 1;
    const format = value => (options.valueFormatter ? options.valueFormatter(value) : formatearEuro(value));
    const gap = chartW / (labels.length - 1 || 1);
    const yOf = value => padding.top + chartH - ((value - minVal) / range) * chartH;

    const gridSteps = compact ? 2 : 4;
    for (let i = 0; i <= gridSteps; i += 1) {
      const y = Math.round(padding.top + (chartH / gridSteps) * i) + 0.5;
      ctx.strokeStyle = this.color('--chart-grid', 'rgba(174,177,196,0.12)');
      ctx.lineWidth = 1;
      ctx.setLineDash(i === gridSteps ? [] : [2, 4]);
      ctx.beginPath();
      ctx.moveTo(padding.left, y);
      ctx.lineTo(w - padding.right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = this.color('--chart-label', '#8b8ea6');
      ctx.font = this.font(500, compact ? 8 : 10.5);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(format(maxVal - (range / gridSteps) * i), padding.left - 8, y);
    }

    const build = state.build ?? 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, padding.left + chartW * build + 6, h);
    ctx.clip();
    datasets.forEach(dataset => {
      const points = dataset.data.map((value, index) => [padding.left + gap * index, yOf(value)]);
      const trace = () => {
        ctx.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length; i += 1) {
          const [x0, y0] = points[i - 1];
          const [x1, y1] = points[i];
          const mx = (x0 + x1) / 2;
          ctx.bezierCurveTo(mx, y0, mx, y1, x1, y1);
        }
      };
      const gradient = ctx.createLinearGradient(0, padding.top, 0, padding.top + chartH);
      gradient.addColorStop(0, `color-mix(in srgb, ${dataset.color} 22%, transparent)`);
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.beginPath();
      trace();
      ctx.lineTo(points[points.length - 1][0], padding.top + chartH);
      ctx.lineTo(points[0][0], padding.top + chartH);
      ctx.closePath();
      try { ctx.fillStyle = gradient; ctx.fill(); } catch { /* color-mix unsupported in canvas: skip the area */ }
      ctx.beginPath();
      trace();
      ctx.strokeStyle = dataset.color;
      ctx.lineWidth = compact ? 1.5 : 2.25;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      points.forEach(([x, y]) => {
        ctx.beginPath();
        ctx.fillStyle = this.color('--bg-secondary', '#16213e');
        ctx.arc(x, y, compact ? 1.8 : 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = dataset.color;
        ctx.stroke();
      });
    });
    ctx.restore();

    const labelStep = compact ? Math.ceil(labels.length / Math.max(2, Math.floor(chartW / 26))) : Math.ceil(labels.length / Math.max(2, Math.floor(chartW / 54)));
    labels.forEach((label, i) => {
      if (i % labelStep !== 0 && i !== labels.length - 1) return;
      ctx.fillStyle = this.color('--chart-label', '#8b8ea6');
      ctx.font = this.font(500, compact ? 8 : 10.5);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(label, padding.left + gap * i, padding.top + chartH + 9);
    });

    if (canvas.__chartBound !== state) {
      canvas.__chartBound = state;
      const finalPoints = state.to.flatMap(dataset => dataset.data.map((value, index) => ({
        text: `${dataset.label || 'Serie'} · ${labels[index]}: ${format(value)}`,
        x: padding.left + gap * index,
        y: yOf(value)
      })));
      this.bindTooltip(canvas, (x, y) => {
        let nearest = null;
        let distance = Infinity;
        finalPoints.forEach(point => {
          const candidate = Math.hypot(point.x - x, point.y - y);
          if (candidate < distance) { distance = candidate; nearest = point; }
        });
        return distance <= 14 ? nearest : null;
      }, finalPoints);
    }
  }
};

if (typeof document !== 'undefined') document.addEventListener('themechange', () => Charts.redraw(document));
