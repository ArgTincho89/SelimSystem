// Conversation engine of the action assistant. It walks the catalog (AssistantFlows), drives the screens through
// AssistantDrive and keeps ONE history of everything that happened, so "Deshacer última acción" can always go one
// step back, until the start of the conversation:
//   menu    — the person opened a topic          → undo goes back to the previous menu and screen
//   flow    — the person started a case          → undo closes its windows and goes back to the menu
//   answer  — the person answered a question     → undo rebuilds the screen with the previous answers and asks again
//   commit  — the assistant saved something      → undo calls the inverse endpoints (after a confirmation) and
//                                                  leaves the form as it was before saving
// Nothing is saved without an explicit "Sí, guardar", and nothing is undone without an explicit "Sí, deshacer".
const AssistantRunner = (() => {
  const D = AssistantDrive;
  const F = AssistantFlows;
  const YES = ['si', 'sí', 'dale', 'ok', 'okay', 'guardar', 'si guardar', 'confirmo', 'confirmar', 'de acuerdo', 'listo'];
  const NO = ['no', 'cancelar', 'mejor no'];
  const UNDO_WORDS = ['deshacer', 'deshace', 'deshacé', 'volver atras', 'atras', 'atrás'];
  const MENU_WORDS = ['menu', 'menú', 'menu principal', 'inicio', 'empezar de nuevo'];
  const WELCOME = '¡Hola! Soy tu asistente. Te pregunto lo necesario de a una cosa y lo voy haciendo en la pantalla mientras respondés. Antes de guardar te explico lo que voy a hacer y te pido que confirmes. Si algo sale mal, tocá «Deshacer última acción».';

  function parseMoney(text) {
    let value = String(text).replace(/[^\d.,-]/g, '');
    if (!value) return null;
    if (value.includes(',')) value = value.replace(/\./g, '').replace(',', '.');
    else if ((value.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(value)) value = value.replace(/\./g, '');
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
  }

  function parseDate(text) {
    const value = F.normalize(text);
    const { today, shift } = F.helpers;
    if (value === 'hoy') return today();
    if (value === 'ayer') return shift(today(), { days: -1 });
    if (value === 'anteayer') return shift(today(), { days: -2 });
    if (value === 'manana') return shift(today(), { days: 1 });
    let match = /^(\d{4})[-/ ](\d{1,2})[-/ ](\d{1,2})$/.exec(value);
    if (match) return valid(match[1], match[2], match[3]);
    match = /^(\d{1,2})[-/ ](\d{1,2})(?:[-/ ](\d{2,4}))?$/.exec(value);
    if (match) {
      const year = match[3] ? (match[3].length === 2 ? `20${match[3]}` : match[3]) : today().slice(0, 4);
      return valid(year, match[2], match[1]);
    }
    return null;
    function valid(y, m, d) {
      const date = new Date(Number(y), Number(m) - 1, Number(d));
      if (date.getMonth() !== Number(m) - 1 || date.getDate() !== Number(d)) return null;
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const resolve = (value, ctx) => (typeof value === 'function' ? value(ctx) : value);

  function create(ui) {
    const st = { entries: [], ctx: null, current: null, menuId: 'root', running: false, pendingUndo: null };

    const emit = message => ui.emit(message);
    const say = text => emit({ type: 'text', text });

    async function guarded(work, busyText) {
      if (st.running) return;
      st.running = true;
      ui.busy(true, busyText || 'Un momento…');
      try {
        await work();
      } catch (error) {
        const text = error && error.message ? error.message : 'Algo no funcionó.';
        emit({ type: 'error', text });
        // A Secretary plan never waits on a broken case: it is closed and reported as failed.
        if (ui.planMode && st.ctx) {
          const flowId = st.ctx.flow.id;
          await cancelFlow(false).catch(() => null);
          st.current = null;
          ui.onFlowEnd?.({ status: 'failed', flowId, reason: text });
        } else reprompt();
      } finally {
        st.running = false;
        ui.busy(false);
        ui.refreshBar();
      }
    }

    // ───── Menus ─────

    function menuOptions(id) {
      const menu = F.MENUS[id];
      if (id === 'root') return menu.options.map((option, index) => ({ ...option, key: String(index + 1) }));
      // An entry is a flow id, or { menu, label, hint } to open a sub-menu (e.g. "Eliminar algo").
      return menu.flows.map(entry => (typeof entry === 'string' ? F.byId[entry] : entry)).filter(Boolean).map((item, index) => (item.menu
        ? { key: String(index + 1), label: item.label, hint: item.hint, menu: item.menu, route: item.route }
        : { key: String(index + 1), label: item.title, hint: item.hint, flow: item.id }));
    }

    function showMenu(id, lead) {
      st.menuId = id;
      const menu = F.MENUS[id];
      const options = menuOptions(id);
      st.current = { kind: 'menu', id, options };
      emit({ type: 'menu', menuId: id, title: lead || menu.title, text: menu.text, options, root: id === 'root' });
    }

    async function openMenu(option) {
      st.entries.push({ kind: 'menu', id: option.menu, prevRoute: D.path(), prevMenu: st.menuId, label: option.label });
      if (option.route) await D.go(option.route);
      showMenu(option.menu);
    }

    // ───── Flows ─────

    function newCtx(flow, preset) {
      return { flow, a: {}, labels: {}, questions: {}, cache: {}, preset: { ...(preset || {}) }, extendedFields: ui.extendedFields === true };
    }

    function nextStep(ctx) {
      const steps = ctx.flow.steps(ctx) || [];
      return steps.find(step => !(step.key in ctx.a) && (!step.when || step.when(ctx))) || null;
    }

    function progress(ctx) {
      const steps = (ctx.flow.steps(ctx) || []).filter(step => !step.when || step.when(ctx));
      const done = steps.filter(step => step.key in ctx.a).length;
      return { index: Math.min(done + 1, steps.length), total: steps.length };
    }

    async function startFlow(id, preset) {
      const flow = F.byId[id];
      if (!flow) return;
      st.entries.push({ kind: 'flow', id, preset: preset || {}, prevRoute: D.path(), prevMenu: st.menuId, label: flow.title });
      st.ctx = newCtx(flow, preset);
      if (flow.intro) emit({ type: 'text', text: flow.intro, tone: 'intro', title: flow.title });
      ui.busy(true, 'Abriendo la pantalla…');
      await flow.start(st.ctx);
      await advance();
    }

    // An option given by its value or by its visible label (the Secretary plans with names). One match only.
    function findOption(options, wanted) {
      const exact = options.find(item => item.value === wanted);
      if (exact) return exact;
      const needle = F.normalize(wanted);
      const hits = needle ? options.filter(item => F.normalize(item.label) === needle || F.normalize(item.value) === needle) : [];
      return hits.length === 1 ? hits[0] : null;
    }

    // Turns a preset into the value the step expects, validated like a typed answer. Null when it does not fit.
    function presetValue(step, options, value) {
      if (step.type === 'choose') {
        const option = findOption(options, value);
        return option ? { value: option.value, label: option.label } : null;
      }
      if (step.type === 'multi') {
        const wanted = Array.isArray(value) ? value : String(value).split(/\s*;\s*/).filter(Boolean);
        if (!options.length) return wanted.length ? { value: wanted, label: wanted.join(', ') } : null;
        const picked = wanted.map(item => findOption(options, item));
        return wanted.length && picked.every(Boolean) ? { value: picked.map(item => item.value), label: picked.map(item => item.label).join(', ') } : null;
      }
      const option = options.find(item => item.value === value);
      let parsed = value;
      if (typeof value === 'string' && step.type === 'money') parsed = parseMoney(value);
      if (typeof value === 'string' && step.type === 'date') parsed = parseDate(value);
      if (typeof value === 'string' && step.type === 'number') parsed = Number(value.replace(',', '.'));
      if (validate(step, parsed)) return null;
      return { value: parsed, label: option ? option.label : formatValue(step, parsed) };
    }

    // Uses the data a case was started with (the alert the person picked, or the values of a confirmed Secretary
    // plan), if it is still valid. A value that does not fit is not guessed: the step is asked, with a hint.
    async function applyPresets(ctx, quiet) {
      for (;;) {
        const step = nextStep(ctx);
        if (!step || !(step.key in ctx.preset)) return;
        const raw = ctx.preset[step.key];
        delete ctx.preset[step.key];
        if (raw == null) continue;
        const options = step.options ? (await step.options(ctx)) || [] : [];
        const fit = presetValue(step, options, raw);
        if (!fit) {
          ctx.unmatched = { ...(ctx.unmatched || {}), [step.key]: Array.isArray(raw) ? raw.join(', ') : String(raw) };
          continue;
        }
        const value = fit.value;
        ctx.a[step.key] = value;
        ctx.labels[step.key] = step.label ? step.label(value, ctx) : fit.label;
        ctx.questions[step.key] = resolve(step.ask, ctx);
        ctx.presetKeys = [...(ctx.presetKeys || []), step.key];
        await step.apply(ctx, value);
        if (!quiet) say(`${resolve(step.ask, ctx)} → ${ctx.labels[step.key]}`);
      }
    }

    async function advance() {
      const ctx = st.ctx;
      await applyPresets(ctx, false);
      const step = nextStep(ctx);
      if (!step) return finish();
      return ask(step);
    }

    async function ask(step) {
      const ctx = st.ctx;
      ui.busy(true, 'Buscando las opciones…');
      const raw = step.options ? (await step.options(ctx)) || [] : [];
      const choice = step.type === 'choose' || step.type === 'multi';
      const question = resolve(step.ask, ctx);
      ctx.questions[step.key] = question;
      if (choice && !raw.length) {
        st.current = { kind: 'stuck', step };
        emit({ type: 'ask', text: question, why: resolve(step.why, ctx), options: [], empty: resolve(step.empty, ctx) || 'No encontré opciones para esto.', progress: progress(ctx) });
        return;
      }
      const options = raw.map((option, index) => ({ ...option, key: String(index + 1) }));
      const missed = ctx.unmatched && ctx.unmatched[step.key];
      if (step.optional) options.push({ key: String(options.length + 1), value: null, label: step.skipLabel || 'Dejar vacío', skip: true });
      st.current = { kind: 'step', step, options };
      emit({
        type: 'ask', stepKey: step.key, text: question, why: resolve(step.why, ctx), options, multi: step.type === 'multi',
        hint: missed ? `No pude usar «${missed}» para este dato.` : undefined,
        input: choice ? null : step.type, progress: progress(ctx), flowTitle: ctx.flow.title
      });
    }

    async function finish() {
      const ctx = st.ctx;
      const flow = ctx.flow;
      if (flow.kind === 'show') {
        ui.onRead?.(ctx.a, ctx.labels);
        emit({ type: 'done', text: flow.success(ctx) });
        st.ctx = null;
        if (ui.planMode) { st.current = null; ui.onFlowEnd?.({ status: 'shown', flowId: flow.id, text: flow.success(ctx) }); return; }
        showMenu(F.MENUS[flow.group] ? flow.group : 'root', '¿Algo más?');
        return;
      }
      if (flow.kind === 'route') {
        const target = flow.route(ctx);
        st.ctx = null;
        if (target && target.flow) return startFlow(target.flow, target.preset);
        emit({ type: 'done', text: (target && target.text) || 'Listo.' });
        showMenu('root', '¿Algo más?');
        return;
      }
      // A confirmed Secretary plan already showed these exact values: it saves without asking again, unless the
      // person had to answer something live during this case.
      if (ui.planMode && !ctx.live) return commit();
      showSummary();
    }

    function showSummary(lead) {
      const ctx = st.ctx;
      const flow = ctx.flow;
      const summary = flow.summary(ctx);
      const options = [
        { key: '1', label: flow.saveLabel || 'Sí, guardar', action: 'save', primary: true },
        { key: '2', label: 'No, quiero cambiar algo', action: 'change' },
        { key: '3', label: 'Cancelar todo', action: 'cancel' }
      ];
      st.current = { kind: 'confirm', options };
      emit({ type: 'confirm', lead, title: summary.title, lines: summary.lines.filter(Boolean), note: summary.note, warning: flow.final ? flow.finalNote : '', options });
    }

    async function commit() {
      const ctx = st.ctx;
      const flow = ctx.flow;
      ui.busy(true, flow.busyLabel || 'Guardando…');
      if (flow.beforeCommit) await flow.beforeCommit(ctx);
      const session = AssistantRecorder.start();
      const dialogs = D.captureDialogs();
      let result = {};
      let thrown = null;
      try {
        result = (await flow.commit(ctx)) || {};
        await D.until(() => {
          const failed = session.entries.find(entry => entry.done && entry.error);
          if (failed || dialogs.captured.length) return true;
          if (result.dialog && result.dialog.isConnected && D.errorText(result.dialog) && !session.entries.some(entry => !entry.done)) return true;
          if (result.dialog) return !result.dialog.isConnected;
          return session.entries.some(entry => entry.done && !entry.error);
        }, 25000, 'La app tardó demasiado en guardar.');
      } catch (error) {
        thrown = error;
      }
      await AssistantRecorder.settle(session);
      AssistantRecorder.stop(session);
      dialogs.restore();
      const failed = session.entries.find(entry => entry.error);
      const saved = session.entries.filter(entry => entry.done && !entry.error);
      const stillOpen = result.dialog && result.dialog.isConnected && !result.stays;
      if (!saved.length || (stillOpen && !saved.length) || (failed && !saved.length)) {
        const reason = (failed && failed.error && failed.error.message) || dialogs.captured.join(' ') || D.errorText(result.dialog) || (thrown && thrown.message) || 'La app no guardó los datos.';
        emit({ type: 'error', text: `${flow.failLabel || 'No se pudo guardar'}: ${reason}` });
        if (ui.planMode) {
          await cancelFlow(false);
          ui.onFlowEnd?.({ status: 'failed', flowId: flow.id, reason });
          return;
        }
        showSummary('Podés corregir el dato con «Deshacer última acción» o intentar de nuevo.');
        return;
      }
      const reasonText = `${AssistantInverse.REASON}: ${flow.title}`;
      const plan = buildPlan(flow, ctx, session.entries, reasonText);
      const final = Boolean(flow.final || plan.final);
      const receipt = ui.onSave?.(saved);
      st.entries.push({ kind: 'commit', id: flow.id, plan, final, label: flow.title, finalNote: flow.finalNote || '', receipt });
      D.clearFocus();
      const tail = final
        ? (flow.finalNote || 'Esta acción no se puede deshacer automáticamente.')
        : ui.planMode ? '' : 'Si fue un error, tocá «Deshacer última acción» y lo deshago.';
      emit({ type: 'done', text: `${flow.success(ctx, saved)} ${tail}`, saved: true });
      if (failed) emit({ type: 'error', text: `Ojo: una parte no se guardó (${failed.error.message}).` });
      st.ctx = null;
      if (ui.planMode) {
        st.current = null;
        ui.onFlowEnd?.({ status: 'saved', flowId: flow.id, text: flow.success(ctx, saved), partial: failed ? failed.error.message : null });
        return;
      }
      showMenu(F.MENUS[flow.group] ? flow.group : 'root', '¿Algo más?');
    }

    function buildPlan(flow, ctx, entries, reason) {
      const done = entries.filter(entry => entry.done && !entry.error);
      const steps = [];
      let final = false;
      done.forEach(entry => {
        let inverse = flow.inverse ? flow.inverse(entry, ctx) : undefined;
        if (inverse === undefined) inverse = AssistantInverse.of(entry, done, reason);
        if (!inverse) final = true;
        else if (!inverse.benign) steps.push(inverse);
      });
      return { steps: steps.reverse(), final };
    }

    async function cancelFlow(showMenuAfter = true) {
      const index = lastFlowIndex();
      if (index < 0) return;
      const entry = st.entries[index];
      st.entries.splice(index);
      st.ctx = null;
      D.closeAll();
      D.clearFocus();
      await D.go(entry.prevRoute || '/home').catch(() => null);
      if (showMenuAfter) {
        say('Cancelé lo que estábamos haciendo. No se guardó nada.');
        if (ui.planMode) { st.current = null; ui.onFlowEnd?.({ status: 'cancelled', flowId: entry.id }); return; }
        showMenu(entry.prevMenu || 'root');
      }
    }

    function lastFlowIndex() {
      for (let index = st.entries.length - 1; index >= 0; index -= 1) {
        if (st.entries[index].kind === 'flow') return index;
        if (st.entries[index].kind === 'commit' || st.entries[index].kind === 'menu') return -1;
      }
      return -1;
    }

    // Rebuilds the open case from scratch with the answers still in the history: closes its windows, opens them
    // again and refills every field, so the screen always matches the conversation.
    async function rebuild() {
      let index = -1;
      for (let i = st.entries.length - 1; i >= 0; i -= 1) {
        if (st.entries[i].kind === 'flow') { index = i; break; }
        if (st.entries[i].kind !== 'answer') break;
      }
      if (index < 0) { st.ctx = null; return false; }
      const entry = st.entries[index];
      const flow = F.byId[entry.id];
      const ctx = newCtx(flow, entry.preset);
      st.ctx = ctx;
      ui.busy(true, 'Volviendo a armar la pantalla…');
      D.closeAll();
      await flow.start(ctx);
      const answers = st.entries.slice(index + 1);
      for (let i = 0; i < answers.length; i += 1) {
        await applyPresets(ctx, true);
        const answer = answers[i];
        const step = nextStep(ctx);
        if (!step || step.key !== answer.key) { st.entries.splice(index + 1 + i); break; }
        ctx.a[step.key] = answer.value;
        ctx.labels[step.key] = answer.label;
        ctx.questions[step.key] = resolve(step.ask, ctx);
        try {
          await step.apply(ctx, answer.value);
        } catch (error) {
          st.entries.splice(index + 1 + i);
          delete ctx.a[step.key];
          emit({ type: 'error', text: `No pude volver a cargar «${answer.label}»: ${error.message}` });
          break;
        }
      }
      return true;
    }

    // ───── Answers ─────

    async function answer(value, label) {
      const ctx = st.ctx;
      const { step } = st.current;
      const shown = step.label ? step.label(value, ctx) : (step.type === 'money' && value !== null ? formatValue(step, value) : label);
      st.entries.push({ kind: 'answer', key: step.key, value, label: shown });
      ctx.live = true;
      ctx.a[step.key] = value;
      ctx.labels[step.key] = shown;
      ui.busy(true, 'Lo completo en la pantalla…');
      try {
        await step.apply(ctx, value);
      } catch (error) {
        st.entries.pop();
        delete ctx.a[step.key];
        delete ctx.labels[step.key];
        emit({ type: 'error', text: error.message || 'No pude completar ese dato.' });
        return ask(step);
      }
      return advance();
    }

    function validate(step, value) {
      if (value === null || value === undefined || value === '') return step.optional ? null : 'Necesito este dato para seguir.';
      // `signed` money steps (an opening balance) also take zero and negative amounts.
      if (step.type === 'money' && step.signed && !Number.isFinite(Number(value))) return 'Escribí un importe, por ejemplo 150000, 150.000,50 o -2.500.';
      if (step.type === 'money' && !step.signed && !(Number(value) > 0)) return 'Escribí un importe mayor a cero, por ejemplo 150000 o 150.000,50.';
      if (step.type === 'number') {
        const number = Number(value);
        if (!Number.isFinite(number) || (!step.decimals && !Number.isInteger(number))) return 'Escribí solo un número.';
        if (step.min !== undefined && number < step.min) return `El número tiene que ser ${step.min} o más.`;
        if (step.max !== undefined && number > step.max) return `El número tiene que ser ${step.max} o menos.`;
      }
      return null;
    }

    function formatValue(step, value) {
      if (value === null) return step.skipLabel || 'Dejar vacío';
      if (step.type === 'money') return F.helpers.money(value, (step.currency && step.currency(st.ctx)) || 'ARS');
      if (step.type === 'date') return F.helpers.day(value);
      return String(value);
    }

    // ───── Undo ─────

    function describeLast() {
      const last = st.entries[st.entries.length - 1];
      if (!last) return '';
      if (last.kind === 'menu') return `volver antes de «${last.label}»`;
      if (last.kind === 'flow') return `salir de «${last.label}»`;
      if (last.kind === 'answer') return `cambiar «${last.label}»`;
      if (last.kind === 'commit') return last.final ? `«${last.label}» no se puede deshacer` : `deshacer «${last.label}»`;
      return '';
    }

    function askUndo(last) {
      const what = last.plan.steps.map(step => step.label).filter((label, index, all) => all.indexOf(label) === index).join(' y ');
      st.pendingUndo = last;
      const options = [{ key: '1', label: 'Sí, deshacer', action: 'undo-yes', primary: true }, { key: '2', label: 'No, dejarlo como está', action: 'undo-no' }];
      st.current = { kind: 'undo', options };
      emit({ type: 'confirm', title: '¿Lo deshago?', lines: [`Voy a ${what || 'deshacer lo guardado'} («${last.label}»).`], note: 'Después vas a ver el formulario como estaba antes de guardar.', options, undo: true });
    }

    async function runUndo() {
      const last = st.pendingUndo;
      st.pendingUndo = null;
      ui.busy(true, 'Deshaciendo…');
      try {
        await AssistantInverse.run(last.plan);
      } catch (error) {
        emit({ type: 'error', text: `No pude deshacerlo: ${error.message}. Podés hacerlo a mano desde Logs (Perfil › Logs › Deshacer).` });
        reprompt();
        return;
      }
      st.entries.pop();
      ui.onUndo?.(last.receipt);
      emit({ type: 'done', text: `Listo: deshice «${last.label}».`, undone: true });
      await D.refresh();
      if (ui.planMode) {
        if (lastFlowIndex() >= 0) await cancelFlow(false);
        st.current = null;
        ui.onUndone?.({ flowId: last.id, label: last.label });
        return;
      }
      if (await rebuild()) {
        await applyPresets(st.ctx, true);
        const step = nextStep(st.ctx);
        if (step) await ask(step);
        else showSummary('Dejé el formulario como estaba antes de guardar. Podés guardarlo de nuevo, cambiar un dato con «Deshacer última acción» o cancelar.');
      } else showMenu('root');
    }

    async function undo() {
      const last = st.entries[st.entries.length - 1];
      if (!last) {
        say('No hay nada para deshacer: estás al comienzo de la conversación.');
        return reprompt();
      }
      if (last.kind === 'commit') {
        if (last.final) {
          say(`«${last.label}» no se puede deshacer automáticamente. ${last.finalNote}`);
          return reprompt();
        }
        return askUndo(last);
      }
      if (last.kind === 'answer') {
        st.entries.pop();
        say(`Volví un paso atrás (quité «${last.label}»).`);
        await rebuild();
        return advance();
      }
      if (last.kind === 'flow') {
        st.entries.pop();
        st.ctx = null;
        D.closeAll();
        D.clearFocus();
        await D.go(last.prevRoute || '/home').catch(() => null);
        say(`Salí de «${last.label}».`);
        // A case opened from "Ver qué tengo pendiente" goes back to the list of alerts.
        const previous = st.entries[st.entries.length - 1];
        if (previous && previous.kind === 'answer') {
          const flowIndex = lastFlowIndex();
          const owner = flowIndex >= 0 ? F.byId[st.entries[flowIndex].id] : null;
          if (owner && owner.kind === 'route') {
            st.entries.pop();
            await rebuild();
            return advance();
          }
          if (await rebuild()) return advance();
        }
        return showMenu(last.prevMenu || 'root');
      }
      if (last.kind === 'menu') {
        st.entries.pop();
        await D.go(last.prevRoute || '/home').catch(() => null);
        say('Volví al menú anterior.');
        return showMenu(last.prevMenu || 'root');
      }
      return undefined;
    }

    // Shows again what the person has to answer now (after an error or a refused undo).
    function reprompt() {
      const current = st.current;
      if (!current) return showMenu(st.menuId || 'root');
      if (current.kind === 'menu' || current.kind === 'search') return showMenu(st.menuId || 'root');
      if (current.kind === 'confirm' && st.ctx) return showSummary();
      if (current.kind === 'step' && st.ctx) return ask(current.step);
      if (current.kind === 'undo') return showMenu(st.menuId || 'root');
      return undefined;
    }

    // ───── Input ─────

    async function choose(option) {
      const current = st.current;
      if (!current || !option) return;
      if (current.kind === 'menu' || current.kind === 'search') {
        if (option.manual) return ui.switchToManual();
        if (option.menu) return openMenu(option);
        if (option.flow) return startFlow(option.flow);
        return undefined;
      }
      if (current.kind === 'step') {
        const { step } = current;
        if (step.type === 'multi') return answer([option.value], option.label);
        const value = option.value;
        const problem = validate(step, value);
        if (problem) { emit({ type: 'error', text: problem }); return ask(step); }
        return answer(value, value === null ? (step.skipLabel || 'Dejar vacío') : option.label);
      }
      if (current.kind === 'confirm') {
        if (option.action === 'save') return commit();
        if (option.action === 'change') {
          say('Vamos a las preguntas de a una: cada vez que toques «Deshacer última acción» vuelvo un paso. Empiezo por la última respuesta.');
          return undo();
        }
        if (option.action === 'cancel') return cancelFlow(true);
      }
      if (current.kind === 'undo') {
        if (option.action === 'undo-yes') return runUndo();
        st.pendingUndo = null;
        say('Bien, no deshice nada.');
        return showMenu(st.menuId || 'root');
      }
      return undefined;
    }

    async function chooseMany(values, labels) {
      const current = st.current;
      if (!current || current.kind !== 'step' || current.step.type !== 'multi') return undefined;
      if (!values.length) { emit({ type: 'error', text: 'Elegí al menos una opción.' }); return undefined; }
      return answer(values, labels.join(', '));
    }

    async function enterValue(step, text) {
      let value = text;
      if (step.type === 'money') value = parseMoney(text);
      if (step.type === 'date') {
        value = parseDate(text);
        if (!value) { emit({ type: 'error', text: 'No entendí la fecha. Escribila como día-mes-año, por ejemplo 05-12-2026, o «hoy».' }); return undefined; }
      }
      if (step.type === 'number') value = Number(text.replace(',', '.'));
      const problem = validate(step, value);
      if (problem) { emit({ type: 'error', text: problem }); return undefined; }
      return answer(value, formatValue(step, value));
    }

    async function typed(text) {
      const clean = String(text || '').trim();
      const normal = F.normalize(clean);
      if (!clean) return undefined;
      if (UNDO_WORDS.includes(normal)) return undo();
      if (MENU_WORDS.includes(normal)) return goHome();
      const current = st.current || { kind: 'menu' };
      const byNumber = list => (/^\d+$/.test(normal) ? list.find(option => option.key === String(Number(normal))) : null);
      const byLabel = list => {
        const hits = list.filter(option => F.normalize(option.label).includes(normal) || normal.includes(F.normalize(option.label)));
        return hits.length === 1 ? hits[0] : null;
      };
      if (current.kind === 'menu' || current.kind === 'search') {
        const option = byNumber(current.options || []) || (normal.length > 3 ? byLabel(current.options || []) : null);
        if (option) return choose(option);
        const found = F.search(clean);
        if (found.length === 1) { say(`Entiendo que querés: ${found[0].title}.`); return startFlow(found[0].id); }
        if (found.length > 1) {
          const options = found.map((flow, index) => ({ key: String(index + 1), label: flow.title, hint: flow.hint, flow: flow.id }));
          st.current = { kind: 'search', options };
          emit({ type: 'menu', menuId: 'search', title: 'Encontré esto', text: '¿Cuál de estas es?', options });
          return undefined;
        }
        emit({ type: 'error', text: `No encontré nada para «${clean.slice(0, 40)}». Probá con otras palabras o elegí una opción.` });
        return showMenu(st.menuId || 'root');
      }
      if (current.kind === 'confirm' || current.kind === 'undo') {
        const option = byNumber(current.options);
        if (option) return choose(option);
        if (YES.includes(normal)) return choose(current.options[0]);
        if (NO.includes(normal)) return choose(current.options[1]);
        emit({ type: 'error', text: 'Respondé «sí» o «no», o tocá un botón.' });
        return undefined;
      }
      if (current.kind === 'stuck') {
        emit({ type: 'error', text: 'Para seguir, tocá «Deshacer última acción» o «Menú».' });
        return undefined;
      }
      if (current.kind === 'step') {
        const { step, options } = current;
        if (step.type === 'choose') {
          const option = byNumber(options) || byLabel(options);
          if (option) return choose(option);
          emit({ type: 'error', text: 'No encontré esa opción. Escribí el número o tocá un botón.' });
          return undefined;
        }
        if (step.type === 'multi') {
          const keys = normal.split(/[\s,y]+/).filter(Boolean);
          const picked = keys.map(key => options.find(option => option.key === key)).filter(Boolean);
          if (!picked.length) { emit({ type: 'error', text: 'Escribí los números separados por coma, por ejemplo «1, 2».' }); return undefined; }
          return chooseMany(picked.map(option => option.value), picked.map(option => option.label));
        }
        const chip = byNumber(options);
        if (chip) return choose(chip);
        return enterValue(step, clean);
      }
      return undefined;
    }

    async function goHome() {
      if (lastFlowIndex() >= 0) await cancelFlow(false);
      st.entries.push({ kind: 'menu', id: 'root', prevRoute: D.path(), prevMenu: st.menuId, label: 'Menú' });
      showMenu('root');
    }

    return {
      start() {
        say(WELCOME);
        showMenu('root');
      },
      pick: option => guarded(() => choose(option)),
      openFlow: (id, preset) => guarded(() => startFlow(id, preset)),
      cancel: () => guarded(() => cancelFlow(true)),
      active: () => Boolean(st.ctx || st.pendingUndo),
      pickMany: (values, labels) => guarded(() => chooseMany(values, labels)),
      enterSuggested: (key, value) => guarded(() => {
        const current = st.current;
        if (current?.kind === 'step' && current.step.key === key && ['text', 'number', 'date', 'money'].includes(current.step.type)) {
          return enterValue(current.step, value);
        }
        return undefined;
      }),
      input: text => guarded(() => typed(text)),
      undo: () => guarded(() => undo(), 'Deshaciendo…'),
      home: () => guarded(() => goHome()),
      canUndo: () => st.entries.length > 0 && !st.running,
      undoHint: () => describeLast(),
      current: () => st.current,
      isRunning: () => st.running,
      title: () => {
        const flows = st.entries.filter(entry => entry.kind === 'flow' || entry.kind === 'commit');
        return flows.length ? flows[flows.length - 1].label : 'Asistente';
      },
      interacted: () => st.entries.length > 0,
      // Test hooks.
      _state: st,
      _parse: { parseMoney, parseDate }
    };
  }

  return { create, parseMoney, parseDate };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AssistantRunner;
