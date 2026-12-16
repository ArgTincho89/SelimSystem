// A current-month full collection uses the same approved batch for every declaration.
const SecretaryRentFlow = {
  async start(chat, session, draft) {
    await this.discard(session);
    session.rentDraft = { ...draft, accounts: {}, awaiting: 'lookup' };
    chat.addMessage('assistant', '¿Busco los alquileres de este mes que todavía tienen saldo en SelimSystem? Así te muestro qué se registraría.');
    chat.showChoices(session, [
      ['Sí, consultar los alquileres', () => this.load(chat, session)], ['Cancelar', () => this.cancel(chat, session)]
    ]);
  },

  async load(chat, session) {
    const data = await API.rentals.secretaryMonth();
    if (!chat.current(session)) return;
    session.rentDraft.data = data;
    session.rentDraft.accounts = Object.fromEntries(Object.entries(session.rentDraft.accounts)
      .filter(([currency, id]) => data.accounts.some(account => account.currency === currency && account.id === id)));
    if (!data.count) {
      await this.cancel(chat, session, false);
      chat.addMessage('assistant', 'No quedan alquileres con saldo pendiente de este mes.');
      return;
    }
    await this.advance(chat, session);
  },

  async apply(chat, session, change) {
    await this.discard(session);
    Object.assign(session.rentDraft, change);
    await this.advance(chat, session);
  },

  async advance(chat, session) {
    if (!chat.current(session)) return;
    const draft = session.rentDraft;
    const { data } = draft;
    if (!data) return this.start(chat, session, draft);
    const cancel = ['Cancelar', () => this.cancel(chat, session)];
    const buttons = (message, actions) => {
      chat.addMessage('assistant', message);
      chat.showChoices(session, [...actions, cancel]);
    };
    if (!draft.date && !draft.dateToday) {
      draft.awaiting = 'date';
      return buttons('¿En qué fecha los cobraste? Podés decir «hoy» o escribir la fecha en formato día-mes-año.', [
        [`Hoy, ${formatDate(data.today)}`, () => this.apply(chat, session, { dateToday: true })]
      ]);
    }
    if (!draft.method) {
      draft.awaiting = 'method';
      return buttons('¿Los cobraste todos en efectivo o todos por transferencia? Si hubo distintos medios o cheques, hay que separar los cobros.', [
        ...['Efectivo', 'Transferencia'].map(method => [method, () => this.apply(chat, session, { method })])
      ]);
    }
    for (const currency of data.currencies) {
      if (draft.accounts[currency]) continue;
      draft.awaiting = 'account';
      draft.currency = currency;
      const options = data.accounts.filter(account => account.currency === currency);
      return buttons(options.length ? `¿En qué cuenta recibiste los cobros en ${currency}?` : `No hay una cuenta activa en ${currency} para estos cobros.`,
        options.map(account => [account.label, () => this.chooseAccount(chat, session, account)]));
    }
    draft.awaiting = null;
    const input = { period: data.period, date: draft.date || data.today, method: draft.method, accounts: draft.accounts };
    const plan = await API.rentals.secretaryCollectionPreview(input);
    if (!chat.current(session)) return;
    session.rentPlan = plan;
    const detail = plan.details.map(row => {
      const amount = formatearMonedaConCodigo(row.amount, row.currency);
      const mirror = row.mirror ? ` También se registra el gasto del inquilino en ${row.mirror.account}.` : '';
      const iva = row.ivaPercent ? `, IVA ${row.ivaPercent}% incluido` : '';
      return `• ${row.assetName} · ${modalityLabel(row.modality) || 'Alquiler'} · Vence el ${formatDate(row.dueDate)} · ${amount} en ${row.account} · ${row.clasificacion}${iva}.${mirror}`;
    });
    chat.addMessage('assistant', [
      `Voy a registrar el saldo completo de ${plan.groupCount} alquileres del mes ${formatMonthLabel(plan.period)}. Fecha: ${formatDate(plan.date)}. Medio: ${plan.method}.`,
      'Primero te voy a mostrar los bienes. Después guardaré estos cobros agrupados por alquiler, en el orden que ves acá.',
      ...detail,
      '¿Lo confirmás? Podés decir «hacelo», cambiar datos o cancelar.'
    ].join('\n'));
    this.showPlanButtons(chat, session);
  },

  async chooseAccount(chat, session, account) {
    await this.apply(chat, session, { accounts: { ...session.rentDraft.accounts, [account.currency]: account.id } });
  },

  async discard(session) {
    const plan = session.rentPlan;
    session.rentPlan = null;
    if (plan) await API.rentals.secretaryDiscardCollection(plan.proposalId);
  },

  async cancel(chat, session, announce = true) {
    await this.discard(session);
    session.rentDraft = null;
    chat.clearChoices(session);
    if (announce && chat.current(session)) chat.addMessage('assistant', 'Cancelé el plan. No registré ningún cobro.');
  },

  async edit(chat, session) {
    await this.discard(session);
    session.rentDraft.awaiting = 'change';
    chat.addMessage('assistant', '¿Querés cambiar la fecha, el medio de cobro o las cuentas?');
    chat.showChoices(session, [
      ['Fecha', () => this.apply(chat, session, { date: null, dateToday: false })],
      ['Medio', () => this.apply(chat, session, { method: null })],
      ['Cuentas', () => this.apply(chat, session, { accounts: {} })],
      ['Cancelar', () => this.cancel(chat, session)]
    ]);
  },

  showPlanButtons(chat, session) {
    chat.showChoices(session, [
      ['Sí, registrar todos estos cobros', () => this.execute(chat, session)],
      ['Cambiar datos', () => this.edit(chat, session)],
      ['Cancelar', () => this.cancel(chat, session)]
    ]);
  },

  command(session, text) {
    const draft = session.rentDraft;
    if (!draft) return null;
    const word = SecretaryChat.normalize(text);
    if (/^(no|cancelar|cancela|cancelalo|no lo hagas|olvidate|dejalo)$/.test(word)) return 'cancel';
    if (draft.awaiting === 'lookup' && /^(si|busca|consulta|si[, ]+(?:busca|consulta)(?: los alquileres)?)$/.test(word)) return 'lookup';
    if (session.rentPlan && /^(?:si|(?:si[, ]+)?(?:hacelo|hazlo|confirmo|confirmado|dale|registralos|registra todos(?: estos cobros)?))$/.test(word)) return 'confirm';
    if (/\b(?:cambi[aá]|modifica|corrige)\b/.test(word)) return 'edit';
    if (draft.awaiting === 'change') {
      if (word === 'fecha') return { date: null, dateToday: false };
      if (word === 'medio') return { method: null };
      if (/^cuentas?$/.test(word)) return { accounts: {} };
    }
    if (draft.awaiting === 'date' || session.rentPlan) {
      if (word === 'hoy') return { date: null, dateToday: true };
      const dmy = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(word);
      if (dmy) return { date: `${dmy[3]}-${dmy[2]}-${dmy[1]}`, dateToday: false };
      if (/^\d{4}-\d{2}-\d{2}$/.test(word)) return { date: word, dateToday: false };
    }
    if (draft.awaiting === 'method' || session.rentPlan) {
      if (/^(?:en )?efectivo$/.test(word)) return { method: 'Efectivo' };
      if (/^(?:por )?transferencia$/.test(word)) return { method: 'Transferencia' };
    }
    if (draft.awaiting === 'account') {
      const item = SecretaryChat.matchChoice(draft.data.accounts.filter(account => account.currency === draft.currency), text);
      if (item) return { accounts: { ...draft.accounts, [item.currency]: item.id } };
    }
    return null;
  },

  async execute(chat, session) {
    const plan = session.rentPlan;
    if (!plan || !chat.current(session)) return;
    chat.clearChoices(session);
    chat.dock(true);
    try {
      await chat.showAssets(session, 'No pude abrir Bienes. Todavía no registré ningún cobro.');
      if (!chat.current(session)) return;
      for (const id of new Set(plan.details.map(row => row.assetId))) {
        if (!chat.current(session)) return;
        AssistantDrive.focus($$('[data-asset-id]').find(card => card.dataset.assetId === id));
        if (!AssistantDrive.reduced()) await AssistantDrive.sleep(200);
      }
      if (!chat.current(session) || AssistantDrive.path() !== '/assets') throw new Error('Se cerró la vista de Bienes. No guardé el conjunto.');
      const result = await API.rentals.secretaryConfirmCollection(plan.proposalId);
      session.rentPlan = null;
      session.rentDraft = null;
      if (!chat.current(session)) return;
      chat.addMessage('assistant', `Listo, registré ${result.groups.length} cobros de alquiler. En Logs podés ver y deshacer cada cobro por separado.`);
      for (const group of result.groups) {
        chat.rememberRecord(session, 'rentCollection', { id: group.id, name: group.assetName });
        const detail = group.lines.map(line =>
          `${modalityLabel(line.modality) || 'Alquiler'}: ${formatearMonedaConCodigo(line.amount, line.currency)} en ${line.account}`).join('\n');
        chat.addMessage('assistant', `Cobro registrado: ${group.assetName || 'Alquiler'}.\n${detail}`);
        chat.offerUndo(session, { type: 'rental.collection', collectionId: group.id }, group.assetName || 'Alquiler',
          `Deshice el cobro de «${group.assetName || 'Alquiler'}».`);
      }
      if (AssistantDrive.path() === '/assets') await AssetsPage.render();
    } catch (error) {
      if (!chat.current(session)) return;
      chat.addMessage('assistant', error.message);
      if (error.status === 409) {
        session.rentPlan = null;
        chat.showChoices(session, [['Volver a consultar', () => this.load(chat, session)], ['Cancelar', () => this.cancel(chat, session)]]);
      } else this.showPlanButtons(chat, session);
    } finally { if (chat.current(session)) chat.dock(false); }
  }
};
