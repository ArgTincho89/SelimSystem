// Toolkit of the action assistant ("Ayuda" that does things). Three parts:
//   AssistantDrive    — drives the real UI: navigates, waits for screens and dialogs, fills fields, clicks buttons
//                       and spotlights what changed, so the user sees the app move as the conversation advances.
//   AssistantRecorder — records every write the app sends to the server while the assistant saves something.
//   AssistantInverse  — turns each recorded write into the call that undoes it ("Deshacer última acción").
// The assistant never calls a write endpoint on its own to create data: it presses the same "Guardar" the person
// would press, so every rule, validation and message of the app still applies. It only calls the API directly to
// undo, using the same reversal endpoints the app offers (revertir pago, anular resolución, deshacer cobro...).

const AssistantDrive = {
  reduced() {
    return typeof Motion !== 'undefined' ? Boolean(Motion.reduced) : false;
  },

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  // Polls `test` until it returns something truthy; rejects after `timeout` ms with a plain-language message.
  async until(test, timeout = 8000, message = 'La pantalla tardó demasiado en responder.') {
    const started = Date.now();
    for (;;) {
      let value = null;
      try { value = test(); } catch { value = null; }
      if (value) return value;
      if (Date.now() - started > timeout) throw new Error(message);
      await this.sleep(60);
    }
  },

  path() {
    return (window.location.hash.slice(1) || '/home');
  },

  // Navigates (only when needed) and waits until the screen finished loading.
  async go(path) {
    if (this.path() !== path) {
      const before = Router.navigationId;
      Router.navigate(path);
      await this.until(() => Router.navigationId !== before, 4000).catch(() => null);
      await this.sleep(80);
    }
    await this.until(() => {
      const root = $('#page-content');
      return root && root.children.length && !$('.feedback-loading, .loading', root);
    }, 10000);
    await this.sleep(120);
  },

  // Re-renders the current screen (after an undo the data changed under it).
  async refresh() {
    try { await Router.handleRoute(); } catch { /* the screen keeps its previous state */ }
    await this.sleep(150);
  },

  layers() {
    return typeof Modal !== 'undefined' && Array.isArray(Modal.layers) ? Modal.layers : [];
  },

  top() {
    const layer = this.layers()[this.layers().length - 1];
    return layer ? layer.overlay.querySelector('[role=dialog]') : null;
  },

  title(dialog) {
    const heading = dialog && dialog.querySelector('.modal-title, h3');
    return heading ? heading.textContent.trim() : '';
  },

  // Waits for the top dialog whose title starts with `title` (string) or matches it (RegExp).
  async dialog(title, timeout = 10000) {
    return this.until(() => {
      const dialog = this.top();
      if (!dialog) return null;
      const text = this.title(dialog);
      const ok = title instanceof RegExp ? title.test(text) : text.startsWith(title);
      return ok && !dialog.querySelector('.feedback-loading') ? dialog : null;
    }, timeout, 'No se abrió la ventana esperada.');
  },

  closeAll() {
    if (typeof Modal === 'undefined') return;
    try { Modal.discard(); } catch { while (this.layers().length) Modal.hide(); }
    if (typeof Controls !== 'undefined' && Controls.close) Controls.close();
  },

  // Finds a control by its accessible name or by the visible label next to it.
  field(root, label, { prefix = false } = {}) {
    if (!root) return null;
    const controls = 'input, select, textarea';
    const byAria = $$(controls, root).find(el => {
      const name = el.getAttribute('aria-label') || '';
      return prefix ? name.startsWith(label) : name === label;
    });
    if (byAria) return byAria;
    const group = $$('.form-group', root).find(item => {
      const text = (item.querySelector('label') || {}).textContent || '';
      return prefix ? text.trim().startsWith(label) : text.trim() === label;
    });
    if (group) return group.querySelector(controls);
    const span = $$('label > span', root).find(item => (prefix ? item.textContent.trim().startsWith(label) : item.textContent.trim() === label));
    if (span) return span.parentElement.querySelector(controls) || span.parentElement.nextElementSibling;
    return null;
  },

  fire(el, ...names) {
    names.forEach(name => el.dispatchEvent(new Event(name, { bubbles: true })));
  },

  // Writes a value the same way a person would: the page listeners see input/change (and blur for money fields).
  set(el, value) {
    if (!el) throw new Error('No encontré el campo en la pantalla.');
    if (el.tagName === 'SELECT' && el.multiple) {
      const wanted = new Set((Array.isArray(value) ? value : [value]).map(String));
      [...el.options].forEach(option => { option.selected = wanted.has(option.value); });
      this.fire(el, 'input', 'change');
    } else if (el.type === 'checkbox') {
      if (el.checked !== Boolean(value)) {
        el.checked = Boolean(value);
        this.fire(el, 'input', 'change');
      }
    } else if (el.dataset && el.dataset.moneyInput !== undefined && typeof MoneyInput !== 'undefined') {
      if (value === null || value === '') el.value = '';
      else MoneyInput.setValue(el, Number(value));
      this.fire(el, 'input', 'change', 'blur');
    } else {
      el.value = value == null ? '' : String(value);
      this.fire(el, 'input', 'change');
    }
    this.spot(el);
    return el;
  },

  options(select, { keepEmpty = false } = {}) {
    if (!select) return [];
    return [...select.options]
      .filter(option => (keepEmpty || option.value !== '') && !option.disabled)
      .map(option => ({ value: option.value, label: option.textContent.replace(/^\s*└\s*/, '').trim(), group: option.parentElement && option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : '' }));
  },

  async click(el) {
    if (!el) throw new Error('No encontré el botón en la pantalla.');
    await this.until(() => !el.disabled && el.getAttribute('aria-busy') !== 'true', 10000, 'El botón sigue ocupado.');
    this.spot(el);
    el.click();
    await this.sleep(60);
  },

  button(root, text) {
    return $$('button', root || document).find(item => item.textContent.trim() === text && item.offsetParent !== null)
      || $$('button', root || document).find(item => item.textContent.trim() === text);
  },

  // Brief glow on what the assistant just touched, so the person can follow it on screen.
  spot(el) {
    if (!el || !el.classList) return;
    const target = el.closest('.cs, .cd') || el;
    target.classList.remove('assistant-spot');
    void target.offsetWidth;
    target.classList.add('assistant-spot');
    try { target.scrollIntoView({ block: 'nearest', behavior: this.reduced() ? 'auto' : 'smooth' }); } catch { /* old browsers */ }
    clearTimeout(target.assistantSpotTimer);
    target.assistantSpotTimer = setTimeout(() => target.classList.remove('assistant-spot'), 2400);
  },

  // Stronger highlight for the card or row the conversation is about (stays until the next one).
  focus(el) {
    $$('.assistant-focus').forEach(item => item.classList.remove('assistant-focus'));
    if (!el) return;
    el.classList.add('assistant-focus');
    try { el.scrollIntoView({ block: 'center', behavior: this.reduced() ? 'auto' : 'smooth' }); } catch { /* old browsers */ }
  },

  clearFocus() {
    $$('.assistant-focus').forEach(item => item.classList.remove('assistant-focus'));
  },

  // Native alert/prompt would freeze the conversation: while the assistant saves, they are captured instead.
  captureDialogs() {
    const captured = [];
    const original = { alert: window.alert, prompt: window.prompt };
    window.alert = message => { captured.push(String(message)); };
    window.prompt = () => null;
    return { captured, restore: () => { window.alert = original.alert; window.prompt = original.prompt; } };
  },

  // Visible error messages inside a dialog (validation and server errors), and error toasts.
  errorText(dialog) {
    const nodes = [
      ...(dialog ? $$('[role=alert], .text-danger, .money-input-error, .settings-error, [data-notes-error], [data-undo-error]', dialog) : []),
      ...$$('.toast.error')
    ];
    const text = nodes.filter(node => node.offsetParent !== null || node.classList.contains('toast')).map(node => node.textContent.trim()).filter(Boolean);
    return text.join(' ');
  }
};

