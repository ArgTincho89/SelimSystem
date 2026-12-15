// Avisos: the operational center. It only aggregates (GET /api/alerts) and delegates every action
// to the existing flows of the obligations, assets and installments modules.
const AlertsPage = {
  alerts: [],
  filters: { type: '', assetId: '', responsibility: '' },
  assets: [],

  TYPE_LABELS: {
    obligation_overdue: 'Obligaciones vencidas',
    obligation_due: 'Próximos vencimientos',
    partial_payment: 'Pagos parciales',
    tenant_obligation_pending: 'Comprobantes pendientes de inquilinos',
    rent_due: 'Alquileres pendientes de cobro',
    card_installment_due: 'Cuotas de tarjeta',
    contract_expiry: 'Contratos por vencer',
    rent_adjustment_due: 'Ajustes de alquiler',
    document_pending: 'Documentos pendientes',
    cheque_due: 'Cheques por cobrar',
    transaction_cheque_due: 'Cuotas con cheque por confirmar',
    credit_installment_upcoming: 'Próximas cuotas de crédito',
    account_forecast: 'Saldo insuficiente en cuentas'
  },

  // Two top-level groups by responsibility. The group is conveyed by its header text, never by color alone.
  RESPONSIBILITY_GROUPS: [
    { key: 'owner', title: 'A cargo de titulares', empty: 'No hay obligaciones a cargo de los titulares.' },
    { key: 'tenant', title: 'A cargo de inquilinos', empty: 'No hay obligaciones a cargo del inquilino.' }
  ],

  async render(params = {}, drawResults = null) {
    const isCurrent = latestPageRequest(this);
    const content = $('#page-content');
    $('#navbar').style.display = '';
    content.style.paddingBottom = '';
    if (!content.querySelector('[data-filter-page="alerts"]')) content.innerHTML = '<div class="loading">Cargando avisos...</div>';
    const { type = this.filters.type, assetId = this.filters.assetId, responsibility = this.filters.responsibility } = params;
    this.filters = { type, assetId, responsibility };
    try {
      const [alerts, assets] = await Promise.all([API.getAlerts(this.filters), drawResults ? null : API.assets.list()]);
      if (!isCurrent()) return;
      this.alerts = alerts;
      if (assets) this.assets = assets;
      const restoreScroll = captureScroll(content);
      if (drawResults) drawResults();
      else this.renderContent(content);
      restoreScroll();
      if (!Object.values(this.filters).some(Boolean)) App.setAlertBadge?.(alerts.length);
    } catch (error) {
      if (!isCurrent()) return;
      if (drawResults) showToast(error.message, 'error');
      else content.replaceChildren(Feedback.error(`No se pudieron cargar los avisos: ${error.message}`, { onRetry: () => this.render() }));
    }
  },

  async reload() {
    await this.render();
    if (Object.values(this.filters).some(Boolean)) App.refreshAlertIndicator?.();
  },

  renderContent(content) {
    content.replaceChildren();
    const count = create('span', { className: 'text-muted' });
    content.appendChild(create('div', { className: 'page-header' }, [
      create('h2', { className: 'page-title', textContent: 'Avisos' }),
      count
    ]));

    const form = create('form', { className: 'card filter-form', dataset: { filterPage: 'alerts' }, style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px', marginBottom: '16px', alignItems: 'end' } });
    const type = this.select([['', 'Todos los tipos'], ...Object.entries(this.TYPE_LABELS)], this.filters.type);
    type.setAttribute('aria-label', 'Tipo de aviso');
    const asset = this.select([['', 'Todos los bienes'], ...this.assets.map(item => [item.id, item.name])], this.filters.assetId);
    asset.setAttribute('aria-label', 'Bien');
    const responsibility = this.select([['', 'Todos los responsables'], ['owner', 'Titular'], ['tenant', 'Inquilino']], this.filters.responsibility);
    responsibility.setAttribute('aria-label', 'Responsable');
    form.append(labeledField('Tipo de aviso', type), labeledField('Responsable', responsibility), labeledField('Bien', asset));
    const results = create('div');
    bindSelectFilters(form, { type, assetId: asset, responsibility }, next => {
      this.render(next, () => this.renderResults(results, count));
    });
    content.append(form, results);
    this.renderResults(results, count);
  },

  renderResults(content, count) {
    count.textContent = `${this.alerts.length} pendientes`;
    content.replaceChildren();
    if (!this.alerts.length) {
      content.appendChild(create('div', { className: 'empty-state', innerHTML: '<div class="empty-state-icon">✅</div><p class="empty-state-text">No hay avisos pendientes</p>' }));
      return;
    }
    this.RESPONSIBILITY_GROUPS.filter(group => !this.filters.responsibility || this.filters.responsibility === group.key)
      .forEach(group => content.appendChild(this.renderResponsibilityGroup(group)));
  },

  renderResponsibilityGroup(group) {
    const items = this.alerts.filter(item => (item.responsibility || 'owner') === group.key);
    const heading = `group-${group.key}`;
    const section = create('section', {
      className: `alert-responsibility alert-responsibility-${group.key}`, dataset: { alertResponsibility: group.key }, 'aria-labelledby': heading,
      style: { display: 'grid', gap: '10px', marginBottom: '24px' }
    }, [create('h3', { id: heading, className: 'alert-responsibility-title', textContent: `${group.title} (${items.length})` })]);
    if (!items.length) section.appendChild(Feedback.empty({ message: group.empty }));
    Object.keys(this.TYPE_LABELS).forEach(typeKey => {
      const alerts = items.filter(item => item.type === typeKey);
      if (!alerts.length) return;
      const typeGroup = create('section', { dataset: { alertGroup: typeKey }, style: { display: 'grid', gap: '10px', marginBottom: '8px' } }, [
        create('h4', { textContent: `${this.TYPE_LABELS[typeKey]} (${alerts.length})` })
      ]);
      alerts.forEach(alert => typeGroup.appendChild(this.renderAlert(alert)));
      section.appendChild(typeGroup);
    });
    return section;
  },

  renderAlert(alert) {
    const overdue = alert.status === 'overdue';
    const card = create('article', { className: 'card alert-item', dataset: { alertId: alert.id, tone: overdue ? 'overdue' : 'upcoming' } }, [
      create('div', { className: 'alert-item-head' }, [
        create('strong', { className: 'alert-item-title', textContent: alert.title }),
        create('span', { className: `alert-item-date ${overdue ? 'text-danger' : 'text-muted'}`, textContent: overdue ? `Vencido · ${formatDate(alert.date)}` : formatDate(alert.date) })
      ]),
      create('div', { className: 'alert-item-message', textContent: alert.message || alert.title })
    ]);
    const actions = create('div', { className: 'alert-item-actions' });
    this.actionsFor(alert).forEach(([label, handler, primary], index) => actions.appendChild(create('button', {
      className: `btn ${primary || index === 0 ? 'btn-secondary alert-item-primary' : 'btn-ghost'} btn-sm`, type: 'button', textContent: label, onClick: () => this.run(handler)
    })));
    card.appendChild(actions);
    return card;
  },

  actionsFor(alert) {
    const viewObligation = ['Ver obligación', () => Router.navigate(`/obligations?focus=${encodeURIComponent(alert.obligationId)}`)];
    const viewAsset = ['Ver bien', () => Router.navigate(`/assets?asset=${encodeURIComponent(alert.assetId)}`)];
    switch (alert.type) {
      case 'obligation_due':
      case 'obligation_overdue':
      case 'partial_payment':
        return [['Registrar pago', () => this.payObligation(alert), true], ['Adjuntar comprobante', () => this.attachReceipt(alert)], viewObligation, ...(alert.assetId ? [viewAsset] : [])];
      case 'tenant_obligation_pending':
        return [['Resolver', () => this.resolveObligation(alert), true], ['Adjuntar comprobante', () => this.attachReceipt(alert)], viewObligation, ...(alert.assetId ? [viewAsset] : [])];
      case 'document_pending':
        return [['Adjuntar comprobante', () => this.attachReceipt(alert), true], ['Revertir pago', () => this.revertPayment(alert)], viewObligation, ...(alert.assetId ? [viewAsset] : [])];
      case 'rent_due':
        return [['Registrar cobro', () => this.collectRent(alert), true], ...(alert.assetId ? [viewAsset] : [])];
      case 'cheque_due':
        return [['Marcar como cobrado', () => this.markChequeCashed(alert), true], ['Ver cobro', () => AssetsPage.showCollectionView(alert.groupId || alert.collectionId)], ...(alert.assetId ? [viewAsset] : [])];
      case 'card_installment_due':
        return [['Contabilizar cuota', () => this.postInstallment(alert), true], ['Ver transacciones', () => Router.navigate('/home')]];
      case 'transaction_cheque_due':
        return [['Confirmar imputación', () => this.confirmChequeInstallment(alert), true], ['Ver movimiento', () => this.viewMovement(alert)]];
      case 'credit_installment_upcoming':
        return [['Ver movimiento', () => this.viewMovement(alert)]];
      case 'account_forecast':
        return [['Ver cuentas', () => Router.navigate('/settings')]];
      default:
        return alert.assetId ? [viewAsset] : [];
    }
  },

  async run(handler) {
    try { await handler(); }
    catch (error) { showToast(error.message, 'error'); }
  },

  // Finds the persisted occurrence behind an alert (opening the obligation generates it if needed).
  async occurrenceOf(alert) {
    const obligation = await API.obligations.get(alert.obligationId);
    const occurrence = (obligation.occurrences || []).find(item => item.id === alert.occurrenceId) || (obligation.occurrences || []).find(item => item.date === alert.date);
    if (!occurrence) throw new Error('No se encontró el vencimiento');
    return { obligation, occurrence };
  },

  async payObligation(alert) {
    const { obligation, occurrence } = await this.occurrenceOf(alert);
    await ObligationsPage.loadLookups();
    await ObligationsPage.pay(obligation, occurrence, () => this.reload());
  },

  async resolveObligation(alert) {
    const { obligation, occurrence } = await this.occurrenceOf(alert);
    await ObligationsPage.loadLookups();
    await ObligationsPage.showResolveModal(obligation, occurrence, () => this.reload());
  },

  // Only document_pending alerts reach a payment (Avisos does not list payments otherwise).
  async revertPayment(alert) {
    const { obligation, occurrence } = await this.occurrenceOf(alert);
    await ObligationsPage.revertFromOccurrence(obligation, occurrence, () => this.reload());
  },

  async attachReceipt(alert) {
    const { occurrence } = await this.occurrenceOf(alert);
    const input = create('input', { type: 'file', accept: '.pdf,.png,.jpg,.jpeg,.webp,.txt' });
    on(input, 'change', async () => {
      if (!input.files?.[0]) return;
      try {
        await API.documents.uploadTargets({ occurrenceId: occurrence.id, tenantEntityId: alert.tenantEntityId }, input.files[0]);
        showToast('Comprobante adjuntado');
        await this.reload();
      } catch (error) { showToast(error.message, 'error'); }
    });
    input.click();
  },

  // A cheque received for a rent: once it is credited it is marked as cashed (undoable from the logs).
  async markChequeCashed(alert) {
    const { confirmed } = await ConfirmDialog.open({
      title: 'Marcar cheque como cobrado', confirmLabel: 'Marcar como cobrado',
      message: 'El ingreso ya está registrado en la fecha de cobro del cheque. Solo se marca el cheque como cobrado y el aviso deja de mostrarse.',
      details: [['Bien', alert.assetName], ['Inquilino', (alert.tenantNames || []).join(', ')], ['Período', alert.period ? formatMonthLabel(alert.period) : ''], ['Importe', formatearMonedaConCodigo(alert.amount, alert.currencyCode)], ['Fecha de cobro', formatDate(alert.date)]]
    });
    if (!confirmed) return;
    await API.rentals.markChequeCashed(alert.collectionId);
    showToast('Cheque marcado como cobrado');
    await this.reload();
  },

  // A pending cheque installment of a transaction: confirming it makes it count in the totals of its month.
  async confirmChequeInstallment(alert) {
    const { confirmed } = await ConfirmDialog.open({
      title: 'Confirmar imputación', confirmLabel: 'Confirmar imputación',
      message: 'La cuota pasa a contar en los totales del mes de su vencimiento y el aviso deja de mostrarse.',
      details: [['Movimiento', alert.title], ['Nº cheque', alert.chequeNumber || ''], ['Importe', formatearMonedaConCodigo(alert.amount, alert.currencyCode)], ['Vencimiento', formatDate(alert.date)]]
    });
    if (!confirmed) return;
    await API.transactions.confirm(alert.transactionId);
    showToast('Imputación confirmada');
    await this.reload();
    if (typeof App !== 'undefined' && App.refreshAlertIndicator) App.refreshAlertIndicator();
  },

  // Opens Inicio on the month of the movement.
  viewMovement(alert) {
    Router.navigate(`/home?month=${encodeURIComponent(String(alert.date).slice(0, 7))}`);
  },

  async collectRent(alert) {
    await AssetsPage.showRentMonthModal(alert.assetId, alert.monthKey, () => this.reload(), { selectedOccurrenceId: alert.rentOccurrenceId, selectedContractId: alert.contractId });
  },

  async postInstallment(alert) {
    const expected = MoneyInput.format(alert.amount, alert.currencyCode);
    const amountText = prompt(`Importe de la cuota ${alert.installmentNumber} (previsto: ${expected} ${alert.currencyCode})`, expected);
    if (amountText === null) return;
    const amount = MoneyInput.parse(amountText, alert.currencyCode);
    if (amount === null) return showToast(MoneyInput.INVALID_MESSAGE, 'error');
    await API.installments.postOccurrence(alert.planId, alert.occurrenceId, { amount });
    showToast('Cuota contabilizada');
    await this.reload();
  },

  select(options, selected = '') {
    const control = create('select', { className: 'form-control' });
    options.forEach(([value, label]) => control.appendChild(create('option', { value, textContent: label })));
    control.value = selected;
    return control;
  }
};
