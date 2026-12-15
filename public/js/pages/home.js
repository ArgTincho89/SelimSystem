const HomePage = {
  currentMonth: null,
  chartResizeObserver: null,
  statFitObserver: null,
  favorite: null,
  desktopStatsRow: null,
  desktopAnalyticsRoot: null,
  renderToken: 0,
  flowRoot: null,

  // "Flujo del mes" hero (components/moneyFlow.js). Its nodes open the same movement detail as the metric cards.
  renderFlow(summary, overview, owners, transactions = [], categories = []) {
    const model = MoneyFlow.model(this.flowSummary(summary, overview, transactions, categories), owners);
    const { available } = this.flowCurrencyChoice(summary, overview);
    const caption = available.length > 1
      ? `Importes en ${model.currency}. Elegí otra moneda para ver su flujo.`
      : `Importes en ${model.currency}. Tocá un tramo para ver sus movimientos.`;
    const options = {
      hidden: this.isHidden('home'),
      caption,
      currencies: available,
      selectedCurrency: model.currency,
      onCurrency: code => {
        try { localStorage.setItem('pate_flow_currency', code); } catch (error) { /* per-device preference only */ }
        this.render({ month: this.currentMonth });
      },
      onSelect: kind => this.showEconomicMovements(overview, kind)
    };
    const flow = MoneyFlow.create(model, options);
    flow.__liveData = { model, options };
    this.flowRoot = flow;
    return flow;
  },

  // A re-render morphs the new flow back into the old live node, so the stored reference can be detached.
  liveFlow() {
    return document.querySelector('[data-live-key="money-flow"]') || this.flowRoot;
  },

  // Currencies with movements this month (app currency first) and the one the flow shows: the one the person
  // picked on this device if it has movements, else the app currency if it has, else the selected one.
  flowCurrencyChoice(summary, overview) {
    const active = summary?.activeCurrency || 'ARS';
    const activity = total => Math.max(0, Number(total.income) || 0) + Math.max(0, Number(total.expenses) || 0) + Math.max(0, Number(total.refunds) || 0);
    const totals = (overview?.currencies || []).filter(total => total.currency && activity(total) > 0.005)
      .sort((a, b) => (a.currency === active ? -1 : b.currency === active ? 1 : activity(b) - activity(a)));
    const available = totals.map(total => total.currency);
    let stored = null;
    try { stored = localStorage.getItem('pate_flow_currency'); } catch (error) { stored = null; }
    const chosen = available.includes(stored) ? stored : (available.includes(active) ? active : (available[0] || active));
    return { active, chosen, available, totals };
  },

  // The summary totals only the app currency. For another currency the flow and the analytics use that currency's
  // overview totals, with categories and fixed/variable rebuilt from the month's movements in its accounts.
  flowSummary(summary, overview, transactions, categories) {
    const { active, chosen, totals } = this.flowCurrencyChoice(summary, overview);
    if (chosen === active) return summary;
    const selected = totals.find(total => total.currency === chosen);
    if (!selected) return summary;
    const byId = new Map((categories || []).map(category => [category.id, category]));
    const topOf = id => {
      let category = byId.get(id);
      for (let guard = 0; category && category.parentId && byId.has(category.parentId) && guard < 10; guard += 1) category = byId.get(category.parentId);
      return category || null;
    };
    const net = new Map();
    let fijos = 0;
    let variables = 0;
    const entryFor = (map, category) => {
      if (!map.has(category.id)) map.set(category.id, { id: category.id, nombre: category.nombre, color: category.color, parentId: category.parentId || null, neto: 0, children: new Map() });
      return map.get(category.id);
    };
    (transactions || []).forEach(tx => {
      // Same currency the overview totals use: the account one.
      const currency = (this.accountCurrency && this.accountCurrency.get(tx.accountId)) || tx.currencyCode || tx.currency;
      if (currency !== selected.currency || tx.isTransfer || tx.status === 'pending' || tx.pendingConfirmation) return;
      if (tx.tipo !== 'expense' && tx.tipo !== 'refund') return;
      const amount = (tx.tipo === 'refund' ? -1 : 1) * Math.abs(Number(tx.monto) || 0);
      if (tx.tipo === 'expense') {
        if (tx.clasificacion === 'fijo') fijos += amount;
        else variables += amount;
      }
      const top = tx.categoryId ? topOf(tx.categoryId) : null;
      if (!top) return;
      const parent = entryFor(net, top);
      parent.neto += amount;
      const own = byId.get(tx.categoryId);
      if (own && own.id !== top.id) entryFor(parent.children, own).neto += amount;
    });
    const plain = entry => ({ ...entry, children: [...entry.children.values()].filter(child => child.neto > 0).map(plain) });
    return {
      ...summary,
      activeCurrency: selected.currency,
      ingresos: Math.max(0, Number(selected.income) || 0),
      gastosNetos: Math.max(0, Number(selected.netExpenses) || 0),
      fijos,
      variables,
      porCategoria: [...net.values()].map(plain)
    };
  },

  // Stable keys so a re-render (month, filters) morphs the totals instead of replacing them.
  keyStatValues(row) {
    $$('.stat-card', row).forEach((card, cardIndex) => {
      $$('.stat-currency-amount', card).forEach((amount, index) => {
        amount.dataset.liveKey = `stat:${cardIndex}:${index}`;
      });
    });
  },

  async render(params) {
    const content = $('#page-content');
    const navbar = $('#navbar');
    const desktop = App.isDesktop();
    navbar.style.display = '';
    content.style.paddingBottom = '';

    this.currentMonth = params?.month || getCurrentMonth();
    const token = ++this.renderToken;

    // Re-rendering Inicio (another month, filters, after saving): keep the current screen on display while the data
    // loads, then swap in place and let live nodes (flow, charts, totals, bars) move from their old values.
    const canMorph = Boolean(content.querySelector(':scope > [data-live-key="money-flow"], :scope > .home-hero-slot > [data-live-key="money-flow"]'));
    if (canMorph) {
      content.classList.add('is-refreshing');
    } else {
      content.classList.add('page-content-fade');
      content.innerHTML = '<div class="loading">Cargando...</div>';
    }

    try {
      const [summary, transactions, categories, accounts, owners, overview, installments] = await Promise.all([
        API.summary.get(this.currentMonth),
        API.transactions.list(this.currentMonth),
        API.categories.list(),
        API.accounts.list(),
        API.owners.list().catch(() => []),
        API.finance.overview(this.currentMonth),
        API.installments.occurrences(this.currentMonth).catch(() => [])
      ]);

      if (token !== this.renderToken) return;
      localStorage.setItem('pate_app_currency', summary.activeCurrency || 'ARS');
      this.accountCurrency = new Map((accounts || []).map(account => [account.id, account.currency]));
      const renderOptions = { desktop, accounts, owners, overview, installments };
      if (canMorph && typeof Motion !== 'undefined') {
        const restoreScroll = captureScroll(content);
        const transactionScroll = $('.desktop-home-transaction-scroll', content)?.scrollTop || 0;
        const previous = document.createElement('div');
        previous.append(...content.childNodes);
        this.renderContent(content, summary, transactions, categories, renderOptions);
        Motion.morph(previous, content);
        [...content.children].forEach(node => Motion.revealed.add(node));
        content.querySelectorAll('.transaction-item, .day-header').forEach(node => Motion.revealed.add(node));
        const transactionList = $('.desktop-home-transaction-scroll', content);
        if (transactionList) transactionList.scrollTop = transactionScroll;
        restoreScroll();
        content.classList.remove('is-refreshing');
        content.classList.add('visible');
        return;
      }
      content.classList.remove('is-refreshing');
      const restoreScroll = canMorph ? captureScroll(content) : null;
      this.renderContent(content, summary, transactions, categories, renderOptions);
      restoreScroll?.();
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          content.classList.add('visible');
        });
      });
    } catch (err) {
      if (token !== this.renderToken) return;
      content.classList.remove('is-refreshing');
      content.innerHTML = `<div class="empty-state"><p>Error: ${err.message}</p></div>`;
      content.classList.add('visible');
    }
  },

  renderContent(content, summary, transactions, categories, options = {}) {
    this.statFitObserver?.disconnect();
    if (options.desktop) {
      this.renderDesktopContent(content, summary, transactions, categories, options);
      return;
    }

    const catMap = {};
    categories.forEach(c => catMap[c.id] = c);

    content.innerHTML = '';

    let transactionPane = content;

    const monthNav = createMonthSelector(this.currentMonth, (newMonth) => {
      this.currentMonth = newMonth;
      Router.navigate(`/home?month=${newMonth}`);
    }, { allowFuture: true });
    transactionPane.appendChild(monthNav);
    transactionPane.appendChild(this.renderFlow(summary, options.overview, options.owners || [], transactions, categories));

    const incomeHidden = this.isHidden('home');

    const statsRow = create('div', { className: 'stats-row home-stats' });

    const overview = options.overview || { currencies: [], movements: [], transfers: [], pending: { obligations: [], rents: [] } };
    const incomeCard = this.createStat('Ingresos', this.overviewMetricCurrencyRows(overview, 'income'), 'var(--income-color)');
    this.attachEconomicDrilldown(incomeCard, overview, 'income');
    statsRow.appendChild(incomeCard);
    const expenseCard = this.createStat('Gastos', this.overviewMetricCurrencyRows(overview, 'netExpenses'), 'var(--expense-color)');
    this.attachEconomicDrilldown(expenseCard, overview, 'net-expense');
    statsRow.appendChild(expenseCard);
    const activeSavings = overview.currencies?.find(total => total.currency === overview.activeCurrency)?.savings || 0;
    const savingsColor = activeSavings >= 0 ? 'var(--success)' : 'var(--danger)';
    const savingsCard = this.createStat('Ahorro', this.overviewMetricCurrencyRows(overview, 'savings'), savingsColor);
    this.attachEconomicDrilldown(savingsCard, overview, 'savings');
    statsRow.appendChild(savingsCard);

    this.keyStatValues(statsRow);
    const sensitiveValues = $$('.stat-value', statsRow);
    if (incomeHidden) {
      sensitiveValues.forEach(value => value.classList.add('income-blurred'));
    }

    if (!options.desktop) transactionPane.appendChild(statsRow);
    if (!options.desktop) transactionPane.appendChild(this.renderAccountCards(options.accounts || []));
    if (!options.desktop) {
      const analytics = create('section', { className: 'home-analytics', 'aria-label': 'Analítica' });
      analytics.appendChild(create('h2', { className: 'page-title', textContent: 'Analítica' }));
      const analyticsContent = create('div', { className: 'home-analytics-content' });
      SummaryPage.renderContent(analyticsContent, this.flowSummary(summary, options.overview, transactions, categories), [], null, {
        suppressStats: true,
        analyticsOnly: true,
        categoryDisclosure: true
      });
      analyticsContent.appendChild(SummaryPage.renderIvaByOwner(summary, (options.owners || []).filter(owner => (owner.roles || ['owner']).includes('owner'))));
      analytics.appendChild(analyticsContent);
      transactionPane.appendChild(analytics);
    }
    if (!options.desktop) {
      this.observeStatRow(statsRow);
      requestAnimationFrame(() => this.fitStatValues(statsRow));
    }

    const installmentSection = this.renderInstallmentSection(options.installments, categories);
    if (installmentSection) transactionPane.appendChild(installmentSection);

    if (transactions.length > 0 || this.hasActiveFilters()) {
      const txSection = create('div');

      const txHeader = create('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' } });
      txHeader.appendChild(create('h3', {
        textContent: 'Transacciones',
        style: { fontSize: 'var(--font-md)', margin: 0 }
      }));

      const txActions = create('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } });

      const SVG_EYE_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
      const SVG_EYE_CLOSED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

      const eyeBtn = create('button', {
        className: 'eye-toggle-btn',
        innerHTML: incomeHidden ? SVG_EYE_CLOSED : SVG_EYE_OPEN,
        title: incomeHidden ? 'Mostrar ingresos' : 'Ocultar ingresos'
      });
      on(eyeBtn, 'click', () => {
        const nowHidden = !this.isHidden('home');
        this.applyStatsPrivacy(nowHidden);
        sensitiveValues.forEach(value => value.classList.toggle('income-blurred', nowHidden));
        eyeBtn.setAttribute('aria-pressed', String(nowHidden));
        eyeBtn.innerHTML = nowHidden ? SVG_EYE_CLOSED : SVG_EYE_OPEN;
        eyeBtn.title = nowHidden ? 'Mostrar ingresos' : 'Ocultar ingresos';
      });
      txActions.appendChild(eyeBtn);

      const filterBtn = create('button', {
        className: 'btn btn-sm btn-ghost btn-filter',
        textContent: 'Filtro',
        'aria-pressed': String(this.hasActiveFilters())
      });
      filterBtn.classList.toggle('active', this.hasActiveFilters());
      txActions.appendChild(filterBtn);
      txHeader.appendChild(txActions);
      txSection.appendChild(txHeader);

      const transactionList = create('div');
      txSection.appendChild(transactionList);
      const drawTransactions = () => {
        transactionList.replaceChildren();
        this.renderMobileTransactions(transactionList, transactions, catMap);
      };
      on(filterBtn, 'click', () => this.showFilterModal(categories, transactions, filterBtn, drawTransactions));
      drawTransactions();

      transactionPane.appendChild(txSection);
    } else {
      transactionPane.appendChild(create('div', {
        className: 'empty-state',
        innerHTML: '<div class="empty-state-icon">📊</div><p class="empty-state-text">No hay transacciones este mes</p>'
      }));
    }

    const fab = create('button', {
      className: 'fab',
      textContent: '+',
      title: 'Agregar transacción'
    });
    on(fab, 'click', () => TransactionForm.show(
      () => this.render({ month: this.currentMonth })
    ));
    content.appendChild(fab);
  },

  renderDesktopContent(content, summary, transactions, categories, options) {
    this.chartResizeObserver?.disconnect();
    this.favorite = this.readDesktopFavorite();
    content.innerHTML = '';
    content.appendChild(create('h1', { className: 'visually-hidden', textContent: 'Inicio' }));

    let hidden = this.isHidden('home');
    const overview = options.overview || { currencies: [], movements: [], transfers: [], pending: { obligations: [], rents: [] } };
    const activeSavings = overview.currencies?.find(total => total.currency === overview.activeCurrency)?.savings || 0;
    const values = {
      ingresos: this.overviewMetricCurrencyRows(overview, 'income'),
      gastosNetos: this.overviewMetricCurrencyRows(overview, 'netExpenses'),
      ahorro: this.overviewMetricCurrencyRows(overview, 'savings')
    };

    const statsRow = create('div', { className: 'stats-row desktop-home-stats home-stats', 'aria-label': 'Resumen del mes' });
    this.desktopStatsRow = statsRow;
    const descriptors = [
      { id: 'ingresos', label: 'Ingresos', color: 'var(--income-color)', type: 'income' },
      { id: 'gastosNetos', label: 'Gastos', color: 'var(--expense-color)', type: 'net-expense' },
      { id: 'ahorro', label: 'Ahorro', color: activeSavings > 0 ? 'var(--success)' : activeSavings < 0 ? 'var(--danger)' : 'var(--text-primary)', type: 'savings' }
    ];

    this.renderDesktopStats(statsRow, descriptors, values, hidden, overview);

    const controls = create('div', { className: 'desktop-home-controls', 'aria-label': 'Controles de inicio' });
    const controlActions = create('div', { className: 'desktop-control-actions' });
    const newTransaction = create('button', {
      className: 'btn btn-primary desktop-new-transaction',
      type: 'button',
      innerHTML: '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg><span>Nueva transacción</span>'
    });
    on(newTransaction, 'click', () => TransactionForm.show(() => this.render({ month: this.currentMonth })));
    controlActions.appendChild(newTransaction);

    const eyeOpen = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeClosed = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
    const eyeButton = create('button', {
      className: 'eye-toggle-btn desktop-eye-toggle',
      type: 'button',
      innerHTML: hidden ? eyeClosed : eyeOpen,
      title: hidden ? 'Mostrar métricas principales' : 'Ocultar métricas principales',
      'aria-label': hidden ? 'Métricas principales ocultas' : 'Métricas principales visibles',
      'aria-pressed': String(hidden)
    });
    on(eyeButton, 'click', () => {
      const shouldHide = !this.isHidden('home');
      this.applyStatsPrivacy(shouldHide);
      hidden = shouldHide;
      eyeButton.innerHTML = shouldHide ? eyeClosed : eyeOpen;
      eyeButton.title = shouldHide ? 'Mostrar métricas principales' : 'Ocultar métricas principales';
      eyeButton.setAttribute('aria-label', shouldHide ? 'Métricas principales ocultas' : 'Métricas principales visibles');
      eyeButton.setAttribute('aria-pressed', String(shouldHide));
      this.renderDesktopStats(statsRow, descriptors, values, shouldHide, overview);
      this.renderFavoriteSlot();
      if (this.liveFlow()) MoneyFlow.setHidden(this.liveFlow(), shouldHide);
    });
    controlActions.appendChild(eyeButton);

    const filterButton = create('button', {
      className: `btn btn-sm btn-ghost btn-filter desktop-filter-btn${this.hasActiveFilters() ? ' active' : ''}`,
      type: 'button',
      textContent: 'Filtro',
      'aria-pressed': String(this.hasActiveFilters())
    });
    controlActions.appendChild(filterButton);

    const monthSelector = createMonthSelector(this.currentMonth, (newMonth) => {
      this.currentMonth = newMonth;
      Router.navigate(`/home?month=${newMonth}`);
    }, { allowFuture: true, formatMonthLabel });
    monthSelector.classList.add('desktop-month-selector');
    monthSelector.setAttribute('aria-label', 'Seleccionar mes');
    monthSelector.querySelectorAll('button')[0].setAttribute('aria-label', 'Mes anterior');
    monthSelector.querySelectorAll('button')[1].setAttribute('aria-label', 'Mes siguiente');
    controls.appendChild(controlActions);
    controls.appendChild(monthSelector);
    content.appendChild(controls);
    content.appendChild(this.renderFlow(summary, overview, options.owners || [], transactions, categories));
    content.appendChild(statsRow);
    content.appendChild(this.renderAccountCards(options.accounts || []));

    const workspace = create('div', { className: 'desktop-home-workspace' });
    const transactionsPanel = create('section', { className: 'desktop-home-transactions', 'aria-label': 'Transacciones' });
    const transactionHeading = create('h2', { className: 'page-title desktop-home-title', textContent: 'Transacciones' });
    transactionsPanel.appendChild(transactionHeading);
    const desktopInstallments = this.renderInstallmentSection(options.installments, categories);
    if (desktopInstallments) transactionsPanel.appendChild(desktopInstallments);
    const transactionList = create('div', { className: 'desktop-home-transaction-scroll' });
    const drawTransactions = () => {
      transactionList.replaceChildren();
      this.renderDesktopTransactions(transactionList, transactions, categories);
    };
    drawTransactions();
    on(filterButton, 'click', () => this.showFilterModal(categories, transactions, filterButton, drawTransactions));
    transactionsPanel.appendChild(transactionList);

    const analyticsPanel = create('section', { className: 'desktop-home-analytics', 'aria-label': 'Analítica' });
    analyticsPanel.appendChild(create('h2', { className: 'page-title desktop-analytics-title', textContent: 'Analítica' }));
    const analyticsContent = create('div', { className: 'desktop-home-analytics-scroll' });
    this.desktopAnalyticsRoot = analyticsContent;
    SummaryPage.renderContent(analyticsContent, this.flowSummary(summary, overview, transactions, categories), [], null, {
      suppressStats: true,
      analyticsOnly: true,
      categoryDisclosure: true
    });
    analyticsContent.appendChild(SummaryPage.renderIvaByOwner(summary, (options.owners || []).filter(owner => (owner.roles || ['owner']).includes('owner'))));
    this.refreshFavoriteSources(analyticsContent);
    this.renderFavoriteSlot();
    requestAnimationFrame(() => this.renderFavoriteSlot());

    analyticsPanel.appendChild(analyticsContent);
    workspace.appendChild(transactionsPanel);
    workspace.appendChild(analyticsPanel);
    content.appendChild(workspace);
    this.chartResizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        Charts.redraw(analyticsContent);
        Charts.redraw(statsRow);
      });
    });
    this.chartResizeObserver.observe(analyticsPanel);
    requestAnimationFrame(() => Charts.redraw(analyticsContent));
  },

  renderDesktopStats(container, descriptors, values, hidden, overview) {
    container.replaceChildren();
    const metricIcons = {
      ingresos: '<path d="M12 19V5M5 12l7-7 7 7"/>',
      gastos: '<path d="M12 5v14m-7-7 7 7 7-7"/>',
      gastosNetos: '<path d="M4 7h16M4 12h10M4 17h6"/>',
      ahorro: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c0-1.1-1.3-2-3-2s-3 .9-3 2 1.3 2 3 2 3 .9 3 2-1.3 2-3 2-3-.9-3-2M12 6v12"/>'
    };
    descriptors.forEach(({ id, label, color, type }) => {
      const card = create('article', { className: `stat-card desktop-stat-card desktop-stat-${id}` });
      if (type) {
        card.setAttribute('role', 'button');
        card.setAttribute('tabindex', '0');
        card.setAttribute('aria-label', `Ver movimientos: ${label}`);
        on(card, 'click', () => this.showEconomicMovements(overview, type));
        on(card, 'keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.showEconomicMovements(overview, type);
          }
        });
      }
      const labelRow = create('div', { className: 'desktop-stat-label-row' });
      const heading = create('span', { className: 'desktop-stat-heading' });
      heading.appendChild(create('span', {
        className: 'desktop-stat-icon',
        dataset: { metricIcon: id },
        'aria-hidden': 'true',
        style: { color },
        innerHTML: `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${metricIcons[id]}</svg>`
      }));
      heading.appendChild(create('div', { className: 'stat-label', textContent: label }));
      labelRow.appendChild(heading);
      card.appendChild(labelRow);
      const value = create('div', { className: `stat-value${hidden ? ' income-blurred' : ''}` });
      value.style.color = color;
      if (hidden) value.textContent = '••••••';
      else this.fillStatValue(value, values[id]);
      card.appendChild(value);
      container.appendChild(card);
    });
    this.keyStatValues(container);
    this.observeStatRow(container);
    requestAnimationFrame(() => this.fitStatValues(container));
  },

  readDesktopFavorite() {
    const storageKey = 'pate_home_favorite';
    const saved = localStorage.getItem(storageKey);
    if (!saved) return null;
    try {
      const favorite = JSON.parse(saved);
      if (favorite?.type === 'category-breakdown' || favorite?.key === 'category-breakdown') {
        localStorage.removeItem(storageKey);
        return null;
      }
      const allowedFavorites = new Set([
        'category-chart:expense-distribution',
        'expense-split:fixed-variable',
        'income-split:income-ab'
      ]);
      if (allowedFavorites.has(`${favorite?.type}:${favorite?.key}`)
        || favorite?.type === 'income-split' && String(favorite?.key || '').startsWith('income-ab:')) return favorite;
    } catch {
      // Legacy metric-only favorites are intentionally discarded.
    }
    localStorage.removeItem(storageKey);
    return null;
  },

  refreshFavoriteSources(root) {
    if (!root) return;
    root.querySelectorAll('[data-favorite-type][data-favorite-key]').forEach(source => {
      source.classList.add('desktop-favorite-source');
      const label = source.dataset.favoriteLabel || source.querySelector('.chart-title, .goal-progress-label, summary, h3')?.textContent?.trim() || 'Analítica';
      source.dataset.favoriteLabel = label;
      let button = source.querySelector(':scope > .analytics-favorite-toggle');
      if (!button) {
        button = create('button', { className: 'analytics-favorite-toggle', type: 'button' });
        on(button, 'click', () => this.toggleDesktopFavorite(source, button));
        source.appendChild(button);
      }
      this.updateFavoriteToggle(source, button);
    });
  },

  updateFavoriteToggle(source, button) {
    const selected = this.favorite?.type === source.dataset.favoriteType
      && this.favorite?.key === source.dataset.favoriteKey;
    const label = source.dataset.favoriteLabel || 'Analítica';
    button.classList.toggle('selected', selected);
    button.textContent = selected ? '★' : '☆';
    button.setAttribute('aria-label', selected ? `Quitar ${label} de favoritos` : `Marcar ${label} como favorito`);
    button.setAttribute('title', selected ? `Quitar ${label} de favoritos` : `Marcar ${label} como favorito`);
    button.setAttribute('aria-pressed', String(selected));
  },

  toggleDesktopFavorite(source, button) {
    const selected = this.favorite?.type === source.dataset.favoriteType
      && this.favorite?.key === source.dataset.favoriteKey;
    this.favorite = selected ? null : {
      type: source.dataset.favoriteType,
      key: source.dataset.favoriteKey,
      label: source.dataset.favoriteLabel
    };
    if (this.favorite) localStorage.setItem('pate_home_favorite', JSON.stringify(this.favorite));
    else localStorage.removeItem('pate_home_favorite');
    this.refreshFavoriteSources(this.desktopAnalyticsRoot);
    this.renderFavoriteSlot();
    button.focus();
  },

  renderFavoriteSlot() {
    if (!this.desktopStatsRow) return;
    this.desktopStatsRow.querySelector('.desktop-favorite-card')?.remove();
    if (!this.favorite) return;

    const source = Array.from(this.desktopAnalyticsRoot?.querySelectorAll('[data-favorite-type][data-favorite-key]') || [])
      .find(node => node.dataset.favoriteType === this.favorite.type && node.dataset.favoriteKey === this.favorite.key);
    const favoriteCard = source ? source.cloneNode(true) : create('article', { className: 'desktop-favorite-card desktop-favorite-replica' });
    favoriteCard.classList.add('desktop-favorite-card', 'desktop-favorite-replica');
    favoriteCard.classList.remove('desktop-favorite-source');
    favoriteCard.setAttribute('aria-label', `Favorito: ${this.favorite.label || 'Analítica'}`);
    favoriteCard.setAttribute('tabindex', '0');
    favoriteCard.querySelectorAll('.analytics-favorite-toggle, .chart-tooltip').forEach(node => node.remove());
    // The replica is a copy: it must never take over the live identity of the source chart during a morph.
    favoriteCard.querySelectorAll('[data-live-key]').forEach(node => node.removeAttribute('data-live-key'));
    favoriteCard.querySelectorAll('.chart-title').forEach(node => node.remove());

    const favoriteLayouts = {
      'category-chart': 'donut',
      'expense-split': 'donut',
      'income-split': 'donut',
    };
    const layout = favoriteLayouts[this.favorite.type];
    if (layout) favoriteCard.classList.add(`desktop-favorite-${layout}`);

    favoriteCard.querySelectorAll('canvas').forEach(canvas => {
      canvas.parentElement?.classList.add('desktop-favorite-chart-wrap');
    });

    const legend = Array.from(favoriteCard.children).find(child =>
      child.matches('.fv-legend, .burn-legend') || child.querySelector('.category-badge')
    );
    if (legend) {
      legend.classList.add('desktop-favorite-legend');
      const entries = Array.from(legend.children);
      const visibleEntryLimit = 2;
      if (entries.length > visibleEntryLimit) {
        entries.slice(visibleEntryLimit).forEach(entry => entry.remove());
        legend.appendChild(create('span', {
          className: 'desktop-favorite-legend-more',
          textContent: `+${entries.length - visibleEntryLimit} más`,
          title: 'Explora el gráfico con el teclado para ver todos los valores',
          'aria-label': 'Explora el gráfico con el teclado para ver todos los valores'
        }));
      }
    }

    if (this.favorite.type === 'month-overview' && legend) {
      Array.from(favoriteCard.children)
        .filter(child => child !== legend && child.classList.contains('category-badge'))
        .forEach(child => child.remove());
    }

    if (favoriteCard.classList.contains('goal-progress-card')) {
      favoriteCard.classList.add('desktop-favorite-goal');
    }
    favoriteCard.querySelector('.goal-progress-label')?.setAttribute('aria-hidden', 'true');
    favoriteCard.prepend(create('div', {
      className: 'desktop-favorite-replica-heading',
      textContent: `Favorito · ${this.favorite.label || 'Analítica'}`
    }));
    this.desktopStatsRow.appendChild(favoriteCard);

    if (source) {
      const sourceCanvases = source.querySelectorAll('canvas');
      const replicaCanvases = favoriteCard.querySelectorAll('canvas');
      sourceCanvases.forEach((canvas, index) => Charts.copyCanvas(canvas, replicaCanvases[index]));
      if (sourceCanvases.length && Array.from(sourceCanvases).some(canvas => !canvas.__chartRender)) {
        requestAnimationFrame(() => {
          if (this.favorite?.type === source.dataset.favoriteType && this.favorite?.key === source.dataset.favoriteKey) {
            this.renderFavoriteSlot();
          }
        });
      }
    } else {
      favoriteCard.appendChild(create('p', { className: 'desktop-favorite-unavailable', textContent: 'Este análisis no tiene datos en el período actual.' }));
    }
  },

  renderMobileTransactions(container, transactions, catMap) {
    const filtered = this.applyFilters(transactions);

    if (filtered.length === 0) {
      container.appendChild(create('div', {
        className: 'empty-state',
        innerHTML: '<p class="empty-state-text">No hay transacciones con estos filtros</p>'
      }));
    } else {
      const grouped = groupTransactionsByDate(filtered);
      grouped.forEach(group => {
        const dayHeader = create('div', { className: 'day-header', textContent: formatFechaLarga(group.fecha) });
        container.appendChild(dayHeader);

        group.items.forEach(tx => {
          const cat = catMap[tx.categoryId];
          const publicLabel = `${tx.titulo}, ${tx.isTransfer ? `${formatearMoneda(tx.monto, tx.fromCurrency)} a ${formatearMoneda(tx.receivedAmount, tx.toCurrency)}` : formatearMoneda(tx.monto, tx.currencyCode || 'EUR')}`;
          const privateLabel = `${tx.titulo}, importe oculto`;
          const item = create('div', {
            className: 'transaction-item', role: 'button', tabindex: '0',
            'aria-label': this.isHidden('home') ? privateLabel : publicLabel
          });
          item.dataset.publicAriaLabel = publicLabel;
          item.dataset.privateAriaLabel = privateLabel;

          const colors = { expense: 'var(--expense-color)', income: 'var(--income-color)', refund: 'var(--refund-color)', transfer: 'var(--accent)' };
          const icons = {
            expense: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
            income: '<path d="M12 19V5M5 12l7-7 7 7"/>',
            refund: '<path d="M9 14l-4-4 4-4M5 10h9a5 5 0 010 10h-2"/>',
            transfer: '<path d="M4 7h15m0 0-4-4m4 4-4 4M20 17H5m0 0 4-4m-4 4 4 4"/>'
          };

          const iconBg = colors[tx.tipo] || 'var(--text-muted)';
          const icon = create('div', {
            className: 'transaction-icon',
            style: { background: `color-mix(in srgb, ${iconBg} 14%, transparent)`, color: iconBg },
            innerHTML: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[tx.tipo] || icons.transfer}</svg>`
          });

          const info = create('div', { className: 'transaction-info' });
          info.appendChild(create('div', { className: 'transaction-title', textContent: tx.titulo }));

          const catName = tx.isTransfer ? `${tx.status === 'posted' ? 'Contabilizada' : 'Programada'} · ${tx.accountName}` : tx.tipo === 'income' ? `Ingreso${tx.clasificacion ? ` (${tx.clasificacion})` : ''}` : (tx.tipo === 'refund' ? 'Reembolso' : (cat ? cat.nombre : 'Sin categoría'));
          info.appendChild(create('div', { className: 'transaction-category', textContent: `${catName}${this.chequeLabel(tx) ? ` · ${this.chequeLabel(tx)}` : ''}` }));
          const pendingBadge = this.pendingBadge(tx);
          if (pendingBadge) info.appendChild(pendingBadge);

          const sign = tx.tipo === 'expense' ? '-' : '+';
          const amountClass = tx.tipo;
          const displayedAmount = tx.isTransfer
            ? `${formatearMoneda(tx.monto, tx.fromCurrency)} → ${formatearMoneda(tx.receivedAmount, tx.toCurrency)}`
            : `${sign}${formatearMoneda(tx.monto, tx.currencyCode || 'EUR')}`;
          const amount = create('div', {
            className: `transaction-amount ${amountClass}`,
            textContent: displayedAmount
          });
          this.markSensitive(amount);

          item.appendChild(icon);
          item.appendChild(info);
          item.appendChild(amount);

          item.style.cursor = 'pointer';
          on(item, 'click', () => this.showTransactionOptions(tx, catMap));
          on(item, 'keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              this.showTransactionOptions(tx, catMap);
            }
          });

          container.appendChild(item);
        });
      });
    }
  },

  renderDesktopTransactions(container, transactions, categories) {
    const catMap = Object.fromEntries(categories.map(category => [category.id, category]));
    const filtered = this.applyFilters(transactions);
    if (!filtered.length) {
      container.appendChild(create('div', {
        className: 'empty-state desktop-transactions-empty',
        textContent: this.hasActiveFilters() ? 'No hay transacciones con estos filtros.' : 'No hay transacciones este mes.'
      }));
      return;
    }

    groupTransactionsByDate(filtered).forEach(group => {
      container.appendChild(create('div', { className: 'day-header', textContent: formatFechaLarga(group.fecha) }));
      group.items.forEach(tx => {
        const category = catMap[tx.categoryId];
        const colors = { expense: 'var(--expense-color)', income: 'var(--income-color)', refund: 'var(--refund-color)', transfer: 'var(--accent)' };
        const labels = { expense: 'Gasto', income: 'Ingreso', refund: 'Reembolso', transfer: 'Transferencia' };
        const iconMarkup = tx.tipo === 'expense'
          ? '<path d="M12 5v14M19 12l-7 7-7-7"/>'
          : tx.tipo === 'income'
            ? '<path d="M12 19V5M5 12l7-7 7 7"/>'
          : tx.tipo === 'refund'
            ? '<path d="M9 14l-4-4 4-4M5 10h9a5 5 0 010 10h-2"/>'
            : '<path d="M4 7h15m0 0-4-4m4 4-4 4M20 17H5m0 0 4-4m-4 4 4 4"/>';
        const publicLabel = `${labels[tx.tipo]}: ${tx.titulo}, ${tx.isTransfer ? `${formatearMoneda(tx.monto, tx.fromCurrency)} a ${formatearMoneda(tx.receivedAmount, tx.toCurrency)}` : formatearMoneda(tx.monto, tx.currencyCode || 'EUR')}. Abrir acciones`;
        const privateLabel = `${labels[tx.tipo]}: ${tx.titulo}, importe oculto. Abrir acciones`;
        const item = create('div', {
          className: 'transaction-item desktop-transaction-item',
          role: 'button',
          tabindex: '0',
          'aria-label': this.isHidden('home') ? privateLabel : publicLabel
        });
        item.dataset.publicAriaLabel = publicLabel;
        item.dataset.privateAriaLabel = privateLabel;
        if (typeof tx.comments === 'string' && tx.comments.length > 0) {
          item.title = `Comentarios: ${tx.comments}`;
        }
        const icon = create('span', {
          className: 'transaction-icon desktop-transaction-icon',
          style: { background: `color-mix(in srgb, ${colors[tx.tipo]} 14%, transparent)`, color: colors[tx.tipo] },
          innerHTML: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${iconMarkup}</svg>`
        });
        const info = create('span', { className: 'transaction-info' });
        info.appendChild(create('span', { className: 'transaction-title', textContent: tx.titulo }));
        const categoryName = tx.isTransfer ? `${tx.status === 'posted' ? 'Contabilizada' : 'Programada'} · ${tx.accountName}` : tx.tipo === 'income'
          ? `Ingreso${tx.clasificacion ? ` (${tx.clasificacion})` : ''}`
          : tx.tipo === 'refund' ? 'Reembolso' : (category ? category.nombre : 'Sin categoría');
        info.appendChild(create('span', { className: 'transaction-category', textContent: `${categoryName}${tx.isRecurringInstance ? (tx.occurrenceStatus === 'posted' ? ' · Contabilizada' : tx.occurrenceStatus === 'skipped' ? ' · Omitida' : ' · Programada') : ''}${this.chequeLabel(tx) ? ` · ${this.chequeLabel(tx)}` : ''}` }));
        const pendingBadge = this.pendingBadge(tx);
        if (pendingBadge) info.appendChild(pendingBadge);
        const amount = create('span', {
          className: `transaction-amount ${tx.tipo}`,
          textContent: tx.isTransfer
            ? `${formatearMoneda(tx.monto, tx.fromCurrency)} → ${formatearMoneda(tx.receivedAmount, tx.toCurrency)}`
            : `${tx.tipo === 'expense' ? '−' : '+'}${formatearMoneda(tx.monto, tx.currencyCode || 'EUR')}`
        });
        this.markSensitive(amount);
        item.appendChild(icon);
        item.appendChild(info);
        item.appendChild(amount);
        const openOptions = () => this.showTransactionOptions(tx, catMap);
        on(item, 'click', openOptions);
        on(item, 'keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openOptions();
          }
        });
        container.appendChild(item);
      });
    });
  },

  // Scheduled card installments for the month. Informational only: never part of the month totals until posted.
  renderInstallmentSection(installments, categories) {
    if (!installments?.length) return null;
    const section = create('section', { className: 'installment-section', 'aria-label': 'Cuotas programadas' });
    section.appendChild(create('h3', { className: 'installment-heading', textContent: 'Cuotas programadas (no incluidas en los totales)' }));
    installments.forEach(item => {
      const row = create('div', {
        className: 'transaction-item installment-item', role: 'button', tabindex: '0',
        'aria-label': `${item.label}, vence el ${formatDate(item.dueDate)}, programada`
      });
      const info = create('div', { className: 'transaction-info' });
      info.appendChild(create('div', { className: 'transaction-title', textContent: item.label }));
      info.appendChild(create('div', { className: 'transaction-category', textContent: `Programada · vence ${formatDate(item.dueDate)}` }));
      const amount = create('div', { className: 'transaction-amount installment-amount', textContent: formatearMoneda(item.amount, item.currencyCode) });
      this.markSensitive(amount);
      row.append(create('div', { className: 'transaction-icon', textContent: '🗓️' }), info, amount);
      const open = () => this.showInstallmentOptions(item, categories);
      on(row, 'click', open);
      on(row, 'keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
      });
      section.appendChild(row);
    });
    return section;
  },

  showInstallmentOptions(item, categories) {
    const body = create('div');
    body.appendChild(create('p', {}, [create('strong', { textContent: item.label })]));
    body.appendChild(create('p', { style: { color: 'var(--text-secondary)', margin: '8px 0' }, textContent: `Vence el ${formatDate(item.dueDate)} · ${formatearMoneda(item.amount, item.currencyCode)}. Esta cuota está programada y no suma a los gastos hasta que la contabilices.` }));
    let categorySelect = null;
    if (!item.categoryId) {
      body.appendChild(create('label', { textContent: 'Categoría', for: 'installment-post-category' }));
      categorySelect = create('select', { className: 'form-control', id: 'installment-post-category' });
      categories.forEach(category => categorySelect.appendChild(create('option', { value: category.id, textContent: category.nombre })));
      body.appendChild(categorySelect);
    }
    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', { className: 'btn btn-ghost', type: 'button', textContent: 'Cerrar', onClick: () => Modal.hide() }));
    footer.appendChild(create('button', {
      className: 'btn btn-danger', type: 'button', textContent: 'Cancelar cuota',
      onClick: async () => {
        try {
          await API.installments.cancelOccurrence(item.planId, item.id);
          Modal.hide();
          showToast('Cuota cancelada');
          this.render({ month: this.currentMonth });
        } catch (error) { showToast(error.message, 'error'); }
      }
    }));
    footer.appendChild(create('button', {
      className: 'btn btn-primary', type: 'button', textContent: 'Contabilizar cuota',
      onClick: async () => {
        try {
          await API.installments.postOccurrence(item.planId, item.id, categorySelect ? { categoryId: categorySelect.value } : {});
          Modal.hide();
          showToast('Cuota contabilizada');
          this.render({ month: this.currentMonth });
        } catch (error) { showToast(error.message, 'error'); }
      }
    }));
    Modal.show('Cuota programada', body, { footer });
  },

  createStat(label, rows, color) {
    const card = create('div', { className: 'stat-card' });
    card.appendChild(create('div', { className: 'stat-label', textContent: label }));
    const val = create('div', { className: 'stat-value' });
    val.style.color = color;
    this.fillStatValue(val, rows);
    card.appendChild(val);
    return card;
  },

  overviewMetricCurrencyRows(overview, metric) {
    const active = overview?.activeCurrency || 'ARS';
    const values = { income: 'income', expenses: 'expenses', refunds: 'refunds', netExpenses: 'netExpenses', savings: 'savings' };
    let rows = (overview?.currencies || []).map(total => ({ currency: total.currency, amount: total[values[metric]] || 0 }))
      .filter(row => row.currency && Number.isFinite(row.amount));
    if (!rows.length) rows = [{ currency: active, amount: 0 }];
    return rows.sort((a, b) => a.currency === active ? -1 : b.currency === active ? 1 : a.currency.localeCompare(b.currency))
      .map(row => ({ ...row, positivePrefix: metric === 'savings' && rows.length === 1 && row.amount > 0 }));
  },

  attachEconomicDrilldown(card, overview, type) {
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', `Ver movimientos: ${card.querySelector('.stat-label')?.textContent || 'Resumen'}`);
    card.style.cursor = 'pointer';
    on(card, 'click', () => this.showEconomicMovements(overview, type));
    on(card, 'keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.showEconomicMovements(overview, type);
      }
    });
  },

  showEconomicMovements(overview, type = null) {
    const rows = type === 'transfer'
      ? (overview?.transfers || [])
      : (overview?.movements || []).filter(item => type === 'savings' || !type || item.type === type || type === 'net-expense' && ['expense', 'refund'].includes(item.type));
    const body = create('div', { style: { maxHeight: '60vh', overflowY: 'auto', display: 'grid', gap: '8px' } });
    body.appendChild(create('p', { className: 'text-muted', textContent: `Movimientos reales de ${overview?.month || ''}. Las monedas se muestran por separado, sin conversión.` }));
    if (!rows.length) body.appendChild(create('div', { className: 'empty-state', textContent: 'No hay movimientos para este detalle.' }));
    rows.forEach(item => {
      const line = create('article', { className: 'card', style: { padding: '10px' } });
      if (item.type === 'transfer') {
        line.appendChild(create('strong', { textContent: `${formatDate(item.date)} · ${item.concept}` }));
        line.appendChild(create('p', { textContent: `${item.fromAccount}: ${formatearMonedaConCodigo(item.sentAmount, item.fromCurrency)} → ${item.toAccount}: ${formatearMonedaConCodigo(item.receivedAmount, item.toCurrency)}` }));
        if (item.feeAmount) line.appendChild(create('small', { textContent: `Comisión contabilizada como gasto: ${formatearMonedaConCodigo(item.feeAmount, item.fromCurrency)}` }));
      } else {
        const sign = item.type === 'expense' ? '−' : '+';
        line.appendChild(create('strong', { textContent: `${formatDate(item.date)} · ${item.concept}` }));
        line.appendChild(create('p', { textContent: `${item.type === 'income' ? 'Ingreso' : item.type === 'expense' ? 'Gasto' : 'Reembolso'} · ${sign}${formatearMonedaConCodigo(item.amount, item.currency)} · ${item.accountName}` }));
        if (item.refundSourceId) line.appendChild(create('small', { textContent: `Reembolso de: ${item.refundSourceConcept || 'gasto de origen'}` }));
      }
      body.appendChild(line);
    });
    Modal.show('Detalle del resumen económico', body, { footer: create('div', {}, [create('button', { className: 'btn btn-primary', type: 'button', textContent: 'Cerrar', onClick: () => Modal.hide() })]) });
  },

  // Builds the per-currency rows shown inside a metric card. Currencies with a
  // zero value are omitted, so a card only lists the currencies that actually
  // contribute to that metric. The active currency always comes first.
  metricCurrencyRows(summary, metric, fallback = 0) {
    const active = summary?.activeCurrency || localStorage.getItem('pate_app_currency') || 'ARS';
    const totals = Array.isArray(summary?.currencyTotals) ? summary.currencyTotals : [];
    const amountFor = total => {
      if (metric === 'expenses') return (total.expenses || 0) - (total.refunds || 0);
      if (metric === 'savings') {
        return Number.isFinite(total.savings)
          ? total.savings
          : (total.income || 0) - ((total.expenses || 0) - (total.refunds || 0));
      }
      return total.income || 0;
    };
    let rows = totals
      .filter(total => total && total.currency)
      .map(total => ({ currency: total.currency, amount: amountFor(total) }))
      .filter(row => Number.isFinite(row.amount));
    const nonZero = rows.filter(row => Math.abs(row.amount) >= 0.005);
    if (nonZero.length) {
      rows = nonZero;
    } else {
      const activeRow = rows.find(row => row.currency === active);
      rows = activeRow ? [activeRow] : rows;
    }
    if (!rows.length) rows = [{ currency: active, amount: Number(fallback) || 0 }];
    return rows.sort((a, b) => {
      if (a.currency === active) return -1;
      if (b.currency === active) return 1;
      return a.currency.localeCompare(b.currency);
    }).map(row => ({
      ...row,
      positivePrefix: metric === 'savings' && rows.length === 1 && row.amount > 0
    }));
  },

  fillStatValue(element, rows) {
    const list = Array.isArray(rows) && rows.length ? rows : [];
    element.replaceChildren();
    element.classList.toggle('stat-value-multi', list.length > 1);
    list.forEach((row, index) => {
      if (index > 0) element.appendChild(create('span', { className: 'stat-currency-sep', 'aria-hidden': 'true', textContent: '/' }));
      element.appendChild(create('span', {
        className: 'stat-currency-amount',
        textContent: `${row.positivePrefix ? '+' : ''}${formatearMonedaConCodigo(row.amount, row.currency)}`
      }));
    });
  },

  // Shrinks the metric value until it fits the card width. The base size is
  // read from CSS every time so viewport or layout changes can restore it.
  fitStatValues(row) {
    if (!row) return;
    $$('.stat-value', row).forEach(value => {
      value.classList.remove('stat-value-wrapped');
      value.style.fontSize = '';
      const base = parseFloat(getComputedStyle(value).fontSize);
      if (!Number.isFinite(base) || base <= 0) return;
      const available = value.clientWidth;
      if (!available) return;
      let size = base;
      value.style.fontSize = `${size}px`;
      let guard = 0;
      while (size > 9 && value.scrollWidth > available + 1 && guard < 120) {
        size = Math.max(9, size - 0.5);
        value.style.fontSize = `${size}px`;
        guard += 1;
      }
      if (value.scrollWidth > available + 1) value.classList.add('stat-value-wrapped');
    });
  },

  observeStatRow(row) {
    if (row && !row.__countRefit) {
      // Values count up on entry: fit them again once the final text is in place.
      row.__countRefit = true;
      row.addEventListener('countend', () => {
        cancelAnimationFrame(row.__refitFrame);
        row.__refitFrame = requestAnimationFrame(() => this.fitStatValues(row));
      });
    }
    if (!row || typeof ResizeObserver === 'undefined') return;
    if (!this.statFitObserver) {
      this.statFitObserver = new ResizeObserver(entries => {
        entries.forEach(entry => this.fitStatValues(entry.target));
      });
    }
    this.statFitObserver.observe(row);
  },

  renderAccountCards(accounts) {
    const section = create('section', { className: 'home-accounts', 'aria-label': 'Cuentas y saldos' });
    const heading = create('div', { className: 'account-card-heading' });
    heading.appendChild(create('h2', { textContent: 'Cuentas', style: { fontSize: 'var(--font-md)', margin: 0 } }));
    const privacyButton = create('button', {
      className: 'btn btn-sm btn-ghost account-privacy-toggle', type: 'button',
      textContent: this.isHidden('accounts') ? 'Mostrar importes' : 'Ocultar importes',
      'aria-pressed': String(this.isHidden('accounts')),
      'aria-label': this.isHidden('accounts') ? 'Importes ocultos' : 'Importes visibles'
    });
    on(privacyButton, 'click', () => {
      const hidden = !this.isHidden('accounts');
      this.applyPrivacy(hidden);
      privacyButton.textContent = hidden ? 'Mostrar importes' : 'Ocultar importes';
      privacyButton.setAttribute('aria-pressed', String(hidden));
      privacyButton.setAttribute('aria-label', hidden ? 'Importes ocultos' : 'Importes visibles');
    });
    heading.appendChild(privacyButton);
    section.appendChild(heading);
    const groups = this.groupAccounts(accounts);
    const grid = create('div', {
      className: `account-card-grid${groups.length === 1 ? ' is-single' : groups.length === 2 ? ' is-duo' : ''}`
    });
    groups.forEach(({ account, children }) => {
      const group = create('div', { className: 'account-group' });
      group.appendChild(this.renderAccountCard(account, false));
      if (children.length) {
        const subList = create('div', { className: 'account-subcards', role: 'list', 'aria-label': `Sub-cuentas de ${account.nombre}` });
        children.forEach(child => {
          const card = this.renderAccountCard(child, true);
          card.setAttribute('role', 'listitem');
          subList.appendChild(card);
        });
        group.appendChild(subList);
      }
      grid.appendChild(group);
    });
    section.appendChild(grid);
    return section;
  },

  // Top-level accounts in their order, each followed by its sub-accounts; a sub-account whose
  // parent is not in the list is shown as its own group.
  groupAccounts(accounts) {
    const ids = new Set(accounts.map(account => account.id));
    return accounts
      .filter(account => !account.parentId || !ids.has(account.parentId))
      .map(account => ({ account, children: accounts.filter(child => child.parentId === account.id) }));
  },

  renderAccountCard(account, isSub) {
    const card = create('article', { className: `account-card account-card-${account.presentation || 'default'}${isSub ? ' account-card-sub' : ''}` });
    const cardHeader = create('div', { className: 'account-card-heading' });
    cardHeader.appendChild(create('span', { className: 'account-card-name', textContent: `${isSub ? '↳ ' : ''}${account.nombre}${account.primary ? ' · Principal' : ''}` }));
    cardHeader.appendChild(create('span', { className: 'account-card-currency', textContent: account.currency }));
    card.appendChild(cardHeader);
    const balance = create('p', { className: 'account-card-balance sensitive-value', dataset: { liveKey: `account:${account.id}` } });
    if (account.balanceStatus === 'verified') {
      this.markSensitive(balance, formatearMoneda(account.balance, account.currency), 'accounts');
    } else {
      this.markSensitive(balance, '—', 'accounts');
      balance.title = 'Saldo sin conciliar';
    }
    card.appendChild(balance);
    const open = create('button', { className: 'btn btn-sm btn-ghost', type: 'button', textContent: 'Ver cuenta' });
    on(open, 'click', () => Router.navigate('/settings?section=accounts'));
    card.appendChild(open);
    return card;
  },

  // Two independent privacy scopes: 'accounts' (account balances, shared with Configuración > "Ocultar importes")
  // and 'home' (the Ingresos/Gastos/Ahorro cards and the movement amounts, toggled only from Inicio).
  PRIVACY_KEYS: { accounts: 'pate_hide_income', home: 'pate_hide_home_stats' },

  isHidden(scope) {
    try { return localStorage.getItem(this.PRIVACY_KEYS[scope]) === 'true'; } catch { return false; }
  },

  storePrivacy(scope, hidden) {
    try { localStorage.setItem(this.PRIVACY_KEYS[scope], String(hidden)); } catch { /* private mode: the toggle still applies on screen */ }
  },

  markSensitive(element, value = element.textContent, scope = 'home') {
    element.classList.add('sensitive-value');
    element.dataset.publicValue = value;
    element.dataset.privacyScope = scope;
    element.textContent = this.isHidden(scope) ? '••••••' : value;
  },

  maskScope(scope, hidden) {
    $$(`[data-privacy-scope="${scope}"]`).forEach(element => {
      element.textContent = hidden ? '••••••' : element.dataset.publicValue;
    });
  },

  // Account balances only (the "Ocultar importes" of the Cuentas block and of Configuración).
  applyPrivacy(hidden) {
    this.storePrivacy('accounts', hidden);
    this.maskScope('accounts', hidden);
  },

  // Home summary cards and movement amounts only (the eye toggle of Inicio).
  applyStatsPrivacy(hidden) {
    this.storePrivacy('home', hidden);
    this.maskScope('home', hidden);
    if (this.liveFlow()) MoneyFlow.setHidden(this.liveFlow(), hidden);
    $$('[data-private-aria-label]').forEach(element => {
      element.setAttribute('aria-label', hidden ? element.dataset.privateAriaLabel : element.dataset.publicAriaLabel);
    });
    $$('.stat-value').forEach(value => value.classList.toggle('income-blurred', hidden));
  },

  // "Cheque Nº 123 · cuota 2/3" for a cheque installment, "Cuota 2/3" for a credit installment, '' otherwise.
  chequeLabel(tx) {
    if (tx.chequeInstallment) {
      const { number, total, chequeNumber } = tx.chequeInstallment;
      return `${chequeNumber ? `Cheque Nº ${chequeNumber}` : 'Cheque'} · cuota ${number}/${total}`;
    }
    if (tx.creditInstallment) return `Crédito · cuota ${tx.creditInstallment.number}/${tx.creditInstallment.total}`;
    return '';
  },

  // Badge of a movement that does not count in the totals until it is confirmed.
  pendingBadge(tx) {
    if (tx.status !== 'pending') return null;
    return create('span', { className: 'badge badge-warning pending-confirmation-badge', dataset: { pendingConfirmation: tx.id }, textContent: 'Pendiente de confirmación' });
  },

  // Confirms a pending cheque installment: from now on it counts in the totals of its month.
  async confirmTransaction(tx, onDone) {
    const { confirmed } = await ConfirmDialog.open({
      title: 'Confirmar imputación', confirmLabel: 'Confirmar imputación',
      message: 'El movimiento pasa a contar en los totales del mes de su fecha.',
      details: [['Movimiento', tx.titulo], ['Fecha', formatDate(tx.fecha)], ['Importe', formatearMoneda(tx.monto, tx.currencyCode || 'ARS')], ...(tx.chequeInstallment?.chequeNumber ? [['Nº cheque', tx.chequeInstallment.chequeNumber]] : [])]
    });
    if (!confirmed) return false;
    await API.transactions.confirm(tx.id);
    showToast('Imputación confirmada');
    if (onDone) await onDone();
    return true;
  },

  // Question shown before "Eliminar" / "Omitir ocurrencia" / "Deshacer cobro" of a movement: names it and says what happens.
  deleteConfirmation(tx) {
    const name = `«${tx.titulo || 'Sin título'}» del ${formatDate(tx.fecha)} por ${formatearMoneda(tx.monto, tx.currencyCode || 'ARS')}`;
    if (tx.isRecurringInstance) {
      return { title: 'Omitir ocurrencia', confirmLabel: 'Sí, omitir', message: `Vas a omitir la repetición ${name}. Las demás repeticiones siguen igual.` };
    }
    if (tx.rentCollectionId) {
      return { title: 'Deshacer cobro', confirmLabel: 'Sí, deshacer el cobro', message: `Vas a deshacer el cobro de alquiler ${name}.\nEl período vuelve a quedar pendiente de cobro. Esta acción no se puede deshacer.` };
    }
    return { title: 'Eliminar movimiento', message: `Vas a eliminar el movimiento ${name}. Esta acción no se puede deshacer.` };
  },

  showTransactionOptions(tx, catMap) {
    if (tx.isTransfer) return this.showTransferDetails(tx);
    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', {
      className: 'btn btn-ghost',
      textContent: 'Cancelar',
      onClick: () => Modal.hide()
    }));
    // "Ver": read-only detail of the whole rent collection (every modality), stacked on top of this dialog.
    // A mirror expense (rent paid by a titular tenant) is read-only: it shows its rent collection and follows its undo.
    const mirrorOf = tx.mirrorRentCollectionId || null;
    if (tx.rentCollectionId) {
      footer.appendChild(create('button', {
        className: 'btn btn-secondary', type: 'button', textContent: 'Ver', dataset: { viewRentCollection: tx.rentCollectionId },
        onClick: () => AssetsPage.showCollectionView(tx.rentCollectionId, { stacked: true })
      }));
    } else if (mirrorOf) {
      footer.appendChild(create('button', {
        className: 'btn btn-secondary', type: 'button', textContent: 'Ver', dataset: { viewRentCollection: mirrorOf },
        onClick: () => AssetsPage.showCollectionView(mirrorOf, { stacked: true })
      }));
    }
    if (tx.isRecurringInstance && tx.occurrenceStatus !== 'posted' && tx.occurrenceStatus !== 'skipped' && tx.fecha <= getToday()) {
      footer.appendChild(create('button', {
        className: 'btn btn-primary', type: 'button', textContent: 'Contabilizar ocurrencia',
        onClick: async () => {
          try {
            await API.transactions.postOccurrence(tx.originalId, tx.fecha);
            Modal.hide();
            await this.render({ month: this.currentMonth });
          } catch (error) { showToast(error.message, 'error'); }
        }
      }));
    }
    if (tx.status === 'pending') {
      footer.appendChild(create('button', {
        className: 'btn btn-primary', type: 'button', textContent: 'Confirmar imputación', dataset: { confirmTransaction: tx.id },
        onClick: async () => {
          try { await this.confirmTransaction(tx, async () => { Modal.hide(); await this.render({ month: this.currentMonth }); }); }
          catch (error) { showToast(error.message, 'error'); }
        }
      }));
    } else if (tx.chequeInstallment && tx.confirmedAt) {
      footer.appendChild(create('button', {
        className: 'btn btn-secondary', type: 'button', textContent: 'Deshacer confirmación', dataset: { unconfirmTransaction: tx.id },
        onClick: () => UndoDialog.open({ type: 'transaction.confirmation', transactionId: tx.id }, { onDone: async () => { Modal.hide(); await this.render({ month: this.currentMonth }); } })
      }));
    }
    if (!mirrorOf) {
      footer.appendChild(create('button', {
        className: 'btn btn-primary',
        textContent: 'Editar',
        onClick: () => {
          Modal.hide();
          TransactionForm.show(() => this.render({ month: this.currentMonth }), tx);
        }
      }));
    }
    if (tx.obligationOccurrenceId && tx.obligationId) {
      footer.appendChild(create('button', {
        className: 'btn btn-secondary', type: 'button', textContent: 'Revertir pago', dataset: { revertPayment: tx.id },
        onClick: () => ObligationsPage.revertPayment({ obligationId: tx.obligationId, occurrenceId: tx.obligationOccurrenceId, transactionId: tx.id }, async () => { Modal.hide(); await this.render({ month: this.currentMonth }); })
      }));
    }
    const deleteButton = create('button', {
      className: 'btn btn-danger',
      textContent: tx.isRecurringInstance ? 'Omitir ocurrencia' : tx.rentCollectionId ? 'Deshacer cobro' : 'Eliminar',
      disabled: tx.isRecurringInstance && tx.occurrenceStatus === 'posted'
    });
    if (!mirrorOf) footer.appendChild(deleteButton);
    deleteButton.dataset.transactionDelete = tx.id;
    on(deleteButton, 'click', async () => {
      // Always ask first (cancelling keeps this window open and sends nothing).
      if (!(await ConfirmDialog.confirmDelete(this.deleteConfirmation(tx)))) return;
      try {
        if (tx.isRecurringInstance) await API.transactions.skipOccurrence(tx.originalId, tx.fecha);
        const result = tx.isRecurringInstance ? null : await API.transactions.delete(tx.id);
        Modal.hide();
        showToast(result?.reconciliationReset ? 'Cobro deshecho. La conciliación de la cuenta quedó pendiente de revisar' : tx.rentCollectionId ? 'Cobro deshecho' : 'Transacción eliminada');
        this.render({ month: this.currentMonth });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const catName = tx.tipo === 'income' ? 'Ingreso' : (tx.tipo === 'refund' ? 'Reembolso' : (catMap[tx.categoryId]?.nombre || ''));
    const details = create('div');
    details.appendChild(create('p', {}, [create('strong', { textContent: tx.titulo })]));
    const categoryDetails = create('p', {
      style: { color: 'var(--text-secondary)', margin: '8px 0' }
    });
    categoryDetails.appendChild(document.createTextNode(catName));
    if (tx.tipo === 'expense') {
      categoryDetails.appendChild(document.createTextNode(' '));
      categoryDetails.appendChild(create('span', {
        textContent: tx.clasificacion === 'fijo' ? 'Fijo' : 'Variable',
        style: { fontSize: 'var(--font-xs)', padding: '2px 6px', borderRadius: '10px', background: 'var(--bg-hover)', color: 'var(--text-muted)' }
      }));
    }
    categoryDetails.appendChild(document.createTextNode(` - ${formatDate(tx.fecha)}`));
    if (tx.accountName) categoryDetails.appendChild(document.createTextNode(` · ${tx.accountName} (${tx.currencyCode || 'EUR'})`));
    details.appendChild(categoryDetails);
    if (this.chequeLabel(tx)) details.appendChild(create('p', { className: 'transaction-installment-info', textContent: this.chequeLabel(tx) }));
    if (tx.status === 'pending') details.appendChild(create('p', { className: 'account-status-note', textContent: 'Pendiente de confirmación: no cuenta en los totales hasta confirmar la imputación.' }));
    if (tx.rentCollectionId) details.appendChild(create('p', { textContent: 'Cobro de alquiler: si lo deshacés, el período vuelve a quedar pendiente de cobro.', style: { color: 'var(--text-secondary)', fontSize: 'var(--font-xs)' } }));
    if (mirrorOf) {
      details.appendChild(create('p', { dataset: { mirrorExpense: 'true' } }, [create('strong', { textContent: 'Gasto espejo del cobro de alquiler' })]));
      details.appendChild(create('p', { textContent: 'Se registró con el cobro del alquiler y no se edita acá: si deshacés el cobro, este gasto también se elimina.', style: { color: 'var(--text-secondary)', fontSize: 'var(--font-xs)' } }));
    }
    const amountDetail = create('p', {
      textContent: `${tx.tipo === 'expense' ? '-' : '+'}${formatearMoneda(tx.monto, tx.currencyCode || 'EUR')}`,
      style: { fontSize: 'var(--font-xl)', fontWeight: '700', color: `var(--${tx.tipo === 'expense' ? 'expense' : tx.tipo === 'income' ? 'income' : 'refund'}-color)` }
    });
    this.markSensitive(amountDetail);
    details.appendChild(amountDetail);
    if (typeof tx.comments === 'string' && tx.comments.length > 0) {
      const comments = create('p', {
        className: 'transaction-comments',
        style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
      });
      comments.appendChild(create('strong', { textContent: 'Comentarios: ' }));
      comments.appendChild(document.createTextNode(tx.comments));
      details.appendChild(comments);
    }
    // Attached receipts: "Ver documento" (zoomable viewer) and "Descargar", plus a quick "Adjuntar comprobante".
    const transactionId = tx.originalId || tx.id;
    const documentsSlot = create('div', { className: 'transaction-documents', dataset: { transactionDocuments: transactionId } });
    details.appendChild(documentsSlot);
    if (transactionId) {
      DocumentViewer.listInto(documentsSlot, { transactionId });
      details.appendChild(this.attachButton(transactionId, documentsSlot));
    }
    Modal.show('Transacción', details, { footer });
  },

  // "Adjuntar comprobante" for an existing movement: uploads the chosen file and refreshes its documents.
  attachButton(transactionId, slot) {
    const input = create('input', { type: 'file', accept: DocumentViewer.ACCEPT, hidden: true, 'aria-label': 'Archivo del comprobante' });
    const button = create('button', { className: 'btn btn-ghost btn-sm', type: 'button', textContent: 'Adjuntar comprobante', dataset: { attachReceipt: transactionId }, onClick: () => input.click() });
    on(input, 'change', async () => {
      const files = [...(input.files || [])];
      const invalid = files.map(file => DocumentViewer.fileError(file)).find(Boolean);
      if (invalid) { showToast(invalid, 'error'); return; }
      const { uploaded, failed } = await DocumentViewer.uploadAll(files, { transactionId });
      if (failed.length) showToast(failed[0].message, 'error');
      if (uploaded.length) { showToast('Comprobante adjuntado'); await DocumentViewer.listInto(slot, { transactionId }); }
    });
    return create('div', { style: { marginTop: '8px' } }, [button, input]);
  },

  async showTransferDetails(tx) {
    const details = create('div');
    details.appendChild(create('strong', { textContent: tx.titulo }));
    details.appendChild(create('p', { textContent: tx.accountName }));
    details.appendChild(create('p', { textContent: `${formatDate(tx.fecha)} · ${tx.status === 'posted' ? 'Contabilizada' : 'Programada'}` }));
    const value = create('p', { className: 'sensitive-value' });
    this.markSensitive(value, `${formatearMoneda(tx.monto, tx.fromCurrency)} → ${formatearMoneda(tx.receivedAmount, tx.toCurrency)}`);
    details.appendChild(value);
    const totalDebit = create('p', { className: 'sensitive-value' });
    this.markSensitive(totalDebit, `Débito total: ${formatearMoneda(tx.totalDebit, tx.fromCurrency)} · Tasa efectiva: ${formatearMoneda(tx.receivedAmount, tx.toCurrency)} por ${formatearMoneda(tx.monto, tx.fromCurrency)}`);
    details.appendChild(totalDebit);
    if (tx.feeAmount) {
      const fee = create('p', { className: 'sensitive-value' });
      this.markSensitive(fee, `Comisión: ${formatearMoneda(tx.feeAmount, tx.fromCurrency)}`);
      details.appendChild(fee);
    }
    if (tx.notes) details.appendChild(create('p', { className: 'text-muted', textContent: `Nota: ${tx.notes}` }));
    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', { className: 'btn btn-ghost', type: 'button', textContent: 'Cerrar', onClick: () => Modal.hide() }));
    const settingsButton = create('button', { className: 'btn btn-primary', type: 'button', textContent: 'Administrar transferencias' });
    on(settingsButton, 'click', () => {
      Modal.hide();
      Router.navigate('/settings?section=accounts');
    });
    footer.appendChild(settingsButton);
    Modal.show('Transferencia o conversión', details, { footer });
  },

  filters: {
    tipo: '',
    accountId: '',
    categoryId: '',
    clasificacion: '',
    texto: '',
    montoMin: '',
    montoMax: '',
    fechaDesde: '',
    fechaHasta: ''
  },

  hasActiveFilters() {
    return Object.values(this.filters).some(v => v !== '');
  },

  applyFilters(transactions) {
    return transactions.filter(tx => {
      if (this.filters.tipo && tx.tipo !== this.filters.tipo) return false;
      if (this.filters.accountId && tx.accountId !== this.filters.accountId && !tx.accountIds?.includes(this.filters.accountId)) return false;
      if (this.filters.categoryId && tx.categoryId !== this.filters.categoryId) return false;
      if (this.filters.clasificacion && tx.clasificacion !== this.filters.clasificacion) return false;
      const filteredAmount = tx.isTransfer && this.filters.accountId === tx.toAccountId ? tx.receivedAmount : tx.monto;
      if (this.filters.texto) {
        const q = this.filters.texto.toLowerCase();
        if (!tx.titulo.toLowerCase().includes(q)) return false;
      }
      if (this.filters.montoMin && filteredAmount < parseFloat(this.filters.montoMin)) return false;
      if (this.filters.montoMax && filteredAmount > parseFloat(this.filters.montoMax)) return false;
      if (this.filters.fechaDesde && tx.fecha < this.filters.fechaDesde) return false;
      if (this.filters.fechaHasta && tx.fecha > this.filters.fechaHasta) return false;
      return true;
    });
  },

  showFilterModal(categories, transactions, button, drawTransactions) {
    const form = create('div');

    const tipoGroup = create('div', { className: 'form-group' });
    tipoGroup.appendChild(create('label', { textContent: 'Tipo' }));
    const tipoSelect = create('select', { className: 'form-control' });
    tipoSelect.appendChild(create('option', { value: '', textContent: 'Todos' }));
    tipoSelect.appendChild(create('option', { value: 'expense', textContent: 'Gasto' }));
    tipoSelect.appendChild(create('option', { value: 'income', textContent: 'Ingreso' }));
    tipoSelect.appendChild(create('option', { value: 'refund', textContent: 'Reembolso' }));
    tipoSelect.appendChild(create('option', { value: 'transfer', textContent: 'Transferencia o conversión' }));
    tipoSelect.value = this.filters.tipo;
    tipoGroup.appendChild(tipoSelect);
    form.appendChild(tipoGroup);

    const knownAccountMap = new Map();
    transactions.forEach(tx => {
      if (tx.accountId) knownAccountMap.set(tx.accountId, { id: tx.accountId, name: tx.isTransfer ? tx.fromAccountName : tx.accountName, currency: tx.currencyCode });
      if (tx.isTransfer) knownAccountMap.set(tx.toAccountId, { id: tx.toAccountId, name: tx.toAccountName, currency: tx.toCurrency });
    });
    const knownAccounts = Array.from(knownAccountMap.values());
    const accountGroup = create('div', { className: 'form-group' });
    accountGroup.appendChild(create('label', { textContent: 'Cuenta y moneda' }));
    const accountSelect = create('select', { className: 'form-control' });
    accountSelect.appendChild(create('option', { value: '', textContent: 'Todas las cuentas' }));
    knownAccounts.forEach(account => accountSelect.appendChild(create('option', { value: account.id, textContent: `${account.name} (${account.currency})` })));
    accountSelect.value = this.filters.accountId;
    accountGroup.appendChild(accountSelect);
    form.appendChild(accountGroup);

    const catGroup = create('div', { className: 'form-group' });
    catGroup.appendChild(create('label', { textContent: 'Categoría' }));
    const catSelect = create('select', { className: 'form-control' });
    catSelect.appendChild(create('option', { value: '', textContent: 'Todas' }));
    const parents = categories.filter(c => !c.parentId);
    const childrenMap = {};
    categories.forEach(c => {
      if (c.parentId) {
        if (!childrenMap[c.parentId]) childrenMap[c.parentId] = [];
        childrenMap[c.parentId].push(c);
      }
    });
    parents.forEach(cat => {
      catSelect.appendChild(create('option', { value: cat.id, textContent: cat.nombre }));
      (childrenMap[cat.id] || []).forEach(child => {
        catSelect.appendChild(create('option', { value: child.id, textContent: `  └ ${child.nombre}` }));
      });
    });
    catSelect.value = this.filters.categoryId;
    catGroup.appendChild(catSelect);
    form.appendChild(catGroup);

    const clasifGroup = create('div', { className: 'form-group' });
    clasifGroup.appendChild(create('label', { textContent: 'Clasificación' }));
    const clasifSelect = create('select', { className: 'form-control' });
    clasifSelect.appendChild(create('option', { value: '', textContent: 'Todas' }));
    clasifSelect.appendChild(create('option', { value: 'fijo', textContent: 'Fijo' }));
    clasifSelect.appendChild(create('option', { value: 'variable', textContent: 'Variable' }));
    clasifSelect.value = this.filters.clasificacion;
    clasifGroup.appendChild(clasifSelect);
    form.appendChild(clasifGroup);

    const textGroup = create('div', { className: 'form-group' });
    textGroup.appendChild(create('label', { textContent: 'Buscar por título' }));
    const textInput = create('input', {
      className: 'form-control',
      type: 'text',
      placeholder: 'Texto a buscar...',
      value: this.filters.texto
    });
    textGroup.appendChild(textInput);
    form.appendChild(textGroup);

    const montoRow = create('div', { style: { display: 'flex', gap: '8px' } });
    const minGroup = create('div', { className: 'form-group', style: { flex: 1 } });
    minGroup.appendChild(create('label', { textContent: 'Monto mínimo' }));
    const defaultCurrency = knownAccounts[0]?.currency || localStorage.getItem('pate_app_currency') || 'ARS';
    const filterCurrency = knownAccountMap.get(accountSelect.value)?.currency || defaultCurrency;
    const minInput = MoneyInput.create({ currency: filterCurrency, value: this.filters.montoMin === '' || this.filters.montoMin == null ? null : parseFloat(this.filters.montoMin), ariaLabel: 'Monto mínimo' });
    minGroup.appendChild(minInput);
    montoRow.appendChild(minGroup);
    const maxGroup = create('div', { className: 'form-group', style: { flex: 1 } });
    maxGroup.appendChild(create('label', { textContent: 'Monto máximo' }));
    const maxInput = MoneyInput.create({ currency: filterCurrency, value: this.filters.montoMax === '' || this.filters.montoMax == null ? null : parseFloat(this.filters.montoMax), placeholder: 'Sin límite', ariaLabel: 'Monto máximo' });
    maxGroup.appendChild(maxInput);
    montoRow.appendChild(maxGroup);
    form.appendChild(montoRow);

    const fechaRow = create('div', { style: { display: 'flex', gap: '8px' } });
    const fdGroup = create('div', { className: 'form-group', style: { flex: 1 } });
    fdGroup.appendChild(create('label', { textContent: 'Desde' }));
    const fdInput = create('input', {
      className: 'form-control',
      type: 'date',
      value: this.filters.fechaDesde
    });
    fdGroup.appendChild(fdInput);
    fechaRow.appendChild(fdGroup);
    const fhGroup = create('div', { className: 'form-group', style: { flex: 1 } });
    fhGroup.appendChild(create('label', { textContent: 'Hasta' }));
    const fhInput = create('input', {
      className: 'form-control',
      type: 'date',
      value: this.filters.fechaHasta
    });
    fhGroup.appendChild(fhInput);
    fechaRow.appendChild(fhGroup);

    const fields = { tipo: tipoSelect, accountId: accountSelect, categoryId: catSelect, clasificacion: clasifSelect, texto: textInput, fechaDesde: fdInput, fechaHasta: fhInput };
    const amountFields = { montoMin: minInput, montoMax: maxInput };
    const currencyHint = create('small', { className: 'text-muted', textContent: 'Elegí una cuenta para filtrar importes de una sola moneda.' });
    form.append(currencyHint, fechaRow);
    const multipleCurrencies = new Set(knownAccounts.map(account => account.currency)).size > 1;
    const syncCurrency = () => {
      const needsAccount = multipleCurrencies && !accountSelect.value;
      const currency = knownAccountMap.get(accountSelect.value)?.currency || defaultCurrency;
      currencyHint.hidden = !needsAccount;
      Object.values(amountFields).forEach(input => {
        if (needsAccount) MoneyInput.setValue(input, null);
        MoneyInput.setCurrency(input, currency);
        input.disabled = needsAccount;
      });
    };
    let timer;
    const apply = () => {
      clearTimeout(timer);
      timer = null;
      const next = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value.trim()]));
      Object.entries(amountFields).forEach(([key, input]) => {
        next[key] = MoneyInput.validate(input) ? String(MoneyInput.value(input) ?? '') : this.filters[key];
      });
      if (Object.keys(next).every(key => next[key] === this.filters[key])) return;
      this.filters = next;
      const active = this.hasActiveFilters();
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      drawTransactions();
    };
    const debounce = () => { clearTimeout(timer); timer = setTimeout(apply, 300); };
    on(accountSelect, 'change', syncCurrency);
    Object.values(fields).filter(input => input !== textInput).forEach(input => on(input, 'change', apply));
    [textInput, minInput, maxInput].forEach(input => on(input, 'input', debounce));
    syncCurrency();
    const footer = create('div', {}, [create('button', {
      className: 'btn btn-ghost', type: 'button', textContent: 'Limpiar',
      onClick: () => {
        Object.values(fields).forEach(input => { input.value = ''; });
        Object.values(amountFields).forEach(input => MoneyInput.setValue(input, null));
        syncCurrency();
        apply();
      }
    })]);
    Modal.show('Filtrar transacciones', form, { footer, onClose: apply });
  }
};
