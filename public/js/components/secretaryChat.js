// Chat window of the Secretario virtual. Every message goes to the agent on the server, which keeps the whole
// conversation; the window only renders replies, plans and buttons, and hands confirmed plans to SecretaryExecutor.
const SecretaryChat = {
  ROBOT: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="13" rx="4"/><path d="M12 7V3M9 16h6M2 11v4m20-4v4"/><circle cx="9" cy="12" r=".8"/><circle cx="15" cy="12" r=".8"/></svg>',
  MIC: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6"/></svg>',
  STOP: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  root: null,
  session: null,

  open() {
    if (App.user?.secretaryEnabled !== true) return;
    if (this.session?.userId === App.user.id) { this.restore(); return; }
    this.close(false);
    HelpAssistant.minimize();
    this.session = { userId: App.user.id, conversationId: null, busy: false, audio: null, voice: false, plan: null, executor: null, runner: null, actions: {} };
    const size = HelpAssistant.loadSize();
    const title = create('strong', { textContent: 'Secretario virtual' });
    const report = create('button', { className: 'help-icon-btn', type: 'button', 'aria-label': 'Avisar que algo salió mal', title: 'Esto salió mal', textContent: '⚑', onClick: () => this.feedback() });
    const minimize = create('button', { className: 'help-icon-btn', type: 'button', 'aria-label': 'Minimizar Secretario virtual', title: 'Minimizar', textContent: '—', onClick: () => this.minimize() });
    const close = create('button', { className: 'help-icon-btn', type: 'button', 'aria-label': 'Cerrar Secretario virtual', textContent: '✕', onClick: () => this.close() });
    const header = create('div', { className: 'help-header' }, [
      create('span', { innerHTML: this.ROBOT }), create('div', { className: 'help-header-title' }, [title]),
      create('div', { className: 'help-header-actions' }, [report, minimize, close])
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
    on(input, 'input', () => { if (!input.value.trim()) this.session.voice = false; });
    on(this.root, 'keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
    });
    // Minimizing keeps the conversation, the pending plan and a running execution; the bubble brings the window back.
    this.bubble = create('button', {
      className: 'help-bubble secretary-bubble', type: 'button', hidden: true, 'aria-label': 'Abrir Secretario virtual (conversación minimizada)',
      onClick: () => this.restore()
    }, [create('span', { className: 'help-bubble-icon', innerHTML: this.ROBOT }), create('span', { textContent: 'Secretario' })]);
    document.body.appendChild(this.root);
    document.body.appendChild(this.bubble);
    this.addMessage('assistant', 'Hola, Eduardo. Decime qué necesitás hacer en SelimSystem, con tus palabras. Antes de hacer cualquier cambio te muestro el plan y espero tu confirmación. Podés escribir o tocar el micrófono. OpenAI procesa los mensajes y el audio: no incluyas contraseñas ni números de cuenta.');
    input.focus();
  },

  close(focus = true) {
    if (!this.session) return;
    const session = this.session;
    session.controller?.abort();
    this.releaseAudio(session.audio);
    if (session.executor?.running) session.executor.cancel();
    API.actor = null;
    this.dock(false);
    this.root?.remove();
    this.bubble?.remove();
    this.root = null;
    this.bubble = null;
    this.session = null;
    this.els = null;
    if (focus) $('#navbar [data-action="secretary"]')?.focus();
  },

  minimize() {
    if (!this.root || this.root.hidden) return;
    this.root.hidden = true;
    this.dock(false);
    this.bubble.hidden = false;
    this.bubble.focus();
  },

  restore() {
    if (!this.root) return;
    if (this.root.hidden && this.session?.executor?.running) this.dock(true);
    this.root.hidden = false;
    this.bubble.hidden = true;
    this.els.input.focus();
  },

  current(session) {
    return this.session === session && App.user?.id === session.userId;
  },

  clearChoices(session) {
    session.choices?.remove();
    session.choices = null;
  },

  showChoices(session, actions) {
    this.clearChoices(session);
    if (this.root?.hidden) this.restore(); // a question needs Eduardo: bring the window back
    const card = create('div', { className: 'help-options', role: 'group', 'aria-label': 'Opciones del Secretario virtual' });
    for (const [label, run] of actions) {
      card.appendChild(create('button', { className: 'btn btn-secondary', type: 'button', textContent: label, onClick: async () => {
        if (!this.current(session) || session.choices !== card || session.busy || session.audio) return;
        this.clearChoices(session);
        try { await run(); }
        catch (error) { if (this.current(session)) this.addMessage('assistant', error.message); }
      } }));
    }
    session.choices = card;
    this.els.messages.appendChild(card);
    this.els.messages.scrollTop = this.els.messages.scrollHeight;
  },

  // A button that stays in the conversation (e.g. "Deshacer"). With a key, a newer one replaces the older.
  offerAction(session, key, label, run) {
    if (key) session.actions[key]?.remove();
    const button = create('button', { className: 'btn btn-secondary', type: 'button', textContent: label, onClick: async () => {
      if (!this.current(session) || session.busy) return;
      button.remove();
      try { await run(); } catch (error) { if (this.current(session)) this.addMessage('assistant', error.message); }
    } });
    if (key) session.actions[key] = button;
    this.els.messages.appendChild(button);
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

  // The plan Eduardo confirms: the server rendered these lines from the validated steps.
  showPlan(session, plan) {
    session.plan = plan;
    this.addMessage('assistant', ['Esto es lo que voy a hacer:', ...plan.lines, '¿Lo hago?'].join('\n'));
    this.showChoices(session, [
      ['Sí, hacelo', () => this.confirmPlan(session, plan)],
      ['Cambiar algo', () => { this.addMessage('assistant', 'Decime qué cambio.'); this.els.input.focus(); }],
      ['Cancelar', () => this.cancelPlan(session)]
    ]);
  },

  async confirmPlan(session, plan) {
    if (session.plan !== plan) return;
    session.plan = null;
    const run = await API.secretary.confirmPlan(session.conversationId, plan.id);
    if (this.current(session)) await this.execute(session, run);
  },

  cancelPlan(session) {
    const plan = session.plan;
    session.plan = null;
    if (plan) API.secretary.event(session.conversationId, { type: 'plan-cancelled', planId: plan.id, detail: 'botón Cancelar' }).catch(() => {});
    this.addMessage('assistant', 'Listo, no hice nada. ¿Necesitás otra cosa?');
  },

  async execute(session, run) {
    const executor = SecretaryExecutor.create(this, session);
    await executor.run(run);
  },

  waitingField(session) {
    const waiting = session.executor?.running ? session.executor.waiting : null;
    return waiting ? { question: waiting.question, type: waiting.type, options: waiting.options } : null;
  },

  async send() {
    const session = this.session;
    const text = this.els.input.value.trim();
    if (!text || session.busy || session.audio) return;
    const source = session.voice ? 'voice' : 'text';
    const waitingField = this.waitingField(session);
    session.busy = true;
    session.voice = false;
    this.els.input.value = '';
    this.els.input.readOnly = true;
    this.els.status.textContent = 'Pensando…';
    this.addMessage('user', text);
    this.syncControls();
    let reply = null;
    try {
      session.controller = new AbortController();
      reply = await API.secretary.chat({
        conversationId: session.conversationId, text, source,
        state: { screen: AssistantDrive.path(), waitingField }
      }, session.controller.signal);
    } catch (error) {
      if (!this.current(session)) return;
      if (error.conversationId) session.conversationId = error.conversationId;
      this.els.input.value = text;
      this.els.status.textContent = error.message;
    } finally {
      if (this.current(session)) {
        session.busy = false;
        this.els.input.readOnly = false;
        this.syncControls();
        this.els.input.focus();
      }
    }
    if (!reply || !this.current(session)) return;
    this.els.status.textContent = '';
    session.conversationId = reply.conversationId;
    if (reply.text) this.addMessage('assistant', reply.text);
    if (reply.cancel) {
      session.plan = null;
      this.clearChoices(session);
      if (session.executor?.running) await session.executor.cancel();
    }
    if (reply.plan) this.showPlan(session, reply.plan);
    if (reply.field !== undefined && session.executor?.running) await session.executor.answer(reply.field);
    if (reply.run) {
      session.plan = null;
      this.clearChoices(session);
      await this.execute(session, reply.run);
    }
  },

  feedback() {
    const session = this.session;
    if (!session) return;
    if (!session.conversationId) { this.addMessage('assistant', 'Todavía no hay una conversación para revisar.'); return; }
    const note = create('textarea', { className: 'form-control', rows: 2, maxlength: 1000, 'aria-label': 'Qué salió mal', placeholder: 'Contá brevemente qué salió mal (opcional)' });
    const box = create('div', { className: 'help-options secretary-feedback' }, [note]);
    const finish = message => { box.remove(); this.addMessage('assistant', message); };
    box.appendChild(create('button', { className: 'btn btn-primary', type: 'button', textContent: 'Enviar aviso', onClick: async () => {
      try { await API.secretary.feedback(session.conversationId, note.value.trim()); finish('Gracias, quedó anotado para revisarlo.'); }
      catch (error) { finish(error.message); }
    } }));
    box.appendChild(create('button', { className: 'btn btn-secondary', type: 'button', textContent: 'Cancelar', onClick: () => box.remove() }));
    this.els.messages.appendChild(box);
    this.els.messages.scrollTop = this.els.messages.scrollHeight;
    note.focus();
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
      if (text) session.voice = true;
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