const AssistantRecorder = {
  installed: false,
  active: null,

  install() {
    if (this.installed || typeof API === 'undefined') return;
    this.installed = true;
    const recorder = this;
    const send = API.send;
    API.send = function recordedSend(method, url, body) {
      const pending = send.call(this, method, url, body);
      const session = recorder.active;
      if (session && method !== 'GET') {
        const entry = { method, url, body, result: null, error: null, done: false };
        session.entries.push(entry);
        pending.then(result => { entry.result = result; entry.done = true; }, error => { entry.error = error; entry.done = true; });
      }
      return pending;
    };
    if (API.documents && typeof API.documents.uploadTargets === 'function') {
      const upload = API.documents.uploadTargets;
      API.documents.uploadTargets = function recordedUpload(targets, file) {
        const pending = upload.call(this, targets, file);
        const session = recorder.active;
        if (session) {
          const entry = { method: 'POST', url: '/documents', body: { targets }, result: null, error: null, done: false };
          session.entries.push(entry);
          pending.then(result => { entry.result = result; entry.done = true; }, error => { entry.error = error; entry.done = true; });
        }
        return pending;
      };
    }
  },

  start() {
    this.install();
    this.active = { entries: [] };
    return this.active;
  },

  // Waits until every recorded write answered and nothing new was sent for a moment.
  async settle(session, quiet = 450, timeout = 25000) {
    const started = Date.now();
    let count = -1;
    let stableSince = Date.now();
    for (;;) {
      const pending = session.entries.some(entry => !entry.done) || (API.inflight && API.inflight.size > 0);
      if (session.entries.length !== count || pending) {
        count = session.entries.length;
        stableSince = Date.now();
      }
      if (!pending && Date.now() - stableSince >= quiet) return session;
      if (Date.now() - started > timeout) return session;
      await AssistantDrive.sleep(60);
    }
  },

  stop(session) {
    if (this.active === session) this.active = null;
    return session.entries;
  }
};

