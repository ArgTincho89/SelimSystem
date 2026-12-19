const API = {
  // Writes in flight, keyed by method + url + body: an identical write issued while the first one is pending
  // shares its promise, so a double click never sends two requests. GET is never deduplicated.
  inflight: new Map(),

  request(method, url, body) {
    if (method === 'GET') return this.send(method, url, body);
    const key = `${method} ${url} ${JSON.stringify(body === undefined ? null : body)}`;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const pending = this.send(method, url, body);
    const tracked = pending.finally(() => { if (this.inflight.get(key) === tracked) this.inflight.delete(key); });
    this.inflight.set(key, tracked);
    return tracked;
  },

  // Set while the Secretario virtual runs a confirmed plan: the server logs those writes with actor "secretary".
  actor: null,

  async send(method, url, body) {
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.actor ? { 'X-Selim-Actor': this.actor } : {}) },
      credentials: 'same-origin'
    };
    if (body) opts.body = JSON.stringify(body);

    const res = await fetch(`/api${url}`, opts);
    const data = await res.json();

    if (!res.ok) {
      // `status` and `data` let callers react to structured errors (e.g. a rental overlap conflict).
      throw Object.assign(new Error(data.error || 'Error de servidor'), { status: res.status, data });
    }
    return data;
  },

  get(url) { return this.request('GET', url); },
  post(url, body) { return this.request('POST', url, body); },
  put(url, body) { return this.request('PUT', url, body); },
  patch(url, body) { return this.request('PATCH', url, body); },
  delete(url, body) { return this.request('DELETE', url, body); },

  auth: {
    me() { return API.get('/auth/me'); },
    register(data) { return API.post('/auth/register', data); },
    login(data) { return API.post('/auth/login', data); },
    logout() { return API.post('/auth/logout'); },
    forgotPassword(email) { return API.post('/auth/forgot-password', { email }); },
    resetPassword(token, newPassword) { return API.post('/auth/reset-password', { token, newPassword }); },
    uploadPhoto(photo) { return API.put('/auth/photo', { photo }); },
    deletePhoto() { return API.delete('/auth/photo'); }
  },

  secretary: {
    chat(body, signal) {
      return this.request('/secretary/chat', JSON.stringify(body), signal, { 'Content-Type': 'application/json' });
    },
    transcribe(audio, signal) {
      const form = new FormData();
      form.append('audio', audio, 'voice');
      return this.request('/secretary/transcriptions', form, signal).then(result => result.text);
    },
    async request(path, body, signal, headers) {
      const response = await fetch('/api' + path, { method: 'POST', credentials: 'same-origin', body, signal, headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.text !== 'string') {
        throw Object.assign(new Error(data.error || 'No pude completar el pedido. Probá de nuevo.'), { status: response.status, conversationId: data.conversationId });
      }
      return data;
    },
    confirmPlan(conversationId, planId) { return API.post(`/secretary/conversations/${encodeURIComponent(conversationId)}/plans/${encodeURIComponent(planId)}/confirm`); },
    event(conversationId, event) { return API.post(`/secretary/conversations/${encodeURIComponent(conversationId)}/events`, event); },
    feedback(conversationId, note) { return API.post(`/secretary/conversations/${encodeURIComponent(conversationId)}/feedback`, { note }); },
    conversations() { return API.get('/secretary/conversations'); },
    exportConversations() { return API.get('/secretary/conversations/export'); },
    deleteConversations(ids) { return API.delete('/secretary/conversations', { ids }); }
  },

  categories: {
    list() { return API.get('/categories'); },
    create(data) { return API.post('/categories', data); },
    update(id, data) { return API.put(`/categories/${id}`, data); },
    delete(id) { return API.delete(`/categories/${id}`); },
    reorder(orderedIds) { return API.patch('/categories/reorder', { orderedIds }); }
  },

  transactions: {
    list(month, accountId) {
      const query = new URLSearchParams();
      if (month) query.set('month', month);
      if (accountId) query.set('accountId', accountId);
      const params = query.toString();
      return API.get(`/transactions${params ? `?${params}` : ''}`);
    },
    create(data) { return API.post('/transactions', data); },
    update(id, data) { return API.put(`/transactions/${id}`, data); },
    delete(id) { return API.delete(`/transactions/${id}`); },
    recurringTotal(month) { return API.get(`/transactions/recurring-total?month=${month}`); },
    postOccurrence(id, date) { return API.post(`/transactions/${id}/occurrences/${date}/post`, {}); },
    updateOccurrence(id, date, data) { return API.put(`/transactions/${id}/occurrences/${date}`, data); },
    skipOccurrence(id, date) { return API.delete(`/transactions/${id}/occurrences/${date}`); },
    confirm(id) { return API.post(`/transactions/${encodeURIComponent(id)}/confirm`, {}); },
    unconfirm(id, data) { return API.post(`/transactions/${encodeURIComponent(id)}/unconfirm`, data); }
  },

  summary: {
    get(month) { return API.get(`/summary?month=${month}`); },
    burnRate(month, compare) {
      let url = `/summary/burn-rate?month=${month}`;
      if (compare) url += `&compare=${compare}`;
      return API.get(url);
    }
  },

  trends: {
    get(from, to, categoryId) {
      let url = `/trends?from=${from}&to=${to}`;
      if (categoryId) url += `&categoryId=${categoryId}`;
      return API.get(url);
    }
  },

  goals: {
    list(month) {
      let url = '/goals';
      if (month) url += `?month=${month}`;
      return API.get(url);
    },
    create(data) { return API.post('/goals', data); },
    delete(id) { return API.delete(`/goals/${id}`); }
  },

  accounts: {
    list() { return API.get('/accounts'); },
    setup() { return API.get('/accounts/setup'); },
    rollbackMigration() { return API.post('/accounts/migration/rollback', {}); },
    reapplyMigration() { return API.post('/accounts/migration/reapply', {}); },
    settings() { return API.get('/accounts/settings'); },
    updateSettings(data) { return API.patch('/accounts/settings', data); },
    create(data) { return API.post('/accounts', data); },
    update(id, data) { return API.put(`/accounts/${id}`, data); },
    archive(id) { return API.post(`/accounts/${id}/archive`, {}); },
    delete(id) { return API.delete(`/accounts/${id}`); },
    reconcile(id, data) { return API.post(`/accounts/${id}/reconcile`, data); },
    reconciliation(id) { return API.get(`/accounts/${id}/reconciliation`); },
    forecast(id) { return API.get(`/accounts/${id}/forecast`); },
    alerts() { return API.get('/accounts/alerts'); }
  },

  transfers: {
    list() { return API.get('/transfers'); },
    create(data) { return API.post('/transfers', data); },
    update(id, data) { return API.put(`/transfers/${id}`, data); },
    post(id, data = {}) { return API.post(`/transfers/${id}/post`, data); },
    delete(id) { return API.delete(`/transfers/${id}`); }
  },

  finance: {
    overview(month) { return API.get(`/finance/overview${month ? `?month=${encodeURIComponent(month)}` : ''}`); },
    paymentMethods() { return API.get('/finance/payment-methods'); },
    createPaymentMethod(data) { return API.post('/finance/payment-methods', data); },
    updatePaymentMethod(id, data) { return API.put(`/finance/payment-methods/${encodeURIComponent(id)}`, data); },
    deletePaymentMethod(id) { return API.delete(`/finance/payment-methods/${encodeURIComponent(id)}`); },
    allocations(filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
      return API.get(`/finance/allocations${query.toString() ? `?${query}` : ''}`);
    },
    associations(transactionId) { return API.get(`/finance/transactions/${encodeURIComponent(transactionId)}/associations`); },
    setAllocations(transactionId, data) { return API.put(`/finance/transactions/${encodeURIComponent(transactionId)}/allocations`, data); },
    claims(filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
      const serialized = query.toString();
      return API.get(`/finance/claims${serialized ? `?${serialized}` : ''}`);
    },
    createClaim(data) { return API.post('/finance/claims', data); },
    collectClaim(id, data) { return API.post(`/finance/claims/${encodeURIComponent(id)}/recoveries`, data); }
  },

  assets: {
    undoSecretaryAsset(id, reason) { return API.post(`/assets/${encodeURIComponent(id)}/secretary-undo`, { reason }); },
    list(filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      const serialized = query.toString();
      return API.get(`/assets${serialized ? `?${serialized}` : ''}`);
    },
    get(id) { return API.get(`/assets/${id}`); },
    reorder(ids) { return API.put('/assets/order', { ids }); },
    economics(id, filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      return API.get(`/assets/${encodeURIComponent(id)}/economics${query.toString() ? `?${query}` : ''}`);
    },
    file(id, horizonDays) { return API.get(`/assets/${encodeURIComponent(id)}/file${horizonDays ? `?horizonDays=${encodeURIComponent(horizonDays)}` : ''}`); },
    obligationHistory(id) {
      return API.get(`/assets/${encodeURIComponent(id)}/obligation-history`);
    },
    history(id, filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      return API.get(`/assets/${encodeURIComponent(id)}/history${query.toString() ? `?${query}` : ''}`);
    },
    monthlyView(id, filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      return API.get(`/assets/${encodeURIComponent(id)}/monthly-view${query.toString() ? `?${query}` : ''}`);
    },
    create(data) { return API.post('/assets', data); },
    update(id, data) { return API.put(`/assets/${id}`, data); },
    delete(id) { return API.delete(`/assets/${encodeURIComponent(id)}`); },
    saveForm(id, payload) { return id ? API.put(`/assets/${encodeURIComponent(id)}/form`, payload) : API.post('/assets/form', payload); },
    addOwnership(id, data) { return API.post(`/assets/${id}/ownerships`, data); },
    closeOwnership(id, ownershipId, endDate) { return API.patch(`/assets/${id}/ownerships/${ownershipId}`, { endDate }); }
  },

  assetKinds: {
    list() { return API.get('/asset-kinds'); },
    create(name) { return API.post('/asset-kinds', { name }); }
  },

  owners: {
    list() { return API.get('/owners'); },
    create(data) { return API.post('/owners', data); },
    update(id, data) { return API.put(`/owners/${id}`, data); },
    delete(id) { return API.delete(`/owners/${id}`); }
  },

  alerts: {
    list(filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      const serialized = query.toString();
      return API.get(`/alerts${serialized ? `?${serialized}` : ''}`);
    },
    settings() { return API.get('/alerts/settings'); },
    updateSettings(data) { return API.put('/alerts/settings', data); }
  },

  getAlerts(filters = {}) { return API.alerts.list(filters); },
  getAssetFile(id, horizonDays) { return API.assets.file(id, horizonDays); },

  installments: {
    plans() { return API.get('/installments/plans'); },
    createPlan(data) { return API.post('/installments/plans', data); },
    plan(id) { return API.get(`/installments/plans/${encodeURIComponent(id)}`); },
    cancelPlan(id) { return API.post(`/installments/plans/${encodeURIComponent(id)}/cancel`, {}); },
    occurrences(month) { return API.get(`/installments/occurrences?month=${encodeURIComponent(month)}`); },
    postOccurrence(planId, occurrenceId, data = {}) { return API.post(`/installments/plans/${encodeURIComponent(planId)}/occurrences/${encodeURIComponent(occurrenceId)}/post`, data); },
    cancelOccurrence(planId, occurrenceId) { return API.post(`/installments/plans/${encodeURIComponent(planId)}/occurrences/${encodeURIComponent(occurrenceId)}/cancel`, {}); }
  },

  documents: {
    list(targetType, targetId, extra = {}) {
      const field = ({ asset: 'assetId', obligation: 'obligationId', contract: 'contractId', occurrence: 'occurrenceId', rentOccurrence: 'rentOccurrenceId', transaction: 'transactionId', tenant: 'tenantEntityId', declaration: 'declarationId' })[targetType] || 'entityId';
      const query = new URLSearchParams({ [field]: targetId, ...extra });
      return API.get(`/documents?${query}`);
    },
    remove(id) { return API.delete(`/documents/${encodeURIComponent(id)}`); },
    listBy(targets) {
      return API.get(`/documents?${new URLSearchParams(targets)}`);
    },
    upload(targetType, targetId, file) {
      const field = ({ asset: 'assetId', obligation: 'obligationId', contract: 'contractId', occurrence: 'occurrenceId', rentOccurrence: 'rentOccurrenceId', transaction: 'transactionId', tenant: 'tenantEntityId', declaration: 'declarationId' })[targetType] || 'entityId';
      return API.documents.uploadTargets({ [field]: targetId }, file);
    },
    async uploadTargets(targets, file) {
      const form = new FormData();
      Object.entries(targets).forEach(([field, value]) => { if (value) form.append(field, value); });
      form.append('file', file);
      const response = await fetch('/api/documents', { method: 'POST', credentials: 'same-origin', body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo cargar el documento');
      return data;
    },
    contentUrl(id, download = false) { return `/api/documents/${encodeURIComponent(id)}/content${download ? '?download=1' : ''}`; },
    // Receipt list with "Ver documento" (zoomable viewer) and "Descargar"; "Sin comprobante" when empty.
    receiptLinks(documents = []) {
      const box = create('span', { style: { display: 'inline-flex', gap: '8px', flexWrap: 'wrap' } });
      if (!documents.length) box.textContent = 'Sin comprobante';
      if (typeof DocumentViewer !== 'undefined') {
        documents.forEach(doc => box.append(create('span', { style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } }, [
          document.createTextNode(`${doc.title || doc.fileName} `), ...DocumentViewer.actions(doc)
        ])));
        return box;
      }
      documents.forEach(doc => box.append(create('span', {}, [
        document.createTextNode(`${doc.title || doc.fileName} `),
        create('a', { href: API.documents.contentUrl(doc.id), target: '_blank', rel: 'noopener noreferrer', textContent: 'Ver' }),
        document.createTextNode(' · '),
        create('a', { href: API.documents.contentUrl(doc.id, true), textContent: 'Descargar' })
      ])));
      return box;
    }
  },

  wealthNotes: {
    list(targetType, targetId, extra = {}) {
      const query = new URLSearchParams({ targetType, targetId, ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== '' && value != null)) });
      return API.get(`/notes?${query}`);
    },
    create(data) { return API.post('/notes', data); },
    update(id, data) { return API.put(`/notes/${encodeURIComponent(id)}`, data); },
    remove(id) { return API.delete(`/notes/${encodeURIComponent(id)}`); }
  },

  obligations: {
    list(filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      const serialized = query.toString();
      return API.get(`/obligations${serialized ? `?${serialized}` : ''}`);
    },
    get(id) { return API.get(`/obligations/${encodeURIComponent(id)}`); },
    create(data) { return API.post('/obligations', data); },
    update(id, data) { return API.put(`/obligations/${encodeURIComponent(id)}`, data); },
    delete(id) { return API.delete(`/obligations/${encodeURIComponent(id)}`); },
    setResponsibility(id, responsibilityType) { return API.patch(`/obligations/${encodeURIComponent(id)}/responsibility`, { responsibilityType }); },
    releasePending(token) { return API.post('/obligations/pending-links/release', { token }); },
    alerts() { return API.get('/obligations/alerts'); },
    confirm(id, occurrenceId) { return API.post(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/confirm`, {}); },
    cancelOccurrence(id, occurrenceId) { return API.post(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/cancel`, {}); },
    updateOccurrence(id, occurrenceId, data) { return API.put(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}`, data); },
    paymentContext(id, occurrenceId) { return API.get(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/payment-context`); },
    payment(id, occurrenceId, paymentId) { return API.get(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/payments/${encodeURIComponent(paymentId)}`); },
    revertPayment(id, occurrenceId, paymentId, data = {}) { return API.post(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/payments/${encodeURIComponent(paymentId)}/revert`, data); },
    pay(id, occurrenceId, data) { return API.post(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/payments`, data); },
    createResolution(id, occurrenceId, data) { return API.post(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/resolution`, data); },
    voidResolution(id, occurrenceId, data) { return API.delete(`/obligations/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/resolution`, data); },
    listResolutions(filters = {}) { return API.get(`/obligations/resolutions?${new URLSearchParams(filters)}`); }
  },

  activityLogs: {
    list(params = {}) {
      const query = new URLSearchParams();
      if (params.limit) query.set('limit', params.limit);
      if (params.before) query.set('before', params.before);
      if (params.from) query.set('from', params.from);
      if (params.to) query.set('to', params.to);
      if (params.timezone) query.set('timezone', params.timezone);
      ['assetId', 'ownerId', 'tenantId', 'categoryId'].forEach(key => { if (params[key]) query.set(key, params[key]); });
      const serialized = query.toString();
      return API.get(`/activity-logs${serialized ? `?${serialized}` : ''}`);
    }
  },

  // Saved conversations of the "Ayuda" assistant (per account, newest first).
  helpChats: {
    list() { return API.get('/help-chats'); },
    save(chat) { return API.post('/help-chats', chat); },
    delete(id) { return API.delete(`/help-chats/${encodeURIComponent(id)}`); }
  },
  rentals: {
    secretaryMonth() { return API.get('/rentals/secretary-month'); },
    secretaryCollectionPreview(data) { return API.post('/rentals/secretary-collect-preview', data); },
    secretaryConfirmCollection(proposalId) { return API.post('/rentals/secretary-collect-confirm', { proposalId, confirmed: true }); },
    secretaryDiscardCollection(proposalId) { return API.post('/rentals/secretary-collect-discard', { proposalId }); },
    list(filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      const serialized = query.toString();
      return API.get(`/rentals${serialized ? `?${serialized}` : ''}`);
    },
    get(id) { return API.get(`/rentals/${encodeURIComponent(id)}`); },
    create(data) { return API.post('/rentals', data); },
    update(id, data) { return API.put(`/rentals/${encodeURIComponent(id)}`, data); },
    addCondition(id, data) { return API.post(`/rentals/${encodeURIComponent(id)}/conditions`, data); },
    previewCondition(id, filters = {}) {
      const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
      return API.get(`/rentals/${encodeURIComponent(id)}/conditions/preview?${query}`);
    },
    cancelOccurrence(id, occurrenceId) { return API.post(`/rentals/${encodeURIComponent(id)}/occurrences/${encodeURIComponent(occurrenceId)}/cancel`, {}); },
    alerts() { return API.get('/rentals/alerts'); },
    collections(contractId) { return API.get(`/rentals/collections/list${contractId ? `?contractId=${encodeURIComponent(contractId)}` : ''}`); },
    collect(data) { return API.post('/rentals/collections', data); },
    months(assetId) { return API.get(`/rentals/months${assetId ? `?assetId=${encodeURIComponent(assetId)}` : ''}`); },
    schedule(assetId) { return API.get(`/rentals/schedule?assetId=${encodeURIComponent(assetId)}`); },
    collectMonth(data) { return API.post('/rentals/collections/month', data); },
    collectionView(id) { return API.get(`/rentals/collections/${encodeURIComponent(id)}/view`); },
    reverseCollection(collectionId, data = {}) { return API.post(`/rentals/collections/${encodeURIComponent(collectionId)}/reverse`, data); },
    undoSecretaryCollection(collectionId, reason) { return API.post(`/rentals/collections/${encodeURIComponent(collectionId)}/secretary-undo`, { reason }); },
    markChequeCashed(collectionId) { return API.post(`/rentals/collections/${encodeURIComponent(collectionId)}/cheque-cashed`, {}); },
    undoChequeCashed(collectionId, data = {}) { return API.post(`/rentals/collections/${encodeURIComponent(collectionId)}/cheque-cashed/undo`, data); },
    allocate(collectionId, data) { return API.post(`/rentals/collections/${encodeURIComponent(collectionId)}/allocations`, data); },
    declarations: {
      list(assetId) { return API.get(`/rentals/declarations${assetId ? `?assetId=${encodeURIComponent(assetId)}` : ''}`); },
      summary(assetId) { return API.get(`/rentals/declarations?assetId=${encodeURIComponent(assetId)}&summary=1`); },
      get(id) { return API.get(`/rentals/declarations/${encodeURIComponent(id)}`); },
      remove(id) { return API.delete(`/rentals/declarations/${encodeURIComponent(id)}`); },
      periods(id, filters = {}) {
        const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
        return API.get(`/rentals/declarations/${encodeURIComponent(id)}/periods${query.toString() ? `?${query}` : ''}`);
      },
      overview(id, filters = {}) {
        const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
        return API.get(`/rentals/declarations/${encodeURIComponent(id)}/overview${query.toString() ? `?${query}` : ''}`);
      },
      create(data) { return API.post('/rentals/declarations', data); },
      update(id, data) { return API.put(`/rentals/declarations/${encodeURIComponent(id)}`, data); },
      end(id, data = {}) { return API.post(`/rentals/declarations/${encodeURIComponent(id)}/end`, data); },
      endPreview(id, filters = {}) {
        const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
        return API.get(`/rentals/declarations/${encodeURIComponent(id)}/end-preview${query.toString() ? `?${query}` : ''}`);
      },
      endModality(id, contractId, data = {}) { return API.post(`/rentals/declarations/${encodeURIComponent(id)}/modalities/${encodeURIComponent(contractId)}/end`, data); },
      endModalityPreview(id, contractId, filters = {}) {
        const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
        return API.get(`/rentals/declarations/${encodeURIComponent(id)}/modalities/${encodeURIComponent(contractId)}/end-preview${query.toString() ? `?${query}` : ''}`);
      }
    }
  }
};
