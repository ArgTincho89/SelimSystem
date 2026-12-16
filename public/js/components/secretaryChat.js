const SecretaryChat = {
  ROBOT: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="13" rx="4"/><path d="M12 7V3M9 16h6M2 11v4m20-4v4"/><circle cx="9" cy="12" r=".8"/><circle cx="15" cy="12" r=".8"/></svg>',
  MIC: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6"/></svg>',
  STOP: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  root: null,
  session: null,

  open() {
    if (App.user?.secretaryEnabled !== true) return;
    if (this.session?.userId === App.user.id) { this.els.input.focus(); return; }
    this.close(false);
    HelpAssistant.minimize();
    this.session = { userId: App.user.id, messages: [], records: [], busy: false, audio: null, undoActions: [] };
    const size = HelpAssistant.loadSize();
    const title = create('strong', { textContent: 'Secretario virtual' });
    const close = create('button', { className: 'help-icon-btn', type: 'button', 'aria-label': 'Cerrar Secretario virtual', textContent: '✕', onClick: () => this.close() });
    const header = create('div', { className: 'help-header' }, [
      create('span', { innerHTML: this.ROBOT }), create('div', { className: 'help-header-title' }, [title]),
      create('div', { className: 'help-header-actions' }, [close])
    ]);
    const messages = create('div', { className: 'help-messages', role: 'log', 'aria-live': 'polite', 'aria-label': 'Mensajes de Secretario virtual' });
    const status = create('div', { className: 'secretary-status', role: 'status' });
    const input = create('textarea', { className: 'form-control help-input', rows: 2, maxlength: 2000, 'aria-label': 'Escribí tu mensaje', placeholder: 'Escribí tu mensaje…' });
    const mic = create('button', { className: 'btn btn-secondary secretary-mic', type: 'button', 'aria-label': 'Grabar audio', title: 'Grabar audio', innerHTML: this.MIC, 'data-repeatable': 'true', onClick: () => this.toggleRecording() });
    const send = create('button', { className: 'btn btn-primary help-send', type: 'submit', textContent: 'Enviar' });
    const form = create('form', { className: 'help-input-bar', 'data-repeatable': 'true' }, [input, mic, send]);
    const chat = create('section', { className: 'help-chat', 'aria-label': 'Conversación' }, [messages, status, form]);
    this.root = create('div', { className: 'help-window secretary-window', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Secretario virtual' }, [
      header, create('div', { className: 'help-body' }, [chat])
    ]);
    this.root.style.setProperty('--help-width', `${size.width}px`);
    this.root.style.setProperty('--help-height', `${size.height}px`);
    this.els = { messages, status, input, mic, send };
    on(form, 'submit', event => { event.preventDefault(); return this.send(); });
    on(this.root, 'keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
    });
    document.body.appendChild(this.root);
    this.addMessage('assistant', 'Hola. Puedo ayudarte a usar SelimSystem, dar de alta un inmueble, declarar un alquiler o registrar los cobros del mes. Antes de guardar te muestro el plan. Podés escribir o tocar el micrófono. OpenAI procesa los mensajes y el audio. Evitá incluir contraseñas o números de cuenta.');
    input.focus();
  },

  close(focus = true) {
    if (!this.session) return;
    this.session.controller?.abort();
    this.releaseAudio(this.session.audio);
    this.dock(false);
    this.root?.remove();
    this.root = null;
    this.session = null;
    this.els = null;
    if (focus) $('#navbar [data-action="secretary"]')?.focus();
  },

  current(session) {
    return this.session === session && App.user?.id === session.userId;
  },

  normalize(text) {
    return String(text || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.!¡?¿]+$/g, '');
  },

  matchChoice(options, label, id) {
    if (id) return options.find(item => item.id === id);
    if (!label) return null;
    const needle = this.normalize(label);
    const matches = options.filter(item => this.normalize(item.label) === needle || this.normalize(item.id) === needle);
    return matches.length === 1 ? matches[0] : null;
  },

  clearChoices(session) {
    session.choices?.remove();
    session.choices = null;
  },

  showChoices(session, actions) {
    this.clearChoices(session);
    const card = create('div', { className: 'help-options', role: 'group', 'aria-label': 'Opciones del Secretario virtual' });
    for (const [label, run] of actions) {
      card.appendChild(create('button', { className: 'btn btn-secondary', type: 'button', textContent: label, onClick: async () => {
        if (!this.current(session) || session.choices !== card || session.busy || session.audio) return;
        session.busy = true;
        this.syncControls();
        try { await run(); }
        catch (error) { if (this.current(session)) this.addMessage('assistant', error.message); }
        finally { if (this.current(session)) { session.busy = false; this.syncControls(); } }
      } }));
    }
    session.choices = card;
    this.els.messages.appendChild(card);
    this.els.messages.scrollTop = this.els.messages.scrollHeight;
  },

  addMessage(role, text) {
    const side = role === 'user' ? 'user' : 'bot';
    this.els.messages.appendChild(create('div', { className: `help-msg-row help-msg-row-${side}` }, [
      create('div', { className: `help-msg help-msg-${side}` }, [create('p', { className: 'help-msg-text help-msg-plain', textContent: text })])
    ]));
    this.els.messages.scrollTop = this.els.messages.scrollHeight;
  },

  dock(active) {
    const stacked = window.matchMedia('(max-width: 1100px)').matches;
    document.body.classList.toggle('help-docked', active && !stacked);
    document.body.classList.toggle('help-docked-phone', active && stacked);
    document.body.classList.toggle('secretary-docked', active && stacked);
    this.root?.classList.toggle('help-sheet', active && stacked);
    if (active && !stacked) document.documentElement.style.setProperty('--help-dock', `${this.root.offsetWidth}px`);
  },

  async showAssets(session, failureMessage) {
    await AssistantDrive.go('/assets');
    await AssistantDrive.until(() => !this.current(session) || (AssistantDrive.path() === '/assets' &&
      $('#page-content [data-filter-page="assets"]')), 10000, failureMessage);
  },

  reportAssetSaved(session, result, details) {
    this.rememberRecord(session, 'property', { ...details, ...result });
    this.addMessage('assistant', `Listo, creé «${result.name}» como ${details.propertyKind}. Titular: ${details.owner}. El bien quedó en Bienes sin alquiler ni movimientos registrados.`);
    this.offerUndo(session, { type: 'asset.secretary-create', assetId: result.id, details: [['Inmueble', result.name]] },
      result.name, `Deshice el alta de «${result.name}». Ya no figura en Bienes. ¿Qué necesitás hacer ahora?`);
  },

  rememberRecord(session, type, record) {
    session.records = [...(session.records || []).filter(item => item.type !== type || item.id !== record.id), { ...record, type }].slice(-12);
  },

  recentRecord(session, type) {
    return session.records?.findLast(item => item.type === type) || null;
  },

  modelContext(session) {
    return {
      active: session.declarationDraft ? 'rentalDeclaration' : session.assetDraft ? 'asset' : session.rentDraft ? 'rentCollection' : 'none',
      hasRecentProperty: Boolean(this.recentRecord(session, 'property')),
      recentTypes: [...new Set((session.records || []).slice(-4).map(item => item.type))],
      declarationStep: session.declarationDraft?.step,
      declarationModality: session.declarationDraft?.askingModality
    };
  },

  offerUndo(session, descriptor, name, resultMessage) {
    const action = { descriptor, name, resultMessage };
    const button = create('button', {
      className: 'btn btn-secondary', type: 'button',
      textContent: descriptor.type === 'asset.secretary-create' ? `Deshacer alta de «${name}»` : `Deshacer cobro de «${name}»`,
      onClick: async () => {
        this.dock(true);
        try {
          await UndoDialog.open(descriptor, { fromSecretary: true, onDone: result => this.finishUndo(session, action, result) });
        } finally { if (this.current(session)) this.dock(false); }
      }
    });
    action.button = button;
    session.undoActions.push(action);
    this.els.messages.appendChild(button);
    this.els.messages.scrollTop = this.els.messages.scrollHeight;
  },

  async finishUndo(session, action, result) {
    if (!this.current(session)) return;
    session.undoActions = session.undoActions.filter(item => item !== action);
    session.records = (session.records || []).filter(item => item.id !== action.descriptor.assetId && item.id !== action.descriptor.collectionId);
    action.button.remove();
    if (session.undoDraft?.action === action) {
      session.undoDraft = null;
      this.clearChoices(session);
    }
    if (result.reconciliationReset) this.addMessage('assistant', 'La conciliación de la cuenta quedó pendiente de revisar.');
    this.addMessage('assistant', action.resultMessage);
    if (result.pending?.length) {
      const balances = result.pending.map(item =>
        `${modalityLabel(item.modality) || 'Alquiler'} del ${formatDate(item.date)}: ${formatearMonedaConCodigo(item.amount, item.currency)}`);
      this.addMessage('assistant', `Ahora queda pendiente de cobro: ${balances.join(' · ')}. ¿Qué necesitás hacer ahora?`);
    }
    await AssistantDrive.refresh();
  },

  startUndo(session, text) {
    const target = this.normalize(text).replace(/^(?:deshacer|deshace|deshaz)(?: (?:el cobro|el alta)(?: de)?)?(?:\s+|$)/, '');
    const choices = target && target !== 'eso' && target !== 'lo ultimo'
      ? session.undoActions.filter(item => this.normalize(item.name) === target)
      : session.undoActions;
    if (!choices.length) return this.addMessage('assistant', 'No encontré esa acción entre las que hice en esta conversación.');
    const choose = action => {
      this.clearChoices(session);
      session.undoSelection = false;
      session.undoDraft = { action };
      this.addMessage('assistant', `¿Por qué querés deshacer la acción de «${action.name}»?`);
    };
    if (choices.length === 1) return choose(choices[0]);
    session.undoSelection = true;
    this.addMessage('assistant', '¿Cuál de estas acciones querés deshacer?');
    this.showChoices(session, choices.map(action => [action.button.textContent, () => choose(action)]));
  },

  async handleUndo(session, text) {
    const command = this.normalize(text);
    const draft = session.undoDraft;
    if (!draft) {
      const requested = /^(?:deshace|deshacer|deshaz)(?: |$)/.test(command);
      if (!requested && !session.undoSelection) return false;
      this.addMessage('user', text);
      if (session.assetDraft || session.rentDraft || session.declarationDraft) this.addMessage('assistant', 'Primero confirmá o cancelá el plan que está abierto.');
      else if (session.undoSelection && /^(no|cancelar|cancelalo|no lo hagas)$/.test(command)) {
        session.undoSelection = false;
        this.clearChoices(session);
        this.addMessage('assistant', 'Cancelé la selección. Los registros siguen como estaban.');
      } else this.startUndo(session, requested ? text : `deshacer ${text}`);
      return true;
    }

    this.addMessage('user', text);
    const cancel = () => {
      session.undoDraft = null;
      this.clearChoices(session);
      this.addMessage('assistant', 'Cancelé la reversión. Los registros siguen como estaban.');
    };
    const { action } = draft;
    const execute = async () => {
      const result = await UndoDialog.request(action.descriptor, draft.reason, true);
      await this.finishUndo(session, action, result);
    };
    if (/^(no|cancelar|cancelalo|no lo hagas)$/.test(command)) cancel();
    else if (draft.reason && /^(?:si|(?:si[, ]+)?(?:hacelo|hazlo|confirmo|dale|deshacelo|deshazlo))$/.test(command)) await execute();
    else {
      draft.reason = UndoDialog.validReason(text);
      if (!draft.reason) {
        this.clearChoices(session);
        this.addMessage('assistant', UndoDialog.REASON_ERROR);
      }
      else {
        this.addMessage('assistant', `Voy a deshacer la acción de «${action.name}». ${UndoDialog.TYPES[action.descriptor.type].message}\nMotivo: ${draft.reason}\n¿Confirmás que la deshaga?`);
        this.showChoices(session, [['Sí, deshacer', execute], ['Cancelar', cancel]]);
      }
    }
    return true;
  },

  syncControls() {
    const { busy, audio } = this.session;
    this.els.send.disabled = busy || Boolean(audio);
    this.els.mic.disabled = busy || Boolean(audio && !audio.recorder);
    const recording = audio?.recorder?.state === 'recording';
    const label = recording ? 'Detener grabación' : 'Grabar audio';
    this.els.mic.innerHTML = recording ? this.STOP : this.MIC;
    this.els.mic.setAttribute('aria-label', label);
    this.els.mic.setAttribute('aria-pressed', String(Boolean(recording)));
    this.els.mic.title = label;
  },

  showPendingChoices(session) {
    if (session.rentDraft) {
      this.showChoices(session, [
        ['Continuar con los cobros', () => SecretaryRentFlow.advance(this, session)],
        ['Cancelar cobros', () => SecretaryRentFlow.cancel(this, session)]
      ]);
    } else if (session.assetDraft) {
      this.showChoices(session, [
        ['Continuar con el alta', () => SecretaryAssetFlow.advance(this, session)],
        ['Cancelar alta', () => SecretaryAssetFlow.cancel(this, session)]
      ]);
    }
  },

  async send() {
    const session = this.session;
    const text = this.els.input.value.trim();
    if (!text || session.busy || session.audio) return;
    const rentCommand = SecretaryRentFlow.command(session, text);
    const command = SecretaryAssetFlow.localCommand(session, text);
    const message = { role: 'user', content: text };
    const messages = [...session.messages.slice(-6), message];
    let historyReply = 'La aplicación procesó la respuesta dentro del flujo abierto. El estado actual del borrador indica qué operación sigue pendiente.';
    let modelTurn = false;
    let shown = false;
    session.busy = true;
    this.els.input.value = '';
    this.els.input.readOnly = true;
    this.els.status.textContent = 'Preparando la respuesta…';
    this.syncControls();
    try {
      if (await SecretaryGuidedFlow.command(this, session, text)) {
        if (this.current(session)) this.els.status.textContent = '';
        return;
      }
      if (await this.handleUndo(session, text)) {
        if (this.current(session)) this.els.status.textContent = '';
        return;
      }
      if (session.declarationDraft) {
        this.addMessage('user', text);
        shown = true;
        if (await SecretaryDeclarationFlow.command(this, session, text)) {
          if (this.current(session)) this.els.status.textContent = '';
          return;
        }
      }
      if (rentCommand) {
        this.addMessage('user', text);
        if (rentCommand === 'cancel') await SecretaryRentFlow.cancel(this, session);
        else if (rentCommand === 'confirm') await SecretaryRentFlow.execute(this, session);
        else if (rentCommand === 'lookup') await SecretaryRentFlow.load(this, session);
        else if (rentCommand === 'edit') await SecretaryRentFlow.edit(this, session);
        else await SecretaryRentFlow.apply(this, session, rentCommand);
        if (this.current(session)) this.els.status.textContent = '';
        return;
      }
      if (command) {
        this.addMessage('user', text);
        if (command === 'cancel') await SecretaryAssetFlow.cancel(this, session);
        else if (command === 'confirm') await SecretaryAssetFlow.execute(this, session);
        else if (command === 'lookup') await SecretaryAssetFlow.loadChoices(this, session);
        else await SecretaryAssetFlow.apply(this, session, command);
        if (this.current(session)) this.els.status.textContent = '';
        return;
      }
      if (session.assetPlan) {
        this.clearChoices(session);
        await SecretaryAssetFlow.discard(session);
      }
      if (session.rentPlan) {
        this.clearChoices(session);
        await SecretaryRentFlow.discard(session);
      }
      if (!this.current(session)) return;
      session.controller = new AbortController();
      const { text: answer, draft, rentDraft, undoDraft, declarationDraft, guidedDraft } = await API.secretary.chat(messages, session.controller.signal, this.modelContext(session));
      if (!this.current(session)) return;
      modelTurn = true;
      historyReply = answer || historyReply;
      if (!shown) this.addMessage('user', text);
      if (guidedDraft) {
        if (session.assetDraft || session.rentDraft || session.declarationDraft) {
          this.addMessage('assistant', 'Primero revisá o cancelá el plan que está abierto.');
          this.showPendingChoices(session);
        } else SecretaryGuidedFlow.offer(this, session, guidedDraft, text);
      } else if (declarationDraft) {
        if (session.assetDraft || session.rentDraft) {
          this.addMessage('assistant', 'Primero revisá o cancelá el plan que está abierto.');
          this.showPendingChoices(session);
        } else await SecretaryDeclarationFlow.apply(this, session, declarationDraft, text);
      } else if (session.declarationDraft && (draft || rentDraft || undoDraft)) {
        this.addMessage('assistant', 'Primero revisá o cancelá la declaración de alquiler que está abierta.');
      } else if (undoDraft) {
        this.addMessage('assistant', answer);
        if (session.assetDraft || session.rentDraft) {
          this.addMessage('assistant', 'Primero revisá o cancelá el plan que está abierto.');
          this.showPendingChoices(session);
        } else this.startUndo(session, undoDraft.target ? `deshacer ${undoDraft.target}` : 'deshacer');
      } else if (draft) {
        this.addMessage('assistant', answer);
        if (session.rentDraft) await SecretaryRentFlow.cancel(this, session, false);
        await SecretaryAssetFlow.apply(this, session, draft);
      } else if (rentDraft) {
        this.addMessage('assistant', answer);
        if (session.assetDraft) await SecretaryAssetFlow.cancel(this, session);
        await SecretaryRentFlow.start(this, session, rentDraft);
      } else {
        this.addMessage('assistant', answer);
        if (!session.declarationDraft) this.showPendingChoices(session);
      }
      this.els.status.textContent = '';
    } catch (error) {
      if (!this.current(session)) return;
      this.els.input.value = text;
      this.els.status.textContent = error.message;
    } finally {
      if (this.current(session)) {
        if (modelTurn) session.messages = [...messages, { role: 'assistant', content: historyReply.slice(0, 2000) }];
        session.busy = false;
        this.els.input.readOnly = false;
        this.syncControls();
        this.els.input.focus();
      }
    }
  },

  releaseAudio(audio) {
    if (!audio) return;
    clearTimeout(audio.timer);
    if (audio.recorder?.state === 'recording') audio.recorder.stop();
    audio.stream?.getTracks().forEach(track => track.stop());
  },

  async toggleRecording() {
    const session = this.session;
    if (session.busy) return;
    if (session.audio?.recorder?.state === 'recording') {
      this.releaseAudio(session.audio);
      this.syncControls();
      return;
    }
    if (session.audio) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      this.els.status.textContent = 'El micrófono no está disponible en este navegador. Podés escribir tu mensaje.';
      return;
    }
    const audio = { stream: null, recorder: null, chunks: [], timer: null };
    session.audio = audio;
    this.syncControls();
    this.els.status.textContent = 'Esperando permiso para el micrófono…';
    try {
      audio.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!this.current(session)) { this.releaseAudio(audio); return; }
      const mimeType = ['audio/webm', 'audio/mp4', 'audio/ogg'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('Unsupported recording format');
      const recorder = new MediaRecorder(audio.stream, { mimeType });
      audio.recorder = recorder;
      recorder.ondataavailable = event => { if (event.data.size) audio.chunks.push(event.data); };
      recorder.onstop = () => this.transcribe(session, audio);
      recorder.onerror = () => {
        if (this.current(session) && session.audio === audio) {
          session.audio = null;
          this.releaseAudio(audio);
          this.els.status.textContent = 'No pude grabar el audio. Podés volver a intentar o escribir.';
          this.syncControls();
        }
      };
      recorder.start();
      audio.timer = setTimeout(() => this.releaseAudio(audio), 60000);
      this.els.status.textContent = 'Grabando… Tocá el micrófono otra vez para terminar.';
      this.syncControls();
    } catch {
      this.releaseAudio(audio);
      if (!this.current(session)) return;
      session.audio = null;
      this.els.status.textContent = 'No pude usar el micrófono. Revisá el permiso o escribí tu mensaje.';
      this.syncControls();
    }
  },

  async transcribe(session, audio) {
    this.releaseAudio(audio);
    if (!this.current(session) || session.audio !== audio) return;
    session.audio = null;
    session.busy = true;
    this.syncControls();
    this.els.status.textContent = 'Pasando el audio a texto…';
    try {
      const blob = new Blob(audio.chunks, { type: audio.recorder.mimeType.split(';')[0] });
      session.controller = new AbortController();
      const text = blob.size ? await API.secretary.transcribe(blob, session.controller.signal) : '';
      if (!this.current(session)) return;
      const draft = this.els.input.value.trim();
      this.els.input.value = [draft, text].filter(Boolean).join(' ').slice(0, 2000);
      this.els.status.textContent = text ? 'Revisá el texto y tocá Enviar cuando esté bien.' : 'No se entendió el audio. Podés volver a grabar o escribir.';
    } catch (error) {
      if (this.current(session)) this.els.status.textContent = error.message;
    } finally {
      if (this.current(session)) {
        session.busy = false;
        this.syncControls();
        this.els.input.focus();
      }
    }
  }
};