const AssistantInverse = {
  REASON: 'Deshecho con el asistente de Ayuda',

  parts(url) {
    return String(url).split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  },

  // Returns { label, run } to undo one successful write, { benign: true } when nothing needs undoing, or null when
  // the app has no safe way back (the assistant then warns before saving and never pretends it can undo it).
  of(entry, all, reason) {
    if (entry.error || !entry.done) return { benign: true };
    const { method, result, body } = entry;
    const p = this.parts(entry.url);
    const why = { reason };
    const created = id => all.some(item => item.method === 'POST' && item.result && item.result.id === id && this.parts(item.url)[0] === 'transactions' && this.parts(item.url).length === 1);

    if (method === 'POST' && p[0] === 'obligations' && p[2] === 'occurrences' && p[4] === 'payments' && p.length === 5) {
      const txId = result && result.transaction && result.transaction.id;
      return txId ? { label: 'revertir el pago registrado', run: () => API.obligations.revertPayment(p[1], p[3], txId, why) } : null;
    }
    if (method === 'POST' && p[0] === 'obligations' && p[2] === 'occurrences' && p[4] === 'resolution') {
      const resolutionId = result?.resolution?.id;
      return resolutionId ? { label: 'anular la resolución del inquilino', run: () => API.obligations.voidResolution(p[1], p[3], { ...why, resolutionId }) } : null;
    }
    if (method === 'POST' && p[0] === 'rentals' && p[1] === 'collections' && (p.length === 2 || p[2] === 'month')) {
      return result && result.id ? { label: 'deshacer el cobro del alquiler', run: () => API.rentals.reverseCollection(result.id, why) } : null;
    }
    if (method === 'POST' && p[0] === 'rentals' && p[1] === 'collections' && p[3] === 'cheque-cashed' && p.length === 4) {
      return { label: 'volver a marcar el cheque como pendiente', run: () => API.rentals.undoChequeCashed(p[2], why) };
    }
    if (method === 'POST' && p[0] === 'rentals' && p[1] === 'declarations' && p.length === 2) {
      const id = result && result.id;
      return id ? {
        label: 'quitar la declaración de alquiler',
        run: async () => { await API.rentals.declarations.end(id, {}); await API.rentals.declarations.remove(id); }
      } : null;
    }
    if (method === 'POST' && p[0] === 'transactions' && p.length === 1 && result) {
      if (result.paidOccurrence || (body && body.obligationPayment)) {
        const occurrence = result.paidOccurrence || {};
        const obligationId = occurrence.obligationId;
        const occurrenceId = occurrence.id || (body.obligationPayment && body.obligationPayment.occurrenceId);
        return obligationId && occurrenceId ? { label: 'revertir el pago registrado', run: () => API.obligations.revertPayment(obligationId, occurrenceId, result.id, why) } : null;
      }
      const ids = Array.isArray(result.installments) && result.installments.length ? result.installments.map(item => item.id) : [result.id];
      return {
        label: ids.length > 1 ? `borrar el movimiento y sus ${ids.length} cuotas` : 'borrar el movimiento',
        run: async () => {
          for (const id of ids) {
            try { await API.finance.setAllocations(id, { allocations: [], complete: false }); } catch { /* no attribution to clear */ }
            await API.transactions.delete(id);
          }
        }
      };
    }
    if (method === 'PUT' && p[0] === 'finance' && p[1] === 'transactions' && p[3] === 'allocations') {
      return created(p[2]) ? { label: 'quitar la atribución', run: () => API.finance.setAllocations(p[2], { allocations: [], complete: false }) } : null;
    }
    if (method === 'POST' && p[0] === 'transactions' && p[2] === 'confirm') {
      return { label: 'volver a dejar la cuota pendiente de confirmar', run: () => API.transactions.unconfirm(p[1], why) };
    }
    if (method === 'POST' && p[0] === 'transfers' && p.length === 1 && result && result.id) {
      return { label: 'borrar la transferencia', run: () => API.transfers.delete(result.id) };
    }
    if (method === 'POST' && p[0] === 'obligations' && p.length === 1 && result && result.id) {
      return { label: 'quitar la obligación', run: () => API.obligations.delete(result.id) };
    }
    if (method === 'POST' && p[0] === 'assets' && p[1] === 'form' && result && result.id) {
      return { label: 'borrar el bien', run: () => API.assets.delete(result.id) };
    }
    if (method === 'POST' && p[0] === 'owners' && p.length === 1 && result && result.id) {
      return { label: 'borrar el registro', run: () => API.owners.delete(result.id) };
    }
    if (method === 'POST' && p[0] === 'categories' && p.length === 1 && result && result.id) {
      return { label: 'borrar la categoría', run: () => API.categories.delete(result.id) };
    }
    if (method === 'POST' && p[0] === 'accounts' && p.length === 1 && result && result.id) {
      return { label: 'borrar la cuenta', run: () => API.accounts.delete(result.id) };
    }
    if (method === 'POST' && p[0] === 'notes' && p.length === 1 && result && result.id) {
      return { label: 'borrar la nota', run: () => API.wealthNotes.remove(result.id) };
    }
    if (method === 'POST' && p[0] === 'documents' && result && result.id) {
      return { label: 'borrar el documento', run: () => API.documents.remove(result.id) };
    }
    if (method === 'POST' && p[0] === 'asset-kinds') return { benign: true };
    return null;
  },

  // Builds the undo plan of a whole save: every write must be undoable, otherwise the plan is marked as final.
  plan(entries, reason) {
    const done = entries.filter(entry => entry.done && !entry.error);
    const steps = [];
    let final = false;
    done.forEach(entry => {
      const inverse = this.of(entry, done, reason);
      if (!inverse) final = true;
      else if (!inverse.benign) steps.push(inverse);
    });
    return { steps: steps.reverse(), final, writes: done.length };
  },

  async run(plan) {
    for (const step of plan.steps) await step.run();
  }
};

if (typeof module !== 'undefined' && module.exports) module.exports = { AssistantDrive, AssistantRecorder, AssistantInverse };
