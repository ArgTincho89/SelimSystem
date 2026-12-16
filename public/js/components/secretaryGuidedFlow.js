const SecretaryGuidedFlow = {
  fields: { asset: 'property', entity: 'person', owner: 'person', account: 'account', obligation: 'obligation' },
  records: { assets: 'property', owners: 'person', accounts: 'account', obligations: 'obligation', categories: 'category', transactions: 'transaction', transfers: 'transfer' },
  referenceNouns: { property: 'bien|inmueble|propiedad|casa', person: 'titular|inquilino|proveedor|persona', account: 'cuenta', obligation: 'obligacion' },

  offer(chat, session, draft, text) {
    const flow = Object.hasOwn(AssistantFlows.byId, draft.id) && AssistantFlows.byId[draft.id];
    if (!flow || flow.hidden) return;
    chat.addMessage('assistant', `Puedo guiarte para ${flow.title.charAt(0).toLowerCase()}${flow.title.slice(1)}. ¿Abro la pantalla y revisamos los datos?`);
    chat.showChoices(session, [
      ['Sí, continuar', () => this.start(chat, session, flow, draft, text)],
      ['Cancelar', () => { session.guidedStart = null; chat.clearChoices(session); }]
    ]);
    session.guidedStart = () => this.start(chat, session, flow, draft, text);
  },

  async start(chat, session, flow, { recordName, facts }, text) {
    session.guidedStart = null;
    session.guidedFacts = facts || {};
    session.guidedReference = recordName;
    chat.clearChoices(session);
    chat.dock(true);
    const preset = {};
    const query = chat.normalize(text);
    const records = session.records || [];
    const named = records.filter(item => item.name && (recordName ? chat.normalize(item.name) === chat.normalize(recordName) :
      query.includes(chat.normalize(item.name))));
    for (const [key, type] of Object.entries(this.fields)) {
      const implicit = !named.length && !recordName && new RegExp(`\\b(?:ese|esa|este|esta|el ultimo|la ultima) (?:${this.referenceNouns[type]})\\b`).test(query);
      const record = named.length === 1 ? named[0] : implicit ? chat.recentRecord(session, type) : null;
      if (record?.type === type) preset[key] = record.id;
    }
    const runner = session.guidedRunner ||= AssistantRunner.create({
      extendedFields: true,
      emit: message => this.render(chat, session, message),
      busy: (active, message) => { if (chat.current(session)) chat.els.status.textContent = active ? message : ''; },
      refreshBar: () => {},
      switchToManual: () => {},
      onSave: entries => this.rememberSaved(chat, session, entries),
      onRead: (values, labels) => {
        if (!chat.current(session)) return;
        for (const [key, type] of Object.entries(this.fields)) {
          if (typeof values[key] === 'string' && values[key] && labels[key]) chat.rememberRecord(session, type, { id: values[key], name: labels[key] });
        }
      },
      onUndo: receipt => {
        if (chat.current(session) && receipt) session.records = session.records.filter(item => !receipt.some(saved => saved.id === item.id && saved.type === item.type));
      }
    });
    await runner.openFlow(flow.id, preset);
  },

  rememberSaved(chat, session, entries) {
    if (!chat.current(session)) return [];
    const created = [];
    for (const entry of entries) {
      const [, collection, path] = entry.url.split('?')[0].split('/');
      const type = collection === 'rentals' && path === 'declarations' ? 'rentalDeclaration' : this.records[collection];
      if (!type) continue;
      if (entry.method === 'DELETE') {
        session.records = session.records.filter(item => item.type !== type || item.id !== decodeURIComponent(path));
      } else if (entry.result?.id) {
        const { id, name, nombre, title } = entry.result;
        const record = { id, name: name || nombre || title || '' };
        chat.rememberRecord(session, type, record);
        if (entry.method === 'POST') created.push({ id, type });
      }
    }
    return created;
  },

  render(chat, session, { type, title, text, why, hint, empty, lines, note, warning, options, multi, lead, stepKey, input }) {
    if (!chat.current(session)) return;
    const runner = session.guidedRunner;
    if (type === 'menu') {
      chat.dock(false);
      if (runner.canUndo() || session.guidedSaved) chat.showChoices(session, [['Deshacer último paso guiado', () => runner.undo()]]);
      else chat.clearChoices(session);
      return;
    }
    if (type === 'done') session.guidedSaved = true;
    const choices = options || [];
    const numbered = choices.map((option, index) => `${index + 1}. ${option.label}`);
    const content = [lead, title, text, why, hint, empty, ...(lines || []), note, warning, ...(multi ? [...numbered, 'Escribí los números separados por comas.'] : [])].filter(Boolean).join('\n');
    if (content) chat.addMessage('assistant', content);
    if (!options) return;
    const suggested = type === 'ask' && (Object.hasOwn(session.guidedFacts || {}, stepKey) ? session.guidedFacts[stepKey] :
      !input && Object.hasOwn(this.fields, stepKey) ? session.guidedReference : null);
    const matched = suggested && !input && !multi ? choices.find(option => [option.value, option.label].some(label => chat.normalize(label) === chat.normalize(suggested))) : null;
    chat.showChoices(session, [
      ...(suggested && input ? [[`Usar «${suggested}»`, () => runner.enterSuggested(stepKey, suggested)]] : []),
      ...(matched ? [[`Usar «${matched.label}»`, () => runner.pick(matched)]] : []),
      ...(!multi ? choices.map(option => [option.label, () => runner.pick(option)]) : []),
      ...(type === 'ask' ? [['Volver un paso', () => runner.undo()], ['Cancelar operación', () => runner.cancel()]] : [])
    ]);
  },

  async command(chat, session, text) {
    const command = chat.normalize(text);
    if (session.guidedRunner?.active()) {
      chat.addMessage('user', text);
      if (/^(cancelar?|cancelalo|no lo hagas)$/.test(command)) {
        if (session.guidedRunner.current()?.kind === 'undo') await session.guidedRunner.input('no');
        else await session.guidedRunner.cancel();
      } else await session.guidedRunner.input(/^si,? confirmo$/.test(command) ? 'confirmo' : text);
      return true;
    }
    if (!session.guidedStart) return false;
    if (/^(si|si,? continua|dale|continuar)$/.test(command)) {
      chat.addMessage('user', text);
      await session.guidedStart();
      return true;
    }
    session.guidedStart = null;
    chat.clearChoices(session);
    if (!/^(no|cancelar?)$/.test(command)) return false;
    chat.addMessage('user', text);
    chat.addMessage('assistant', 'Cancelé la operación guiada.');
    return true;
  }
};
