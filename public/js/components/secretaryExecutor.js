// Runs a confirmed Secretary plan on the real screens, one step at a time, with the guided flows of Ayuda
// (AssistantRunner in plan mode). It pauses when a value is missing, stops at the first failure and reports
// every outcome to the conversation archive. One runner per chat session keeps "Deshacer" working across plans.
const SecretaryExecutor = {
  create(chat, session) {
    const ex = {
      runner: null, waiting: null, pending: null, resolveStep: null, running: false, stopped: false, planId: null,

      event(payload) {
        if (session.conversationId) API.secretary.event(session.conversationId, { planId: ex.planId, ...payload }).catch(() => {});
      },

      // A question the plan needs answered: buttons answer locally, typed text goes to the agent (responder_campo).
      setWaiting(question, type, options, pick) {
        ex.waiting = { question, type, options: options.map(option => option.label), pick, list: options };
        chat.showChoices(session, [...options.map(option => [option.label, () => pick(option)]), ['Cancelar el plan', () => ex.cancel()]]);
      },

      render(message) {
        if (!chat.current(session)) return;
        const { type, title, text, why, hint, empty, lines, note, warning, options, multi, input } = message;
        // Menus only appear outside a plan (e.g. after declining an undo): the Secretary is no longer acting.
        if (type === 'menu') { if (!ex.running) API.actor = null; return; }
        if (message.tone === 'intro') return;
        ex.waiting = null;
        const body = [title, text, hint, why, empty, ...(lines || []), note, warning].filter(Boolean).join('\n');
        if (body) chat.addMessage('assistant', body);
        if (type === 'ask' && options) {
          ex.event({ type: 'step-asked', detail: text });
          if (multi) {
            ex.waiting = { question: text, type: 'multi', options: options.map(option => option.label), list: options };
            chat.showChoices(session, [['Cancelar el plan', () => ex.cancel()]]);
            chat.addMessage('assistant', `Decime cuáles: ${options.map(option => option.label).join(', ')}.`);
          } else {
            ex.setWaiting(text, input || 'choose', options, option => ex.runner.pick(option));
            if (input) ex.waiting.type = input;
          }
        } else if (type === 'ask') {
          ex.waiting = { question: text, type: 'stuck', options: [] };
        } else if (type === 'confirm' && options) {
          ex.setWaiting(title || 'Confirmá', 'confirm', options, option => ex.runner.pick(option));
        }
      },

      runnerFor() {
        session.runner ||= AssistantRunner.create({
          planMode: true, extendedFields: true,
          emit: message => ex.current().render(message),
          busy: (active, message) => { if (chat.current(session)) chat.els.status.textContent = active ? message : ''; },
          refreshBar: () => {}, switchToManual: () => {},
          onFlowEnd: end => ex.current().resolveStep?.(end),
          onUndone: undone => ex.current().undone(undone)
        });
        return session.runner;
      },

      // The runner outlives one plan: messages go to the executor that is active now.
      current() { return session.executor || ex; },

      async run({ planId, steps }) {
        session.executor = ex;
        ex.planId = planId;
        ex.runner = ex.runnerFor();
        ex.running = true;
        API.actor = 'secretary';
        chat.dock(true);
        ex.event({ type: 'plan-started' });
        const done = [];
        let failure = null;
        try {
          for (const [index, step] of steps.entries()) {
            if (ex.stopped || !chat.current(session)) { failure = { status: 'cancelled' }; break; }
            const end = step.action === 'rent.collectMonth' ? await ex.collectMonth(step.data) : await ex.flow(step);
            if (!['saved', 'shown'].includes(end.status)) { failure = { ...end, index }; break; }
            done.push(index + 1);
            ex.event({ type: 'step-done', step: index + 1, detail: end.text || '' });
            if (end.partial) chat.addMessage('assistant', `Ojo: una parte no se guardó (${end.partial}).`);
          }
        } catch (error) {
          failure = { status: 'failed', reason: error.message };
        } finally {
          API.actor = null;
          ex.running = false;
          ex.waiting = null;
          if (chat.current(session)) { chat.clearChoices(session); chat.dock(false); }
        }
        if (!chat.current(session)) return;
        if (failure) {
          const reason = failure.status === 'cancelled' ? 'lo cancelaste' : failure.reason || 'no se pudo completar';
          const saved = done.length ? `Quedaron hechos los pasos ${done.join(', ')}.` : 'No quedó nada guardado.';
          chat.addMessage('assistant', `Me detuve en el paso ${(failure.index ?? done.length) + 1} (${reason}). ${saved}`);
          ex.event({ type: failure.status === 'cancelled' ? 'plan-cancelled' : 'step-failed', step: (failure.index ?? done.length) + 1, detail: reason });
        } else {
          chat.addMessage('assistant', 'Listo, terminé todo lo que acordamos.');
          ex.event({ type: 'plan-done' });
        }
        ex.offerUndo();
        await AssistantDrive.refresh().catch(() => null);
      },

      async flow(step) {
        // The previous case reports its end before the runner releases its lock.
        await AssistantDrive.until(() => !ex.runner.isRunning(), 10000, 'El asistente sigue ocupado.');
        return new Promise(resolve => {
          ex.resolveStep = end => { ex.resolveStep = null; resolve(end); };
          ex.runner.openFlow(step.action, step.data).catch(error => ex.resolveStep?.({ status: 'failed', reason: error.message }));
        });
      },

      // A typed answer the agent turned into a value (responder_campo).
      async answer(value) {
        const waiting = ex.waiting;
        if (!waiting) return;
        ex.waiting = null;
        chat.clearChoices(session);
        const norm = text => AssistantFlows.normalize(text);
        if (waiting.type === 'multi') {
          const picked = String(value).split(/\s*;\s*/).map(part => waiting.list.find(option => norm(option.label) === norm(part)));
          if (picked.length && picked.every(Boolean)) return ex.runner.pickMany(picked.map(option => option.value), picked.map(option => option.label));
          chat.addMessage('assistant', 'No encontré alguna de esas opciones. Decímelo de nuevo, por favor.');
          ex.waiting = waiting;
          return undefined;
        }
        const option = (waiting.list || []).find(item => norm(item.label) === norm(value));
        if (option) return waiting.pick(option);
        return ex.runner.input(String(value));
      },

      async cancel() {
        ex.stopped = true;
        ex.waiting = null;
        chat.clearChoices(session);
        if (ex.pending) { const resolve = ex.pending; ex.pending = null; resolve(null); }
        if (ex.runner?.active()) await ex.runner.cancel();
        else ex.resolveStep?.({ status: 'cancelled' });
      },

      offerUndo() {
        const runner = session.runner;
        if (!runner?.canUndo() || !/^deshacer/.test(runner.undoHint())) return;
        chat.offerAction(session, 'undo', `Deshacer el último paso (${runner.undoHint().replace(/^deshacer /, '')})`, async () => {
          API.actor = 'secretary';
          ex.runner = runner;
          try { await runner.undo(); } finally { if (!runner.active()) API.actor = null; }
        });
      },

      undone({ label }) {
        API.actor = null;
        ex.event({ type: 'undo-done', detail: label });
        ex.offerUndo();
      },

      // Local question with buttons; the agent can also answer it with a typed reply.
      choose(question, options) {
        return new Promise(resolve => {
          ex.pending = resolve;
          chat.addMessage('assistant', question);
          ex.setWaiting(question, 'choose', options, option => { ex.pending = null; ex.waiting = null; chat.clearChoices(session); resolve(option); });
        });
      },

      // "Cobrar todos los alquileres del mes": the existing atomic batch (preview → second confirmation → confirm).
      async collectMonth(data) {
        const month = await API.rentals.secretaryMonth();
        if (!month.count) return { status: 'shown', text: 'No quedan alquileres con saldo pendiente de este mes.' };
        const norm = text => AssistantFlows.normalize(text);
        const wanted = Object.fromEntries(String(data.accounts || '').split(/\s*;\s*/).map(pair => pair.split('=').map(part => part.trim())).filter(pair => pair.length === 2));
        const accounts = {};
        for (const currency of month.currencies) {
          const options = month.accounts.filter(account => account.currency === currency).map(account => ({ value: account.id, label: account.label }));
          const named = options.find(option => wanted[currency] && norm(option.label) === norm(wanted[currency]));
          const picked = named || (options.length === 1 ? options[0] : await ex.choose(`¿En qué cuenta recibiste los cobros en ${currency}?`, options));
          if (!picked) return { status: 'cancelled' };
          accounts[currency] = picked.value;
        }
        const plan = await API.rentals.secretaryCollectionPreview({ period: month.period, date: data.date, method: data.method, accounts });
        const lines = plan.details.map(row => `• ${row.assetName} · ${modalityLabel(row.modality) || 'Alquiler'} · ${formatearMonedaConCodigo(row.amount, row.currency)} en ${row.account}${row.mirror ? ` (también el gasto del inquilino en ${row.mirror.account})` : ''}`);
        chat.addMessage('assistant', [`Estos son los ${plan.groupCount} alquileres de ${formatMonthLabel(plan.period)} que voy a registrar el ${formatDate(plan.date)} (${plan.method}):`, ...lines].join('\n'));
        const answer = await ex.choose('¿Los registro?', [{ value: 'yes', label: 'Sí, registrar estos cobros' }, { value: 'no', label: 'No, cancelar' }]);
        if (answer?.value !== 'yes') {
          await API.rentals.secretaryDiscardCollection(plan.proposalId).catch(() => null);
          return { status: 'cancelled' };
        }
        await chat.showAssets(session, 'No pude abrir Bienes. Todavía no registré ningún cobro.');
        const result = await API.rentals.secretaryConfirmCollection(plan.proposalId);
        for (const group of result.groups) {
          chat.addMessage('assistant', `Cobro registrado: ${group.assetName || 'Alquiler'}. ${group.lines.map(line => `${modalityLabel(line.modality) || 'Alquiler'} ${formatearMonedaConCodigo(line.amount, line.currency)} en ${line.account}`).join(' · ')}`);
          chat.offerAction(session, null, `Deshacer cobro de «${group.assetName || 'Alquiler'}»`, () => UndoDialog.open({ type: 'rental.collection', collectionId: group.id }, {
            fromSecretary: true, onDone: () => { chat.addMessage('assistant', `Deshice el cobro de «${group.assetName || 'Alquiler'}».`); ex.event({ type: 'undo-done', detail: group.assetName }); }
          }));
        }
        if (AssistantDrive.path() === '/assets') await AssetsPage.render();
        return { status: 'saved', text: `Registré ${result.groups.length} cobros de alquiler.` };
      }
    };
    return ex;
  }
};
