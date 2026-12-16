// Catalog of the action assistant: what a person can ask for (menus) and, for each case, the conversation that
// carries it out on the real screens (flows). Every flow:
//   - starts by taking the person to the right screen (start),
//   - asks one thing at a time with a plain explanation (steps: ask / why / options), and with each answer fills
//     or clicks the same field the person would use (apply),
//   - before saving, explains in words what is about to happen (summary) and waits for "Sí, guardar",
//   - saves by pressing the real button of the screen (commit).
// Flows marked `final` cannot be undone automatically: the summary says so before the person confirms.
// Flows of kind 'show' only take the person somewhere and explain it: they never change data.

const AssistantFlows = (() => {
  const D = typeof AssistantDrive === 'undefined' ? null : AssistantDrive;

  // ───────────── Small helpers ─────────────

  const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const today = () => (typeof getToday === 'function' ? getToday() : iso(new Date()));
  const shift = (base, { days = 0, months = 0, years = 0 }) => {
    const [y, m, d] = base.split('-').map(Number);
    const date = new Date(y + years, m - 1 + months, d + days);
    return iso(date);
  };
  const firstOfMonth = (offset = 0) => {
    const [y, m] = today().split('-').map(Number);
    return iso(new Date(y, m - 1 + offset, 1));
  };
  const day = value => (value ? formatDate(value) : '');
  const money = (amount, currency = 'ARS') => (Number.isFinite(Number(amount)) ? formatearMoneda(Number(amount), currency) : '');
  const monthName = value => {
    if (!value) return '';
    const label = formatMonthLabel(String(value).slice(0, 7));
    return label;
  };
  const MODALITIES = [
    ['locacion', 'Contrato de locación'],
    ['comodato', 'Comodato'],
    ['mutuo', 'Mutuo']
  ];
  const modalityTitle = kind => (MODALITIES.find(item => item[0] === kind) || [kind, kind])[1];
  const modalityAmountLabel = (kind, title) => `Monto original (${title})${kind === 'locacion' ? ' sin IVA' : ''}`;

  async function cached(ctx, key, load) {
    if (!(key in ctx.cache)) ctx.cache[key] = await load();
    return ctx.cache[key];
  }
  const assets = ctx => cached(ctx, 'assets', () => API.assets.list());
  const owners = ctx => cached(ctx, 'owners', () => API.owners.list());
  const accounts = ctx => cached(ctx, 'accounts', async () => (await API.accounts.list()).filter(item => item.activo !== false));
  const obligations = ctx => cached(ctx, 'obligations', async () => (await API.obligations.list()).filter(item => item.status !== 'cancelled'));
  const assetName = (ctx, id) => ((ctx.cache.assets || []).find(item => item.id === id) || {}).name || '';

  const dateChoices = (extra = []) => ctx => [
    { value: today(), label: `Hoy (${day(today())})` },
    { value: shift(today(), { days: -1 }), label: `Ayer (${day(shift(today(), { days: -1 }))})` },
    ...extra.map(item => (typeof item === 'function' ? item(ctx) : item)).filter(Boolean)
  ];

  // Card of an asset in Bienes, highlighted for the conversation.
  async function focusAssetCard(id) {
    await D.go('/assets');
    const card = await D.until(() => $(`article.asset-card[data-asset-id="${CSS.escape(id)}"]`), 6000).catch(() => null);
    D.focus(card);
    await D.sleep(D.reduced() ? 0 : 350);
    return card;
  }

  // Opens "Ver alquiler" of an asset and selects a tab of the window.
  async function openRentalWindow(ctx, assetId, tab = 'periodos') {
    const card = await focusAssetCard(assetId);
    const button = card && card.querySelector(`[data-view-rental="${CSS.escape(assetId)}"]`);
    const asset = (await assets(ctx)).find(item => item.id === assetId);
    if (button) await D.click(button);
    else AssetsPage.openRental(assetId, asset && asset.activeDeclarationId);
    const dialog = await D.dialog(asset ? asset.name : /.*/, 12000);
    const tabButton = await D.until(() => dialog.querySelector(`[role=tab][data-tab="${tab}"]`), 6000).catch(() => null);
    if (tabButton) {
      await D.click(tabButton);
      await D.until(() => {
        const panel = dialog.querySelector(`[data-tab-panel="${tab}"]`);
        return panel && panel.children.length && !panel.querySelector('.feedback-loading, .loading');
      }, 10000).catch(() => null);
    }
    return dialog;
  }

  // ───────────── Obligation data ─────────────

  const PAID = ['paid', 'resolved', 'cancelled'];
  const tenantOnly = (obligation, occurrence) => (typeof ObligationsPage !== 'undefined' && ObligationsPage.isTenantOnly
    ? ObligationsPage.isTenantOnly(obligation, occurrence)
    : obligation.responsibilityType === 'tenant');
  // Same occurrences the card shows: every unpaid overdue one plus the next pending one.
  const shown = obligation => (typeof ObligationsPage !== 'undefined' ? ObligationsPage.selectOccurrences(obligation.occurrences || []) : []);
  const payable = obligation => shown(obligation).filter(occ => !PAID.includes(occ.status)
    && !tenantOnly(obligation, occ) && (occ.tenantDueAmount === undefined || occ.remainingAmount > 0));
  const resolvable = obligation => shown(obligation).filter(occ => occ.tenantRemainingAmount > 0 && occ.status !== 'cancelled');
  const tenantBalanceMessage = (saved = []) => {
    const occurrence = saved.find(entry => entry.result?.resolution)?.result.occurrence;
    if (occurrence?.tenantRemainingAmount === 0) return ' El inquilino completó su parte.';
    return occurrence?.tenantRemainingAmount > 0
      ? ` Al inquilino le queda por pagar ${money(occurrence.tenantRemainingAmount, occurrence.currencyCode)}.`
      : '';
  };
  const withPayments = obligation => (obligation.occurrences || []).filter(occ => !tenantOnly(obligation, occ) && (occ.paymentIds || []).length)
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const withResolution = obligation => (obligation.occurrences || []).filter(occ => occ.resolution).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const cancellable = obligation => shown(obligation).filter(occ => !PAID.includes(occ.status) && !occ.resolution && !(occ.paymentIds || []).length);

  const occLabel = (occ, amountField = 'remainingAmount') => {
    const late = occ.status === 'overdue' ? ' · vencido' : '';
    return `Vencimiento del ${day(occ.date)} — ${money(occ[amountField] ?? occ.actualDueAmount, occ.currencyCode)}${late}`;
  };

  // Asset options for obligation flows: only assets with something to do, plus "sin bien" when it applies.
  function obligationAssetOptions(ctx, pick) {
    return async () => {
      const [list, items] = await Promise.all([assets(ctx), obligations(ctx)]);
      const groups = new Map();
      items.forEach(item => {
        const count = pick(item).length;
        if (!count) return;
        const key = item.assetId || '__none__';
        const group = groups.get(key) || { count: 0, overdue: 0 };
        group.count += count;
        group.overdue += pick(item).filter(occ => occ.status === 'overdue').length;
        groups.set(key, group);
      });
      const options = list.filter(asset => groups.has(asset.id)).map(asset => {
        const group = groups.get(asset.id);
        return { value: asset.id, label: asset.name, hint: `${group.count} ${group.count === 1 ? 'vencimiento' : 'vencimientos'}${group.overdue ? ` · ${group.overdue} vencido${group.overdue > 1 ? 's' : ''}` : ''}` };
      });
      if (groups.has('__none__')) options.push({ value: '__none__', label: 'Cuentas que no son de ningún bien', hint: `${groups.get('__none__').count} vencimientos` });
      return options;
    };
  }

  function obligationOptions(ctx, pick) {
    return async () => (await obligations(ctx))
      .filter(item => (ctx.a.asset === '__none__' ? !item.assetId : item.assetId === ctx.a.asset) && pick(item).length)
      .map(item => {
        const first = pick(item)[0];
        return { value: item.id, label: item.title, hint: [item.providerName, first ? `vence ${day(first.date)}` : ''].filter(Boolean).join(' · ') };
      });
  }

  // Shows the obligations of the chosen asset on the Obligaciones screen (filtered like the "Bien" filter does).
  async function showObligationsOf(assetId) {
    await D.go('/obligations');
    await ObligationsPage.render(assetId && assetId !== '__none__' ? { assetId } : {});
    await D.sleep(120);
  }

  async function focusObligation(id) {
    const card = await D.until(() => $(`article.obligation-card[data-obligation-id="${CSS.escape(id)}"]`), 6000).catch(() => null);
    D.focus(card);
    return card;
  }

  async function obligationPair(ctx) {
    const obligation = (ObligationsPage.items || []).find(item => item.id === ctx.a.obligation) || await API.obligations.get(ctx.a.obligation);
    const occurrence = (obligation.occurrences || []).find(item => item.id === ctx.a.occurrence);
    if (!occurrence) throw new Error('Ese vencimiento ya no está disponible.');
    return { obligation, occurrence };
  }

  const assetStep = (ctx, pick, why) => ({
    key: 'asset', type: 'choose',
    ask: '¿De qué propiedad o bien es la cuenta?',
    why,
    options: obligationAssetOptions(ctx, pick),
    empty: 'No encontré vencimientos para esta acción. Puede que ya esté todo al día.',
    apply: async (c, value) => showObligationsOf(value),
    label: (value, c) => (value === '__none__' ? 'Cuentas sin bien' : assetName(c, value))
  });

  const obligationStep = (ctx, pick, ask) => ({
    key: 'obligation', type: 'choose', ask,
    why: 'Te muestro solo las que tienen algo para hacer. En la pantalla queda marcada la que elijas.',
    options: obligationOptions(ctx, pick),
    apply: async (c, value) => focusObligation(value)
  });

  const occurrenceStep = (ctx, pick, ask, amountField) => ({
    key: 'occurrence', type: 'choose', ask,
    why: 'Cada obligación tiene un vencimiento por período. Los vencidos aparecen primero.',
    options: async () => {
      const item = (await obligations(ctx)).find(entry => entry.id === ctx.a.obligation);
      return item ? pick(item).map(occ => ({ value: occ.id, label: occLabel(occ, amountField) })) : [];
    }
  });

  const notesSuggestions = (ctx, prefix) => async () => {
    const item = (await obligations(ctx)).find(entry => entry.id === ctx.a.obligation);
    const occ = item && (item.occurrences || []).find(entry => entry.id === ctx.a.occurrence);
    return item ? [{ value: `${prefix} ${item.title}${occ ? ` de ${monthName(occ.date)}` : ''}`, label: `«${prefix} ${item.title}${occ ? ` de ${monthName(occ.date)}` : ''}»` }] : [];
  };

  // ───────────── Transaction form helpers ─────────────

  async function openTransactionForm(type) {
    await D.go('/home');
    const button = $('.desktop-new-transaction') || $('.fab');
    if (button && button.offsetParent !== null) await D.click(button);
    else TransactionForm.show(() => HomePage.render({ month: HomePage.currentMonth }));
    const dialog = await D.dialog('Nueva transacción', 12000);
    const typeButton = dialog.querySelector(`.type-btn[data-type="${type}"]`);
    if (typeButton && !typeButton.classList.contains('active')) await D.click(typeButton);
    await D.sleep(80);
    return dialog;
  }

  const formSelectStep = (key, selector, ask, why, extra = {}) => ({
    key, type: 'choose', ask, why,
    options: async () => D.options(D.top() && D.top().querySelector(selector), { keepEmpty: extra.keepEmpty }),
    apply: async (ctx, value) => D.set(D.top().querySelector(selector), value),
    ...extra
  });

  const formMoneyStep = (key, selector, ask, why, extra = {}) => ({
    key, type: 'money', ask, why,
    apply: async (ctx, value) => D.set(typeof selector === 'function' ? selector() : D.top().querySelector(selector), value),
    ...extra
  });

  const formDateStep = (key, selector, ask, why, extra = {}) => ({
    key, type: 'date', ask, why,
    options: dateChoices(extra.more || []),
    apply: async (ctx, value) => D.set(typeof selector === 'function' ? selector() : D.top().querySelector(selector), value || ''),
    ...extra
  });

  const formTextStep = (key, selector, ask, why, extra = {}) => ({
    key, type: 'text', ask, why,
    apply: async (ctx, value) => D.set(typeof selector === 'function' ? selector() : D.top().querySelector(selector), value || ''),
    ...extra
  });

  const clickSave = text => async () => {
    const dialog = D.top();
    const button = $$('.modal-footer button, button', dialog).find(item => item.textContent.trim() === text);
    await D.click(button);
    return { dialog };
  };

  // ───────────── Edit-flow engine ─────────────
  // An edit case opens the real edit window of the record, asks which data to change («¿Qué querés cambiar?») and
  // then only asks those, writing every answer into the same control a person would use, so the app's own rules and
  // validations still apply. Each editable field of a window is described once:
  //   key, label      id of the answer and the visible name of the field (also used in the summary),
  //   type            text | number | money | date | choose | multi | bool (Sí / No),
  //   ask, why        the question and its explanation,
  //   control(ctx)    the control on screen (default: the field labelled `label` in the open window),
  //   options(ctx)    choices of a choose/multi field (default: the options of the control),
  //   set(ctx, v)     custom way to write the answer (default: AssistantDrive.set on the control),
  //   offer(ctx)      whether this record lets it change (default: yes); the others are not listed,
  //   note            something to keep in mind about the field, shown next to it in the list,
  //   need(ctx)       asked even when it was not picked (it became mandatory after another change),
  //   follow(ctx)     follow-up questions once the field is answered (for example the percentage of each holder),
  //   current(ctx)    the value it has now, shown in the question (default: read from the control).
  const rec = ctx => ctx.cache.record || null;
  const textOf = (value, ctx) => (typeof value === 'function' ? value(ctx) : value) || '';
  const picked = (ctx, key) => Array.isArray(ctx.a.fields) && ctx.a.fields.includes(key);

  const controlText = el => {
    if (!el) return '';
    if (el.tagName === 'SELECT') {
      const chosen = el.multiple ? [...el.selectedOptions] : [el.selectedOptions[0]].filter(Boolean);
      return chosen.map(option => option.textContent.replace(/^\s*└\s*/, '').trim()).join(', ');
    }
    if (el.type === 'checkbox') return el.checked ? 'Sí' : 'No';
    if (el.type === 'date') return el.value ? day(el.value) : '';
    return String(el.value || '').trim();
  };

  const fieldControl = (ctx, field) => (field.control ? field.control(ctx) : D.field(D.top(), field.label));
  // An empty choice («Sin bien», «Ninguna»…) travels as EMPTY: the runner treats '' as "no answer".
  const EMPTY = '__empty__';
  const filled = value => Boolean(value) && value !== EMPTY;

  function fieldStep(field, active) {
    const type = field.type === 'bool' ? 'choose' : (field.type || 'text');
    const step = {
      key: field.key, type, title: field.title || field.label, ask: field.ask, when: active,
      why: ctx => {
        let now = '';
        try {
          if (field.current) now = field.current(ctx);
          else {
            const control = fieldControl(ctx, field);
            now = control ? controlText(control) : '';
          }
        } catch { now = ''; }
        if (now && now.length > 80) now = `${now.slice(0, 77)}…`;
        return [textOf(field.why, ctx), now ? `Ahora: «${now}».` : ''].filter(Boolean).join(' ');
      },
      apply: async (ctx, raw) => {
        const value = raw === EMPTY ? '' : raw;
        if (field.set) return field.set(ctx, value);
        const control = fieldControl(ctx, field);
        if (field.type === 'bool') return D.set(control, value === 'yes');
        return D.set(control, value == null ? '' : value);
      }
    };
    if (field.type === 'bool') step.options = async () => [{ value: 'yes', label: field.yes || 'Sí' }, { value: 'no', label: field.no || 'No' }];
    else if (field.options) step.options = field.options;
    else if (type === 'date') step.options = dateChoices(field.more || []);
    else if (type === 'choose' || type === 'multi') step.options = async ctx => D.options(fieldControl(ctx, field), { keepEmpty: field.keepEmpty });
    if (field.keepEmpty && step.options) {
      const load = step.options;
      step.options = async ctx => ((await load(ctx)) || []).map(option => (option.value === '' ? { ...option, value: EMPTY } : option));
    }
    ['min', 'max', 'decimals', 'signed', 'currency'].forEach(name => { if (field[name] !== undefined) step[name] = field[name]; });
    if (field.display) step.label = field.display;
    if (field.optional) { step.optional = true; step.skipLabel = field.skipLabel || 'Dejarlo vacío'; }
    return step;
  }

  // "¿Qué querés cambiar?" plus one question per field, asked only when it was picked (or became mandatory).
  function editSteps(ctx, fields, { why } = {}) {
    const list = fields.filter(Boolean);
    const offered = list.filter(field => !field.offer || field.offer(ctx));
    const steps = [{
      key: 'fields', type: 'multi', ask: '¿Qué querés cambiar?',
      why: c => [textOf(why, c), 'Elegí uno o más datos (por número o tocándolos). Solo te pregunto esos y el resto queda como está.'].filter(Boolean).join(' '),
      options: async () => offered.map(field => ({ value: field.key, label: field.label, hint: textOf(field.note, ctx) })),
      apply: async () => {},
      label: value => (value || []).map(key => (list.find(field => field.key === key) || {}).label || key).join(', ')
    }];
    list.forEach(field => {
      const active = c => (picked(c, field.key) && (!field.offer || field.offer(c))) || Boolean(field.need && field.need(c));
      steps.push(fieldStep(field, active));
      if (field.follow) {
        field.follow(ctx).forEach(extra => steps.push({ ...extra, when: c => active(c) && field.key in c.a && (!extra.when || extra.when(c)) }));
      }
    });
    return steps;
  }

  // Summary of an edit case: every answered question that has a title, in the order they were asked.
  const editSummaryLines = ctx => (ctx.flow.steps(ctx) || [])
    .filter(step => step.title && step.key in ctx.a && (!step.when || step.when(ctx)))
    .map(step => `${step.title}: ${ctx.labels[step.key]}`);

  const editFinalNote = 'La app no guarda una copia de los valores anteriores: si algo queda mal, hay que volver a editarlo.';
  const ENTITY_ROLE_TITLES = { tenant: 'Inquilino', owner: 'Titular', provider: 'Proveedor' };

  const accountLabel = async (ctx, id) => {
    const account = (await accounts(ctx)).find(item => item.id === id);
    return account ? `${account.name} (${account.currency || account.currencyCode || ''})` : '';
  };

  // ───────────── Flows ─────────────

  const FLOWS = [];
  const flow = definition => { FLOWS.push(definition); return definition; };

  // ── Alquileres ──

  flow({
    id: 'rent.declare', group: 'rent', title: 'Declarar un alquiler',
    hint: 'Un inmueble que empezaste a alquilar',
    keywords: ['declarar', 'alquilar', 'alquile', 'nuevo inquilino', 'contrato nuevo', 'empece a alquilar'],
    intro: 'Vamos a declarar el alquiler. Te pregunto de a una cosa: qué inmueble, quién alquila, qué tipo de contrato y los montos. Mientras respondés, voy completando el formulario "Declaración de alquiler" en la pantalla. No se guarda nada hasta que confirmes.',
    start: async () => D.go('/assets'),
    steps: ctx => {
      const steps = [{
        key: 'asset', type: 'choose',
        ask: '¿Qué inmueble vas a alquilar?',
        why: 'Te muestro solo los inmuebles que hoy no tienen un alquiler vigente.',
        options: async () => (await assets(ctx)).filter(item => item.type === 'immovable' && !item.activeDeclarationId)
          .map(item => ({ value: item.id, label: item.name, hint: [item.location, item.propertyKind].filter(Boolean).join(' · ') })),
        empty: 'Todos tus inmuebles ya tienen un alquiler vigente. Si uno terminó, primero hay que finalizarlo (opción «Terminar un alquiler»).',
        apply: async (c, value) => {
          const card = await focusAssetCard(value);
          const button = card && card.querySelector(`[data-declare-rental="${CSS.escape(value)}"]`);
          if (button) await D.click(button);
          else await AssetsPage.openDeclaration(value);
          await D.dialog('Declaración de alquiler', 12000);
        },
        label: (value, c) => assetName(c, value)
      }, {
        key: 'tenants', type: 'multi',
        ask: '¿Quién lo alquila? Podés elegir más de una persona.',
        why: 'Son los inquilinos cargados en Configuración › Inquilino. Los titulares del inmueble no aparecen: nadie puede alquilarse su propio bien.',
        options: async () => D.options(D.field(D.top(), 'Inquilino')),
        empty: 'Todavía no hay inquilinos cargados. Primero hay que agregarlo: elegí «Menú» y después «Personas, cuentas y categorías» › «Agregar un inquilino».',
        apply: async (c, value) => D.set(D.field(D.top(), 'Inquilino'), value)
      }, {
        key: 'modalities', type: 'multi',
        ask: '¿Qué tipo de contrato es? Si hay más de uno al mismo tiempo, elegí todos.',
        why: 'Contrato de locación: el alquiler formal, se factura (puede llevar IVA). Comodato y Mutuo: acuerdos que normalmente no se facturan. El mes se da por cobrado cuando se cobran todos los que elijas.',
        options: async () => MODALITIES.map(([value, label]) => ({ value, label })),
        apply: async (c, value) => {
          const dialog = D.top();
          MODALITIES.forEach(([kind]) => D.set(dialog.querySelector(`[data-modality-check="${kind}"]`), value.includes(kind)));
        },
        label: value => value.map(modalityTitle).join(' + ')
      }];
      (ctx.a.modalities || []).forEach(kind => {
        const title = modalityTitle(kind);
        const box = () => D.top().querySelector(`fieldset[data-modality="${kind}"]`);
        const inBox = label => () => D.field(box(), label);
        steps.push(
          formDateStep(`${kind}.start`, inBox(`Fecha de inicio (${title})`), `${title}: ¿desde qué fecha empieza?`,
            'Los cobros vencen todos los meses el mismo día que esta fecha.', { more: [{ value: firstOfMonth(0), label: `1° de este mes (${day(firstOfMonth(0))})` }, { value: firstOfMonth(1), label: `1° del mes que viene (${day(firstOfMonth(1))})` }] }),
          {
            key: `${kind}.end`, type: 'date', optional: true, skipLabel: 'No tiene fecha de fin',
            ask: `${title}: ¿hasta cuándo dura?`,
            why: 'Si no lo sabés, elegí «No tiene fecha de fin». Se puede finalizar más adelante.',
            options: c => {
              const start = c.a[`${kind}.start`] || today();
              return [1, 2, 3].map(years => ({ value: shift(start, { years, days: -1 }), label: `${years} ${years === 1 ? 'año' : 'años'} (hasta ${day(shift(start, { years, days: -1 }))})` }));
            },
            apply: async (c, value) => D.set(inBox(`Fecha de finalización (${title})`)(), value || '')
          },
          {
            key: `${kind}.currency`, type: 'choose',
            ask: `${title}: ¿en qué moneda se cobra?`,
            why: 'Los cobros van a cuentas de esta misma moneda.',
            options: async () => [{ value: 'ARS', label: 'Pesos (ARS)' }, { value: 'USD', label: 'Dólares (USD)' }, { value: 'EUR', label: 'Euros (EUR)' }],
            apply: async (c, value) => D.set(inBox(`Moneda (${title})`)(), value)
          },
          formMoneyStep(`${kind}.amount`, inBox(modalityAmountLabel(kind, title)), `${title}: ¿cuánto se cobra por mes?`,
            'Escribí el monto sin IVA, por ejemplo 350000 o 350.000,50.', { currency: c => c.a[`${kind}.currency`] || 'ARS' })
        );
        if (kind === 'locacion') {
          steps.push({
            key: `${kind}.iva`, type: 'choose',
            ask: `${title}: ¿lleva IVA?`,
            why: 'Si se factura con IVA, la app suma el IVA al monto y lo registra como débito fiscal.',
            options: async () => [{ value: '', label: 'No lleva IVA' }, { value: '21', label: 'Sí, 21%' }, { value: '10.5', label: 'Sí, 10,5%' }],
            apply: async (c, value) => D.set(D.field(box(), 'IVA (%)'), value)
          });
        }
        steps.push({
          key: `${kind}.adjust`, type: 'choose',
          ask: `${title}: ¿cada cuántos meses se ajusta el monto?`,
          why: 'La app te avisa antes de cada ajuste. Si no se ajusta, elegí «Sin ajuste».',
          options: async () => [{ value: '', label: 'Sin ajuste' }, { value: '3', label: 'Cada 3 meses' }, { value: '4', label: 'Cada 4 meses' }, { value: '6', label: 'Cada 6 meses' }, { value: '12', label: 'Cada 12 meses' }],
          apply: async (c, value) => D.set(inBox(`Frecuencia de ajuste en meses (${title})`)(), value)
        }, {
          key: `${kind}.criterion`, type: 'text', optional: true, skipLabel: 'No indicar',
          when: c => Boolean(c.a[`${kind}.adjust`]),
          ask: `${title}: ¿con qué índice se ajusta?`,
          why: 'Es solo una referencia para recordarlo (por ejemplo ICL o IPC).',
          options: () => [{ value: 'ICL', label: 'ICL' }, { value: 'IPC', label: 'IPC' }, { value: 'Porcentaje acordado', label: 'Porcentaje acordado' }],
          apply: async (c, value) => D.set(inBox(`Criterio de ajuste (${title})`)(), value || '')
        });
      });
      if (ctx.a.modalities) {
        const dialog = D.top();
        const selects = dialog ? $$('[data-slot="obligations"] select[aria-label="A cargo de"]', dialog) : [];
        selects.forEach((select, index) => {
          const name = ((select.closest('div') || {}).querySelector ? (select.closest('div').querySelector('span') || {}).textContent : '') || `Obligación ${index + 1}`;
          steps.push({
            key: `obl.${index}`, type: 'choose',
            ask: `¿Quién paga «${name.replace(/^Nueva: /, '')}»?`,
            why: 'Si la paga el inquilino, la app no te la pide a vos: te avisa para que registres su comprobante.',
            options: async () => D.options($$('[data-slot="obligations"] select[aria-label="A cargo de"]', D.top())[index]),
            apply: async (c, value) => D.set($$('[data-slot="obligations"] select[aria-label="A cargo de"]', D.top())[index], value)
          });
        });
        steps.push(formTextStep('notes', () => D.field(D.top(), 'Notas'), '¿Querés dejar alguna nota del alquiler?',
          'Por ejemplo, el depósito o algo acordado. Es opcional.', { optional: true, skipLabel: 'Sin notas' }));
      }
      return steps;
    },
    summary: ctx => {
      const lines = [`Inmueble: ${ctx.labels.asset}`, `Inquilino: ${ctx.labels.tenants}`];
      (ctx.a.modalities || []).forEach(kind => {
        const currency = ctx.a[`${kind}.currency`] || 'ARS';
        const parts = [`${modalityTitle(kind)}: ${money(ctx.a[`${kind}.amount`], currency)} por mes desde el ${day(ctx.a[`${kind}.start`])}`];
        if (ctx.a[`${kind}.end`]) parts.push(`hasta el ${day(ctx.a[`${kind}.end`])}`);
        if (ctx.a[`${kind}.iva`]) parts.push(`+ IVA ${String(ctx.a[`${kind}.iva`]).replace('.', ',')}%`);
        if (ctx.a[`${kind}.adjust`]) parts.push(`ajuste cada ${ctx.a[`${kind}.adjust`]} meses${ctx.a[`${kind}.criterion`] ? ` (${ctx.a[`${kind}.criterion`]})` : ''}`);
        lines.push(parts.join(', '));
      });
      Object.keys(ctx.a).filter(key => key.startsWith('obl.')).forEach(key => lines.push(`${ctx.questions[key].replace(/^¿Quién paga «|»\?$/g, '')}: la paga ${ctx.labels[key].toLowerCase()}`));
      return { title: 'Voy a declarar este alquiler', lines, note: 'Al guardar, la app genera los meses a cobrar y te avisa cuando se acerque cada vencimiento.' };
    },
    commit: clickSave('Guardar'),
    success: ctx => `Listo: quedó declarado el alquiler de ${ctx.labels.asset}. Te abrí la ficha del inmueble para que lo veas.`
  });

  flow({
    id: 'rent.collect', group: 'rent', title: 'Cobrar el alquiler de un mes',
    hint: 'Anotar que el inquilino pagó el alquiler',
    keywords: ['cobrar', 'cobre', 'cobro', 'pago el alquiler', 'pagó el alquiler', 'alquiler del mes', 'me pagaron'],
    intro: 'Vamos a registrar el cobro de un mes de alquiler. Te pregunto la propiedad, el mes y cómo entró el dinero. Voy abriendo la ventana del alquiler y completando el cobro en la pantalla.',
    start: async () => D.go('/assets'),
    steps: ctx => {
      const steps = [{
        key: 'asset', type: 'choose',
        ask: '¿De qué propiedad cobraste el alquiler?',
        why: 'Te muestro los inmuebles que tienen un alquiler vigente.',
        options: async () => (await assets(ctx)).filter(item => item.activeDeclarationId).map(item => ({ value: item.id, label: item.name, hint: item.location || '' })),
        empty: 'No hay inmuebles con un alquiler vigente. Primero hay que declarar el alquiler.',
        apply: async (c, value) => openRentalWindow(c, value, 'periodos'),
        label: (value, c) => assetName(c, value)
      }, {
        key: 'month', type: 'choose',
        ask: '¿Qué mes te pagaron?',
        why: 'Te muestro los meses que todavía no están cobrados del todo. Los vencidos aparecen primero.',
        options: async () => {
          const months = await cached(ctx, `months:${ctx.a.asset}`, () => API.rentals.months(ctx.a.asset));
          const currentDate = today();
          const limit = shift(currentDate, { days: 45 });
          return months.flatMap(item => {
            const pending = (item.parts || []).filter(part => Number(part.remainingAmount) > 0);
            if (!pending.length) return [];
            const dates = pending.map(part => part.date || item.date).sort();
            if (dates[0] > limit) return [];
            const amounts = pending.map(part => `${modalityTitle(part.modality)} ${money(part.remainingAmount, part.currencyCode)} (vence el ${day(part.date || item.date)})`).join(' + ');
            const late = dates[0] < currentDate ? ' · vencido' : '';
            return [{ date: dates[0], value: item.key, label: monthName(item.period || item.date), hint: `Falta cobrar ${amounts}${late}` }];
          }).sort((a, b) => a.date.localeCompare(b.date));
        },
        empty: 'Ese alquiler no tiene meses pendientes de cobro por ahora.',
        apply: async (c, value) => {
          const dialog = D.top();
          const row = dialog && dialog.querySelector(`tr[data-rent-month="${CSS.escape(value)}"]`);
          D.focus(row);
          const button = row && $$('button', row).find(item => item.textContent.trim() === 'Registrar cobro');
          if (c.preset.contractId) await RentalPeriods.collectMonth(c.a.asset, value, null, { selectedOccurrenceId: c.preset.occurrenceId, selectedContractId: c.preset.contractId });
          else if (button) await D.click(button);
          else await RentalPeriods.collectMonth(c.a.asset, value, null);
          await D.dialog('Registrar cobro', 12000);
        }
      }];
      const dialog = D.top();
      if (ctx.a.month && dialog && D.title(dialog).startsWith('Registrar cobro')) {
        const sets = $$('fieldset[data-rent-line]', dialog);
        sets.forEach(set => {
          const kind = set.dataset.rentLine;
          const amountInput = $$('input[data-money-input]', set).find(item => (item.getAttribute('aria-label') || '').startsWith('Importe '));
          const L = amountInput ? amountInput.getAttribute('aria-label').slice('Importe '.length) : modalityTitle(kind);
          const pending = set.querySelector('[data-rent-pending]')?.textContent;
          const selected = set.querySelector('[data-rent-selected]');
          if (ctx.preset.contractId && !selected.checked) return;
          const isSelected = () => selected.checked;
          const inSet = label => () => D.field(set, label);
          if (sets.length > 1 && !ctx.preset.contractId) steps.push({
            key: `${kind}.selected`, type: 'choose', ask: `¿Te pagaron la modalidad ${L}?`,
            options: async () => [{ value: 'yes', label: 'Sí, registrar el cobro' }, { value: 'no', label: 'No, dejar pendiente' }],
            apply: async (c, value) => D.set(selected, value === 'yes')
          });
          steps.push(
            formMoneyStep(`${kind}.amount`, inSet(`Importe ${L}`), `${L}: ¿cuánto te pagaron?`,
              'Si es menos de lo pendiente, queda como pago parcial y el resto sigue pendiente.',
              { when: isSelected, options: () => [{ value: amountInput ? MoneyInput.value(amountInput) : null, label: `Todo lo pendiente${pending ? ` (${pending})` : ''}` }].filter(item => item.value) }),
            {
              key: `${kind}.account`, type: 'choose',
              when: isSelected,
              ask: `${L}: ¿a qué cuenta entró el dinero?`,
              why: 'Solo aparecen cuentas de la moneda del alquiler. El dinero se suma al saldo de esa cuenta.',
              options: async () => D.options(inSet(`Cuenta (${L})`)()),
              apply: async (c, value) => D.set(inSet(`Cuenta (${L})`)(), value)
            },
            formDateStep(`${kind}.date`, inSet(`Fecha de cobro (${L})`), `${L}: ¿qué día te pagaron?`, 'No puede ser una fecha futura.', { when: isSelected }),
            {
              key: `${kind}.method`, type: 'choose',
              when: isSelected,
              ask: `${L}: ¿cómo te pagaron?`,
              why: 'Si fue con cheque, te pregunto en cuántos días se cobra y la app te avisa cuando llegue la fecha.',
              options: async () => [{ value: 'Transferencia', label: 'Transferencia' }, { value: 'Efectivo', label: 'Efectivo' }, { value: 'Cheque', label: 'Cheque' }],
              apply: async (c, value) => D.set(inSet(`Medio de cobro (${L})`)(), value)
            },
            {
              key: `${kind}.days`, type: 'number', when: c => isSelected() && c.a[`${kind}.method`] === 'Cheque',
              ask: `${L}: ¿en cuántos días se cobra el cheque?`,
              why: 'Entre 1 y 365 días. El ingreso se registra en la fecha en que se cobra el cheque.',
              options: () => [30, 60, 90].map(value => ({ value, label: `${value} días` })),
              min: 1, max: 365,
              apply: async (c, value) => D.set(inSet(`Días para cobrar el cheque (${L})`)(), value)
            },
            {
              key: `${kind}.class`, type: 'choose',
              when: isSelected,
              ask: `${L}: ¿se facturó?`,
              why: 'A = declarado (con factura). B = sin facturar. La locación suele ser A; comodato y mutuo, B.',
              options: async () => [{ value: 'A', label: 'Sí, con factura (A)' }, { value: 'B', label: 'No, sin factura (B)' }],
              apply: async (c, value) => D.set(inSet(`Clasificación ${L}`)(), value)
            },
            {
              key: `${kind}.tenantAccount`, type: 'choose',
              when: () => { const box = D.top() && D.top().querySelector(`fieldset[data-rent-line="${kind}"] [data-tenant-account-box]`); return Boolean(isSelected() && box && !box.hidden && box.offsetParent !== null); },
              ask: `${L}: el inquilino también es titular, ¿de qué cuenta suya salió el dinero?`,
              why: 'La app registra también el gasto del inquilino en esa cuenta.',
              options: async () => D.options(inSet(`Cuenta del inquilino (titular) (${L})`)()),
              apply: async (c, value) => D.set(inSet(`Cuenta del inquilino (titular) (${L})`)(), value)
            }
          );
        });
      }
      return steps;
    },
    summary: ctx => {
      const lines = [`Propiedad: ${ctx.labels.asset}`, `Mes: ${ctx.labels.month}`];
      Object.keys(ctx.a).filter(key => key.endsWith('.amount') && ctx.a[`${key.split('.')[0]}.selected`] !== 'no').forEach(key => {
        const kind = key.split('.')[0];
        lines.push(`${modalityTitle(kind)}: ${ctx.labels[key]} a ${ctx.labels[`${kind}.account`]}, el ${day(ctx.a[`${kind}.date`])}, por ${ctx.labels[`${kind}.method`].toLowerCase()}${ctx.a[`${kind}.days`] ? ` a ${ctx.a[`${kind}.days`]} días` : ''}, ${ctx.a[`${kind}.class`] === 'A' ? 'con factura' : 'sin factura'}`);
      });
      return { title: 'Voy a registrar este cobro', lines, note: 'Cada línea se guarda como un ingreso real en su cuenta.' };
    },
    commit: async () => {
      const dialog = D.top();
      await D.click($$('.modal-footer button', dialog).find(item => item.textContent.trim() === 'Registrar cobro'));
      // A smaller amount asks whether it is a partial payment: the summary already said so.
      const partial = await D.until(() => (D.top() && D.title(D.top()) === 'Pago parcial' ? D.top() : null), 1500).catch(() => null);
      if (partial) await D.click(partial.querySelector('[data-confirm-action]'));
      return { dialog };
    },
    success: ctx => `Listo: registré el cobro de ${ctx.labels.month} de ${ctx.labels.asset}.`
  });

  flow({
    id: 'rent.view', group: 'rent', kind: 'show', title: 'Ver un alquiler',
    hint: 'Contratos, meses, documentos y notas',
    keywords: ['ver alquiler', 'contrato', 'periodos', 'meses del alquiler'],
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿Qué alquiler querés ver?',
      why: 'Abro la ventana del alquiler, con sus pestañas Resumen, Períodos, Contratos, Documentos y Notas.',
      options: async () => (await assets(ctx)).filter(item => item.activeDeclarationId).map(item => ({ value: item.id, label: item.name })),
      empty: 'No hay inmuebles con un alquiler vigente.',
      apply: async (c, value) => openRentalWindow(c, value, 'resumen'),
      label: (value, c) => assetName(c, value)
    }],
    success: ctx => `Te abrí el alquiler de ${ctx.labels.asset}. En «Períodos» ves cada mes y su estado.`
  });

  flow({
    id: 'rent.adjust', group: 'rent', final: true, title: 'Actualizar el monto del alquiler',
    hint: 'Registrar un ajuste (aumento)',
    keywords: ['ajuste', 'aumento', 'actualizar alquiler', 'subir el alquiler', 'indice'],
    intro: 'Vamos a registrar un ajuste del alquiler. Abro la ventana del alquiler y el formulario «Actualizar alquiler», y lo completo con tus respuestas.',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué propiedad es el alquiler que se ajusta?',
      why: 'Solo aparecen los inmuebles con alquiler vigente.',
      options: async () => (await assets(ctx)).filter(item => item.activeDeclarationId).map(item => ({ value: item.id, label: item.name })),
      empty: 'No hay inmuebles con un alquiler vigente.',
      apply: async (c, value) => {
        const dialog = await openRentalWindow(c, value, 'resumen');
        await D.click($$('.rental-header button, button', dialog).find(item => item.textContent.trim() === 'Actualizar alquiler'));
        await D.until(() => (D.top() !== dialog ? D.top() : null), 8000);
      },
      label: (value, c) => assetName(c, value)
    }, {
      key: 'modality', type: 'choose', when: () => D.title(D.top()).startsWith('¿Qué modalidad'),
      ask: '¿Qué contrato se ajusta?', why: 'Este alquiler tiene más de una modalidad.',
      options: async () => $$('button', D.top()).filter(item => !item.classList.contains('modal-close') && !item.classList.contains('modal-back') && item.textContent.trim() && item.textContent.trim() !== 'Cancelar').map((item, index) => ({ value: String(index), label: item.textContent.trim() })),
      apply: async (c, value) => {
        const chooser = D.top();
        const buttons = $$('button', chooser).filter(item => !item.classList.contains('modal-close') && !item.classList.contains('modal-back') && item.textContent.trim() && item.textContent.trim() !== 'Cancelar');
        await D.click(buttons[Number(value)]);
        await D.dialog('Actualizar alquiler', 8000);
      }
    }, {
      key: 'method', type: 'choose', ask: '¿Cómo se calcula el ajuste?',
      why: 'Monto nuevo: escribís el alquiler nuevo. Porcentaje: el aumento en %. Índice: el valor actual y el base del índice.',
      options: async () => D.options(D.field(D.top(), 'Tipo de actualización')),
      apply: async (c, value) => D.set(D.field(D.top(), 'Tipo de actualización'), value)
    }, {
      key: 'effective', type: 'choose', ask: '¿Desde qué vencimiento rige el nuevo monto?',
      why: 'Los meses ya cobrados no cambian. Los marcados «retroactivo» son vencimientos pasados.',
      options: async () => D.options(D.field(D.top(), 'Fecha efectiva')),
      apply: async (c, value) => D.set(D.field(D.top(), 'Fecha efectiva'), value)
    }, {
      key: 'value', type: 'money', when: c => c.a.method === 'manual', ask: '¿Cuál es el nuevo monto del alquiler?', why: 'El monto mensual sin IVA.',
      apply: async (c, value) => D.set(D.field(D.top(), 'Nuevo alquiler', { prefix: true }), value)
    }, {
      key: 'value', type: 'number', decimals: true, when: c => c.a.method === 'percentage', ask: '¿De cuánto es el aumento, en porcentaje?', why: 'Por ejemplo 15 para un 15%.',
      apply: async (c, value) => D.set(D.field(D.top(), 'Porcentaje de aumento'), value)
    }, {
      key: 'index', type: 'number', decimals: true, when: c => c.a.method === 'index', ask: '¿Cuál es el valor actual del índice?', why: 'Lo publica el organismo del índice (por ejemplo el BCRA para el ICL).',
      apply: async (c, value) => D.set(D.field(D.top(), 'Valor de índice actual'), value)
    }, {
      key: 'base', type: 'number', decimals: true, when: c => c.a.method === 'index', ask: '¿Y el valor base del índice (el del inicio o el último ajuste)?', why: 'La app calcula el aumento como actual ÷ base.',
      apply: async (c, value) => D.set(D.field(D.top(), 'Valor de índice base'), value)
    }],
    summary: ctx => {
      const preview = D.top() ? D.errorText(null) : '';
      const lines = [`Propiedad: ${ctx.labels.asset}`, `Ajuste: ${ctx.labels.method}`, `Desde: ${ctx.labels.effective}`];
      if (ctx.a.value !== undefined) lines.push(ctx.a.method === 'manual' ? `Nuevo monto: ${ctx.labels.value}` : `Aumento: ${ctx.a.value}%`);
      if (ctx.a.index !== undefined) lines.push(`Índice actual ${ctx.a.index}, base ${ctx.a.base}`);
      const box = D.top() && D.top().querySelector('[data-condition-preview], .rental-condition-preview, [role=status]');
      if (box && box.textContent.trim()) lines.push(box.textContent.trim());
      return { title: 'Voy a guardar este ajuste', lines, note: preview || '' };
    },
    finalNote: 'Un ajuste guardado no se puede quitar desde el asistente: si te equivocás, se corrige cargando otro ajuste con el monto correcto.',
    commit: async () => {
      const dialog = D.top();
      const save = await D.until(() => { const button = $$('button', dialog).find(item => item.textContent.trim() === 'Guardar ajuste'); return button && !button.disabled ? button : null; }, 8000, 'La vista previa del ajuste no terminó de calcularse.');
      await D.click(save);
      return { dialog };
    },
    success: ctx => `Listo: guardé el ajuste del alquiler de ${ctx.labels.asset}.`
  });

  flow({
    id: 'rent.end', group: 'rent', final: true, title: 'Terminar un alquiler',
    hint: 'El inquilino se fue o el contrato terminó',
    keywords: ['terminar', 'finalizar', 'se fue', 'fin del contrato', 'rescindir'],
    intro: 'Vamos a finalizar un alquiler. Abro la ventana del alquiler y el formulario «Finalizar alquiler».',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿Qué alquiler termina?', why: 'Solo aparecen los inmuebles con alquiler vigente.',
      options: async () => (await assets(ctx)).filter(item => item.activeDeclarationId).map(item => ({ value: item.id, label: item.name })),
      empty: 'No hay inmuebles con un alquiler vigente.',
      apply: async (c, value) => {
        const dialog = await openRentalWindow(c, value, 'resumen');
        await D.click(dialog.querySelector('.rental-finish') || $$('button', dialog).find(item => item.textContent.trim() === 'Finalizar alquiler'));
        await D.dialog('Finalizar alquiler', 8000);
      },
      label: (value, c) => assetName(c, value)
    }, formDateStep('date', () => D.field(D.top(), 'Fecha de finalización'), '¿Qué día termina?',
      'Los meses sin cobrar posteriores a esa fecha se cancelan. Los cobros ya registrados se conservan.')],
    summary: ctx => {
      const preview = D.top() && D.top().querySelector('[data-end-preview]');
      return { title: 'Voy a finalizar este alquiler', lines: [`Propiedad: ${ctx.labels.asset}`, `Termina el: ${day(ctx.a.date)}`, ...(preview && preview.textContent.trim() ? [preview.textContent.trim()] : [])] };
    },
    finalNote: 'Finalizar un alquiler no se puede deshacer desde el asistente. Si te equivocás, se vuelve a declarar.',
    commit: async () => {
      const dialog = D.top();
      await D.sleep(600);
      await D.click(dialog.querySelector('[data-confirm-end]'));
      return { dialog };
    },
    success: ctx => `Listo: el alquiler de ${ctx.labels.asset} quedó finalizado el ${day(ctx.a.date)}.`
  });

  // ── Obligaciones ──

  flow({
    id: 'obl.pay', group: 'obl', title: 'Pagar una cuenta, impuesto o servicio',
    hint: 'Anotar que pagaste un vencimiento',
    keywords: ['pagar', 'pague', 'pagué', 'abl', 'expensas', 'luz', 'gas', 'agua', 'impuesto', 'servicio', 'vencimiento', 'seguro', 'inmobiliario'],
    intro: 'Vamos a registrar un pago. Te pregunto de qué bien es, qué cuenta, qué vencimiento y desde dónde pagaste. Voy abriendo la obligación y completando «Registrar pago» en la pantalla.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, payable, 'Te muestro solo los bienes que tienen cuentas por pagar.'),
      obligationStep(ctx, payable, '¿Qué cuenta pagaste?'),
      {
        ...occurrenceStep(ctx, payable, '¿Qué vencimiento pagaste?'),
        apply: async c => {
          const { obligation, occurrence } = await obligationPair(c);
          ObligationsPage.pay(obligation, occurrence);
          const dialog = await D.dialog('Registrar pago', 12000);
          if (!D.field(dialog, 'Importe pagado', { prefix: true })) throw new Error(dialog.textContent.replace('Registrar pago', '').trim() || 'Ese vencimiento no se puede pagar desde acá.');
        }
      },
      formMoneyStep('amount', () => D.field(D.top(), 'Importe pagado', { prefix: true }), '¿Cuánto pagaste?',
        'Si pagaste menos, queda como pago parcial y el resto sigue pendiente. No puede ser más de lo que falta.',
        { options: () => { const input = D.field(D.top(), 'Importe pagado', { prefix: true }); const value = input && MoneyInput.value(input); return value ? [{ value, label: `Todo lo que falta (${input.value})` }] : []; } }),
      {
        key: 'account', type: 'choose', ask: '¿Desde qué cuenta pagaste?',
        why: 'Solo aparecen cuentas de la moneda de la obligación. El importe se descuenta del saldo de esa cuenta. La primera es la sugerida.',
        options: async () => {
          const select = D.field(D.top(), 'Cuenta');
          const list = D.options(select);
          const selected = select && select.value;
          return [...list.filter(item => item.value === selected).map(item => ({ ...item, hint: 'Sugerida' })), ...list.filter(item => item.value !== selected)];
        },
        apply: async (c, value) => D.set(D.field(D.top(), 'Cuenta'), value)
      },
      formDateStep('date', () => D.field(D.top(), 'Fecha de pago'), '¿Qué día pagaste?', 'No puede ser una fecha futura.'),
      {
        key: 'category', type: 'choose', ask: '¿En qué categoría de gasto lo anoto?',
        why: 'Sirve para ver en qué se va el dinero. La primera es la que ya trae la obligación.',
        options: async () => {
          const select = D.field(D.top(), 'Categoría');
          const list = D.options(select);
          const selected = select && select.value;
          return [...list.filter(item => item.value === selected).map(item => ({ ...item, hint: 'La de la obligación' })), ...list.filter(item => item.value !== selected)];
        },
        apply: async (c, value) => D.set(D.field(D.top(), 'Categoría'), value)
      },
      formTextStep('notes', () => D.field(D.top(), 'Notas'), '¿Qué nota le pongo al pago?',
        'La nota es obligatoria: sirve para recordar el pago (por ejemplo, el número de comprobante).', { options: notesSuggestions(ctx, 'Pago de') })
    ],
    summary: ctx => ({
      title: 'Voy a registrar este pago',
      lines: [`Cuenta: ${ctx.labels.obligation}`, `${ctx.labels.occurrence}`, `Importe: ${ctx.labels.amount}`, `Desde: ${ctx.labels.account}`, `Fecha: ${day(ctx.a.date)}`, `Categoría: ${ctx.labels.category}`, `Nota: ${ctx.a.notes}`],
      note: 'Se crea un gasto real: baja el saldo de la cuenta y el vencimiento queda pagado.'
    }),
    commit: clickSave('Registrar pago'),
    success: ctx => `Listo: registré el pago de ${ctx.labels.obligation} por ${ctx.labels.amount}.`
  });

  flow({
    id: 'obl.resolve', group: 'obl', title: 'El inquilino pagó una cuenta',
    hint: 'Registrar el comprobante del inquilino',
    keywords: ['inquilino pago', 'inquilino pagó', 'pagó el inquilino', 'comprobante del inquilino', 'resolver', 'a cargo del inquilino'],
    intro: 'Vamos a registrar cuánto pagó el inquilino. Puede ser una parte o el total. El saldo de tus cuentas no cambia.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, resolvable, 'Te muestro los bienes con cuentas a cargo del inquilino que esperan su comprobante.'),
      obligationStep(ctx, resolvable, '¿Qué cuenta pagó el inquilino?'),
      {
        ...occurrenceStep(ctx, resolvable, '¿Qué vencimiento pagó?', 'tenantRemainingAmount'),
        apply: async c => {
          const { obligation, occurrence } = await obligationPair(c);
          ObligationsPage.showResolveModal(obligation, occurrence);
          await D.dialog('Resolver obligación', 12000);
        }
      },
      formSelectStep('tenant', 'select', '¿Qué inquilino la pagó?', 'Son los inquilinos del contrato de ese bien.', {
        options: async () => D.options(D.field(D.top(), 'Inquilino')),
        apply: async (c, value) => D.set(D.field(D.top(), 'Inquilino'), value)
      }),
      formMoneyStep('amount', () => D.field(D.top(), 'Importe pagado por el inquilino'), '¿Cuánto pagó?', 'El importe que figura en su comprobante.',
        { options: () => { const input = D.field(D.top(), 'Importe pagado por el inquilino'); const value = input && MoneyInput.value(input); return value ? [{ value, label: `Todo lo pendiente (${input.value})` }] : []; } }),
      formDateStep('date', () => D.field(D.top(), 'Fecha de resolución'), '¿Qué día lo registrás?', 'Normalmente hoy, el día que recibiste el comprobante.'),
      formTextStep('notes', () => D.field(D.top(), 'Notas'), '¿Qué nota le pongo?', 'Es obligatoria. Por ejemplo: «Pagó con comprobante 1234».',
        { options: notesSuggestions(ctx, 'El inquilino pagó') })
    ],
    summary: ctx => ({
      title: 'Voy a registrar que el inquilino pagó',
      lines: [`Cuenta: ${ctx.labels.obligation}`, ctx.labels.occurrence, `Inquilino: ${ctx.labels.tenant}`, `Importe: ${ctx.labels.amount}`, `Fecha: ${day(ctx.a.date)}`, `Nota: ${ctx.a.notes}`],
      note: 'Tus cuentas no cambian. Si falta una parte, el saldo seguirá pendiente.'
    }),
    commit: clickSave('Registrar resolución'),
    success: (ctx, saved) => `Registré un pago de ${ctx.labels.amount} del inquilino para ${ctx.labels.obligation}.${tenantBalanceMessage(saved)}`
  });

  flow({
    id: 'obl.create', group: 'obl', title: 'Agregar una cuenta a pagar (obligación)',
    hint: 'Un impuesto, servicio o expensa nuevo',
    keywords: ['nueva obligacion', 'agregar obligacion', 'nuevo impuesto', 'nuevo servicio', 'agregar expensas', 'cargar abl'],
    intro: 'Vamos a agregar una obligación: algo que se paga todos los meses (o cada tanto). Abro «Nueva obligación» y lo completo con tus respuestas.',
    start: async () => D.go('/obligations'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué bien es?', why: 'Si no corresponde a ningún bien (por ejemplo, un seguro personal), elegí «Ningún bien».',
      options: async () => [...(await assets(ctx)).map(item => ({ value: item.id, label: item.name })), { value: '', label: 'Ningún bien' }],
      apply: async (c, value) => {
        await showObligationsOf(value || '__none__');
        ObligationsPage.showCreateModal(null, value ? { assetId: value } : {});
        await D.dialog('Nueva obligación', 12000);
      },
      label: (value, c) => (value ? assetName(c, value) : 'Ningún bien')
    },
    formTextStep('name', () => D.field(D.top(), 'Nombre'), '¿Cómo se llama?', 'El nombre con el que la vas a reconocer en la lista.',
      { options: () => ['ABL', 'Expensas', 'Luz', 'Gas', 'Agua', 'Impuesto inmobiliario', 'Seguro', 'Internet'].map(value => ({ value, label: value })) }),
    formSelectStep('type', 'select', '¿Qué tipo de cuenta es?', 'Sirve para filtrar y ordenar.', {
      options: async () => D.options(D.field(D.top(), 'Tipo')),
      apply: async (c, value) => D.set(D.field(D.top(), 'Tipo'), value)
    }),
    formSelectStep('provider', 'select', '¿A quién se le paga?', 'Los proveedores se cargan en Configuración › Proveedor. Al elegirlo, se completa su categoría.', {
      options: async () => D.options(D.field(D.top(), 'Proveedor'), { keepEmpty: true }),
      apply: async (c, value) => D.set(D.field(D.top(), 'Proveedor'), value)
    }),
    formSelectStep('frequency', 'select', '¿Cada cuánto se paga?', '«Única vez» si es un solo pago.', {
      options: async () => D.options(D.field(D.top(), 'Frecuencia'), { keepEmpty: true }),
      apply: async (c, value) => D.set(D.field(D.top(), 'Frecuencia'), value)
    }),
    formDateStep('first', () => D.field(D.top(), 'Primer vencimiento'), '¿Cuándo vence la primera vez?', 'Desde esa fecha la app genera los vencimientos.',
      { more: [{ value: firstOfMonth(1), label: `1° del mes que viene (${day(firstOfMonth(1))})` }] }),
    formSelectStep('currency', 'select', '¿En qué moneda se paga?', 'Se paga desde cuentas de esta moneda.', {
      options: async () => D.options(D.field(D.top(), 'Moneda')),
      apply: async (c, value) => D.set(D.field(D.top(), 'Moneda'), value)
    }),
    formMoneyStep('amount', () => D.field(D.top(), 'Importe estimado'), '¿Cuánto sale aproximadamente?', 'Es un estimado; al pagar se anota el importe real.'),
    {
      key: 'responsible', type: 'choose', ask: '¿Quién la paga?',
      why: 'Si el bien está alquilado, puede pagarla el inquilino: en ese caso la app te pide su comprobante en vez del pago.',
      options: async () => {
        await D.sleep(400);
        return D.options(D.field(D.top(), 'Responsable'));
      },
      apply: async (c, value) => D.set(D.field(D.top(), 'Responsable'), value)
    }],
    summary: ctx => ({
      title: 'Voy a crear esta obligación',
      lines: [`Nombre: ${ctx.a.name}`, `Bien: ${ctx.labels.asset}`, `Tipo: ${ctx.labels.type}`, `Proveedor: ${ctx.labels.provider}`, `Frecuencia: ${ctx.labels.frequency}`, `Primer vencimiento: ${day(ctx.a.first)}`, `Importe estimado: ${ctx.labels.amount} (${ctx.a.currency})`, `La paga: ${ctx.labels.responsible}`],
      note: 'Desde ahí la app genera los vencimientos y te avisa antes de cada uno.'
    }),
    commit: clickSave('Crear obligación'),
    success: ctx => `Listo: agregué «${ctx.a.name}» a las obligaciones.`
  });

  flow({
    id: 'obl.revert', group: 'fix', final: true, title: 'Revertir un pago mal cargado',
    hint: 'Anular un pago de una cuenta',
    keywords: ['revertir', 'pago mal', 'anular pago', 'me equivoque en el pago', 'borrar pago'],
    intro: 'Vamos a revertir un pago registrado por error: se borra el gasto, el dinero vuelve al saldo de la cuenta y el vencimiento queda pendiente otra vez.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, withPayments, 'Te muestro los bienes con pagos registrados.'),
      obligationStep(ctx, withPayments, '¿De qué cuenta es el pago?'),
      {
        ...occurrenceStep(ctx, withPayments, '¿Qué vencimiento?', 'totalPaid'),
        apply: async c => {
          const { obligation, occurrence } = await obligationPair(c);
          ObligationsPage.revertFromOccurrence(obligation, occurrence, () => ObligationsPage.refresh());
          await D.until(() => (D.top() && /Revertir pago|¿Qué pago/.test(D.title(D.top())) ? D.top() : null), 12000);
        }
      },
      {
        key: 'payment', type: 'choose', when: () => D.title(D.top()).startsWith('¿Qué pago'),
        ask: 'Ese vencimiento tiene más de un pago. ¿Cuál revierto?', why: 'Se revierte un pago por vez.',
        options: async () => $$('button', D.top()).filter(item => /^Revertir el pago/.test(item.textContent.trim())).map((item, index) => ({ value: String(index), label: item.textContent.trim() })),
        apply: async (c, value) => {
          await D.click($$('button', D.top()).filter(item => /^Revertir el pago/.test(item.textContent.trim()))[Number(value)]);
          await D.dialog('Revertir pago', 10000);
        }
      },
      formTextStep('reason', () => D.top().querySelector('[data-undo-reason]'), '¿Por qué lo revertís?', 'El motivo es obligatorio y queda guardado en el historial del bien.',
        { options: () => [{ value: 'Pago cargado por error', label: '«Pago cargado por error»' }, { value: 'Importe equivocado', label: '«Importe equivocado»' }, { value: 'Cuenta equivocada', label: '«Cuenta equivocada»' }] })
    ],
    summary: ctx => ({ title: 'Voy a revertir este pago', lines: [`Cuenta: ${ctx.labels.obligation}`, ctx.labels.occurrence, `Motivo: ${ctx.a.reason}`], note: 'Se borra el gasto y el vencimiento vuelve a pendiente.' }),
    finalNote: 'Revertir un pago no se puede deshacer: si te equivocás, se vuelve a registrar con «Pagar una cuenta».',
    commit: async () => { const dialog = D.top(); await D.click(dialog.querySelector('[data-undo-confirm]')); return { dialog }; },
    success: ctx => `Listo: revertí el pago de ${ctx.labels.obligation}. El vencimiento quedó pendiente.`
  });

  flow({
    id: 'obl.void', group: 'fix', final: true, title: 'Anular lo que pagó el inquilino',
    hint: 'Si registraste mal el comprobante del inquilino',
    keywords: ['anular resolucion', 'anular lo del inquilino', 'inquilino no pago'],
    intro: 'Vamos a elegir el pago del inquilino que querés anular. Después de confirmar, se recalcula cuánto falta pagar.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, withResolution, 'Te muestro los bienes con pagos del inquilino registrados.'),
      obligationStep(ctx, withResolution, '¿Qué cuenta?'),
      {
        ...occurrenceStep(ctx, withResolution, '¿Qué vencimiento?', 'tenantPaidAmount'),
        apply: async c => { c.cache.receipts = (await obligationPair(c)).occurrence.resolutions || []; }
      },
      {
        key: 'receipt', type: 'choose', ask: '¿Qué pago del inquilino querés anular?', why: 'Los demás pagos quedan registrados.',
        options: async c => c.cache.receipts.map((item, i) => ({
          value: item.id, label: `Pago ${i + 1} · ${ObligationsPage.receiptLabel(item)}`, hint: item.notes
        })),
        apply: async c => {
          const { obligation, occurrence } = await obligationPair(c);
          const receipt = occurrence.resolutions.find(item => item.id === c.a.receipt);
          if (!receipt) throw new Error('Ese pago ya no está disponible.');
          ObligationsPage.voidResolution(obligation, occurrence, receipt);
          await D.dialog('Anular resolución', 10000);
        }
      },
      formTextStep('reason', () => D.top().querySelector('[data-undo-reason]'), '¿Por qué la anulás?', 'El motivo es obligatorio y queda en el historial.',
        { options: () => [{ value: 'Registrado por error', label: '«Registrado por error»' }, { value: 'El comprobante no era válido', label: '«El comprobante no era válido»' }] })
    ],
    summary: ctx => ({ title: 'Voy a anular el pago del inquilino', lines: [`Cuenta: ${ctx.labels.obligation}`, ctx.labels.occurrence, ctx.labels.receipt, `Motivo: ${ctx.a.reason}`] }),
    finalNote: 'No se puede deshacer automáticamente: si te equivocás, se vuelve a registrar con «El inquilino pagó una cuenta».',
    commit: async () => { const dialog = D.top(); await D.click(dialog.querySelector('[data-undo-confirm]')); return { dialog }; },
    success: (ctx, saved) => `Anulé el pago del inquilino de ${ctx.labels.obligation}.${tenantBalanceMessage(saved)}`
  });

  flow({
    id: 'obl.cancel', group: 'fix', final: true, title: 'Cancelar un vencimiento que no corresponde',
    hint: 'Un vencimiento que no hay que pagar',
    keywords: ['cancelar vencimiento', 'no corresponde', 'no hay que pagar'],
    intro: 'Vamos a cancelar un vencimiento que no se va a pagar. Solo se puede si no tiene pagos.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, cancellable, 'Te muestro los bienes con vencimientos sin pagos.'),
      obligationStep(ctx, cancellable, '¿De qué cuenta?'),
      {
        ...occurrenceStep(ctx, cancellable, '¿Qué vencimiento cancelo?', 'actualDueAmount'),
        apply: async c => {
          const card = await focusObligation(c.a.obligation);
          const { occurrence } = await obligationPair(c);
          const row = card && $$('div', card).find(item => item.firstElementChild && item.firstElementChild.textContent.startsWith(`${formatDate(occurrence.date)} · `));
          D.focus(row || card);
        }
      }
    ],
    summary: ctx => ({ title: 'Voy a cancelar este vencimiento', lines: [`Cuenta: ${ctx.labels.obligation}`, ctx.labels.occurrence], note: 'Deja de figurar como pendiente y no genera avisos.' }),
    finalNote: 'Un vencimiento cancelado no se puede volver a activar.',
    commit: async ctx => {
      const card = await focusObligation(ctx.a.obligation);
      const { occurrence } = await obligationPair(ctx);
      const row = card && $$('div', card).find(item => item.firstElementChild && item.firstElementChild.textContent.startsWith(`${formatDate(occurrence.date)} · `));
      await D.click(row && $$('button', row).find(item => item.textContent.trim() === 'Cancelar'));
      return {};
    },
    success: ctx => `Listo: cancelé el vencimiento de ${ctx.labels.obligation}.`
  });

  flow({
    id: 'obl.view', group: 'obl', kind: 'show', title: 'Ver las cuentas de un bien',
    hint: 'Impuestos, servicios y vencimientos',
    keywords: ['ver obligaciones', 'que tengo que pagar', 'cuentas del bien', 'vencimientos'],
    start: async () => D.go('/obligations'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué bien querés ver las cuentas?', why: 'Filtro la pantalla Obligaciones para que veas solo las de ese bien.',
      options: async () => [...(await assets(ctx)).map(item => ({ value: item.id, label: item.name })), { value: '__all__', label: 'Todas' }],
      apply: async (c, value) => showObligationsOf(value === '__all__' ? '' : value),
      label: (value, c) => (value === '__all__' ? 'Todas' : assetName(c, value))
    }],
    success: ctx => `Listo: estás viendo las obligaciones de ${ctx.labels.asset}. En cada una ves los vencimientos y los botones para pagar.`
  });

  // ── Movimientos ──

  const attributionStep = ctx => ({
    key: 'attribution', type: 'choose', optional: false,
    ask: '¿Corresponde a algún bien?',
    why: 'Sirve para el análisis económico de cada propiedad. No cambia los totales.',
    options: async () => [{ value: '', label: 'No, a ningún bien' }, ...(await assets(ctx)).map(item => ({ value: item.id, label: item.name }))],
    apply: async (c, value) => {
      if (!value) return;
      const dialog = D.top();
      const add = $$('button', dialog).find(item => item.textContent.trim().includes('Añadir atribución'));
      if (!dialog.querySelector('#attribution-asset-0') && add) await D.click(add);
      const select = await D.until(() => dialog.querySelector('[id^="attribution-asset-"]'), 4000);
      D.set(select, value);
      const amount = dialog.querySelector(`#attribution-amount-${select.id.split('-').pop()}`);
      if (amount && c.a.amount) D.set(amount, c.a.amount);
    },
    label: (value, c) => (value ? assetName(c, value) : 'Ningún bien')
  });

  const accountStep = (selector = '#transaction-account', ask = '¿De qué cuenta salió el dinero?') => formSelectStep('account', selector, ask,
    'El importe se toma en la moneda de esa cuenta.');

  flow({
    id: 'tx.expense', group: 'tx', title: 'Anotar un gasto',
    hint: 'Algo que pagaste (que no es un vencimiento)',
    keywords: ['gasto', 'gaste', 'gasté', 'compre', 'compré', 'anotar gasto', 'arreglo', 'reparacion'],
    intro: 'Vamos a anotar un gasto. Abro «Nueva transacción» en Inicio y lo completo con tus respuestas. Si es el pago de un impuesto o servicio cargado, mejor usá «Pagar una cuenta».',
    start: async () => openTransactionForm('expense'),
    steps: ctx => [
      accountStep(),
      formSelectStep('category', '#transaction-category', '¿En qué categoría va?', 'Sirve para ver en qué se gasta. Las subcategorías suman en su categoría.'),
      formMoneyStep('amount', '#transaction-amount', '¿Cuánto gastaste?', 'Escribí el número, por ejemplo 25000 o 25.000,50.'),
      formDateStep('date', '#transaction-date', '¿Qué día fue?', 'Por defecto, hoy.'),
      formTextStep('title', '#transaction-title', '¿Le pongo un título?', 'Si no, se usa el nombre de la categoría.', { optional: true, skipLabel: 'Sin título' }),
      { ...formSelectStep('classification', '#transaction-classification', '¿Es un gasto fijo o variable?', 'Fijo: se repite todos los meses (por ejemplo, el cable). Variable: es ocasional.'),
        options: async () => [{ value: 'variable', label: 'Variable (ocasional)' }, { value: 'fijo', label: 'Fijo (todos los meses)' }] },
      attributionStep(ctx)
    ],
    summary: ctx => ({ title: 'Voy a anotar este gasto', lines: [`Cuenta: ${ctx.labels.account}`, `Categoría: ${ctx.labels.category}`, `Importe: ${ctx.labels.amount}`, `Fecha: ${day(ctx.a.date)}`, ...(ctx.a.title ? [`Título: ${ctx.a.title}`] : []), `Tipo: ${ctx.labels.classification}`, `Bien: ${ctx.labels.attribution}`], note: 'Baja el saldo de la cuenta y suma a los gastos del mes.' }),
    commit: clickSave('Guardar'),
    success: ctx => `Listo: anoté el gasto de ${ctx.labels.amount}.`
  });

  flow({
    id: 'tx.income', group: 'tx', title: 'Anotar un ingreso',
    hint: 'Dinero que entró (que no es un alquiler)',
    keywords: ['ingreso', 'entro plata', 'entró plata', 'entro dinero', 'entró dinero', 'cobre', 'me pagaron', 'deposito'],
    intro: 'Vamos a anotar un ingreso. Si es el alquiler de un inmueble, mejor usá «Cobrar el alquiler de un mes», que lo deja vinculado al contrato.',
    start: async () => openTransactionForm('income'),
    steps: ctx => [
      accountStep('#transaction-account', '¿A qué cuenta entró el dinero?'),
      formMoneyStep('amount', '#transaction-amount', '¿Cuánto entró?', 'Escribí el número, por ejemplo 120000.'),
      formDateStep('date', '#transaction-date', '¿Qué día entró?', 'Por defecto, hoy.'),
      { ...formSelectStep('classification', '#transaction-classification', '¿Se facturó?', 'A = con factura (declarado). B = sin factura. Mixto = una parte y otra.'),
        options: async () => [{ value: 'A', label: 'Sí, con factura (A)' }, { value: 'B', label: 'No, sin factura (B)' }] },
      formTextStep('title', '#transaction-title', '¿Qué título le pongo?', 'Para reconocerlo en la lista, por ejemplo «Honorarios».', { optional: true, skipLabel: 'Sin título' }),
      attributionStep(ctx)
    ],
    summary: ctx => ({ title: 'Voy a anotar este ingreso', lines: [`Cuenta: ${ctx.labels.account}`, `Importe: ${ctx.labels.amount}`, `Fecha: ${day(ctx.a.date)}`, `Factura: ${ctx.labels.classification}`, ...(ctx.a.title ? [`Título: ${ctx.a.title}`] : []), `Bien: ${ctx.labels.attribution}`], note: 'Suma al saldo de la cuenta y a los ingresos del mes.' }),
    commit: clickSave('Guardar'),
    success: ctx => `Listo: anoté el ingreso de ${ctx.labels.amount}.`
  });

  flow({
    id: 'tx.refund', group: 'tx', title: 'Anotar un reembolso',
    hint: 'Te devolvieron dinero de un gasto',
    keywords: ['reembolso', 'devolvieron', 'devolucion', 'reintegro'],
    intro: 'Un reembolso es dinero que te devolvieron de un gasto: no cuenta como ingreso, reduce el gasto de su categoría.',
    start: async () => openTransactionForm('refund'),
    steps: ctx => [
      accountStep('#transaction-account', '¿A qué cuenta entró la devolución?'),
      formSelectStep('category', '#transaction-category', '¿De qué categoría era el gasto?', 'El reembolso resta del gasto de esa categoría.'),
      formMoneyStep('amount', '#transaction-amount', '¿Cuánto te devolvieron?', 'Escribí el número.'),
      formDateStep('date', '#transaction-date', '¿Qué día?', 'Por defecto, hoy.')
    ],
    summary: ctx => ({ title: 'Voy a anotar este reembolso', lines: [`Cuenta: ${ctx.labels.account}`, `Categoría: ${ctx.labels.category}`, `Importe: ${ctx.labels.amount}`, `Fecha: ${day(ctx.a.date)}`] }),
    commit: clickSave('Guardar'),
    success: ctx => `Listo: anoté el reembolso de ${ctx.labels.amount}.`
  });

  flow({
    id: 'tx.transfer', group: 'tx', title: 'Pasar dinero entre cuentas',
    hint: 'Una transferencia o un cambio de moneda',
    keywords: ['transferencia', 'transferir', 'pasar plata', 'mover plata', 'pasar dinero', 'mover dinero', 'cambiar dolares', 'compre dolares'],
    intro: 'Vamos a registrar un traspaso de dinero entre dos cuentas tuyas. No es gasto ni ingreso: solo cambian los saldos.',
    start: async () => openTransactionForm('transfer'),
    steps: ctx => [
      formSelectStep('from', '#transfer-from', '¿De qué cuenta sale el dinero?', 'La cuenta de origen.'),
      { ...formSelectStep('to', '#transfer-to', '¿A qué cuenta va?', 'Tiene que ser otra cuenta.'),
        options: async c => D.options(D.top().querySelector('#transfer-to')).filter(item => item.value !== c.a.from) },
      formMoneyStep('amount', '#transfer-amount', '¿Cuánto sale de la cuenta de origen?', 'En la moneda de la cuenta de origen.'),
      { ...formMoneyStep('received', '#transfer-received', '¿Cuánto llegó a la otra cuenta?', 'Las monedas son distintas: escribí lo que realmente se acreditó.'),
        when: () => { const field = D.top() && D.top().querySelector('#transfer-received'); return Boolean(field && field.offsetParent !== null); } },
      formDateStep('date', '#transfer-date', '¿Qué día fue?', 'No puede ser una fecha futura.'),
      formTextStep('title', '#transfer-title', '¿Le pongo un título?', 'Opcional.', { optional: true, skipLabel: 'Sin título' })
    ],
    summary: ctx => ({ title: 'Voy a registrar esta transferencia', lines: [`Desde: ${ctx.labels.from}`, `Hacia: ${ctx.labels.to}`, `Importe: ${ctx.labels.amount}`, ...(ctx.a.received ? [`Llegó: ${ctx.labels.received}`] : []), `Fecha: ${day(ctx.a.date)}`] }),
    commit: clickSave('Guardar'),
    success: () => 'Listo: registré la transferencia.'
  });

  flow({
    id: 'tx.month', group: 'tx', kind: 'show', title: 'Ver cómo va un mes',
    hint: 'Ingresos, gastos y ahorro',
    keywords: ['como va el mes', 'resumen', 'cuanto gaste', 'ahorro', 'balance'],
    start: async () => D.go('/home'),
    steps: () => [{
      key: 'month', type: 'choose', ask: '¿Qué mes querés ver?', why: 'Te llevo a Inicio en ese mes: arriba ves Ingresos, Gastos y Ahorro, y abajo cada movimiento.',
      options: async () => [0, -1, -2, 1].map(offset => { const value = firstOfMonth(offset).slice(0, 7); return { value, label: `${formatMonthLabel(value)}${offset === 0 ? ' (este mes)' : ''}` }; }),
      apply: async (c, value) => D.go(`/home?month=${value}`)
    }],
    success: ctx => `Listo: estás viendo ${ctx.labels.month} en Inicio.`
  });

  flow({
    id: 'tx.delete', group: 'fix', final: true, title: 'Borrar un movimiento mal cargado',
    hint: 'Un gasto o ingreso que no corresponde',
    saveLabel: 'Sí, eliminar', busyLabel: 'Eliminando…', failLabel: 'No se pudo eliminar', deletes: true,
    keywords: ['borrar movimiento', 'eliminar gasto', 'eliminar ingreso', 'borrar gasto', 'cargue mal', 'eliminar movimiento', 'borrar ingreso', 'eliminar reembolso', 'quitar gasto', 'quitar movimiento'],
    intro: 'Vamos a borrar un movimiento cargado por error. Los cobros de alquiler y los pagos de cuentas no se borran acá: se deshacen con sus propias opciones.',
    start: async () => D.go('/home'),
    steps: ctx => [{
      key: 'month', type: 'choose', ask: '¿De qué mes es el movimiento?', why: 'Así te muestro la lista de ese mes.',
      options: async () => [0, -1, -2].map(offset => { const value = firstOfMonth(offset).slice(0, 7); return { value, label: formatMonthLabel(value) }; }),
      apply: async (c, value) => D.go(`/home?month=${value}`)
    }, {
      key: 'tx', type: 'choose', ask: '¿Cuál borro?', why: 'Te muestro gastos, ingresos y reembolsos comunes de ese mes.',
      options: async () => {
        const list = await cached(ctx, `tx:${ctx.a.month}`, () => API.transactions.list(ctx.a.month));
        return list.filter(item => !item.isTransfer && !item.isRecurringInstance && !item.rentCollectionId && !item.mirrorRentCollectionId && !item.obligationOccurrenceId && item.status !== 'pending')
          .slice(0, 30).map(item => ({ value: item.id, label: `${item.titulo || item.title || 'Sin título'} — ${money(item.monto ?? item.amount, item.currency || item.currencyCode)}`, hint: day(item.fecha || item.date) }));
      },
      empty: 'No encontré movimientos comunes en ese mes.',
      apply: async (c, value) => {
        const list = c.cache[`tx:${c.a.month}`] || [];
        const tx = list.find(item => item.id === value);
        const categories = await cached(c, 'categories', () => API.categories.list());
        HomePage.showTransactionOptions(tx, Object.fromEntries(categories.map(item => [item.id, item])));
        await D.dialog('Transacción', 8000);
      }
    }],
    summary: ctx => ({ title: 'Voy a borrar este movimiento', lines: [ctx.labels.tx] }),
    finalNote: 'Un movimiento borrado no se puede recuperar: habría que cargarlo de nuevo.',
    // The real "Eliminar" asks its own confirmation: the person already confirmed here, so it is answered for them.
    commit: async () => { const dialog = D.top(); await pressDelete(dialog.querySelector('[data-transaction-delete]') || $$('.modal-footer button', dialog).find(item => item.textContent.trim() === 'Eliminar')); return { dialog }; },
    success: () => 'Listo: borré el movimiento.'
  });

  // ── Bienes ──

  flow({
    id: 'asset.create', group: 'asset', title: 'Agregar un bien',
    hint: 'Una propiedad o un vehículo nuevo',
    keywords: ['nuevo bien', 'bien mueble', 'agregar propiedad', 'nueva propiedad', 'compre un departamento', 'auto nuevo', 'agregar auto'],
    intro: 'Vamos a agregar un bien. Abro «Nuevo bien» y lo completo con tus respuestas.',
    start: async () => {
      await D.go('/assets');
      const button = $$('.page-header button').find(item => item.textContent.includes('Nuevo bien'));
      if (button) await D.click(button); else AssetsPage.showAssetModal();
      await D.dialog('Nuevo bien', 10000);
    },
    steps: ctx => [{
      key: 'kind', type: 'choose', ask: '¿Es una propiedad o un vehículo?', why: 'No se puede cambiar después de crear el bien.',
      options: async () => [{ value: 'immovable', label: 'Una propiedad (inmueble)' }, { value: 'movable', label: 'Un vehículo (mueble)' }],
      apply: async (c, value) => { D.set(D.field(D.top(), 'Clasificación'), value); await D.sleep(120); }
    },
    formSelectStep('owner', 'select', '¿Quién es el titular?', 'Los titulares se cargan en Configuración › Titular. Si son varios, después se pueden agregar con «Editar».', {
      options: async () => D.options(D.field(D.top(), 'Titular')),
      apply: async (c, value) => D.set(D.field(D.top(), 'Titular'), value)
    }),
    formTextStep('title', () => D.field(D.top(), 'Título'), '¿Cómo lo llamamos?', 'El nombre con el que lo vas a ver en la lista, por ejemplo «Güemes 4120».'),
    { ...formSelectStep('propertyKind', 'select', '¿Qué tipo de inmueble es?', 'Un local alquilado genera un contrato comercial; un galpón, industrial.'),
      when: c => c.a.kind === 'immovable',
      options: async () => D.options(D.field(D.top(), 'Tipo')).filter(item => item.value !== '__add-kind__'),
      apply: async (c, value) => D.set(D.field(D.top(), 'Tipo'), value) },
    { ...formTextStep('location', () => D.field(D.top(), 'Ubicación'), '¿Dónde queda?', 'La dirección. Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.a.kind === 'immovable' },
    { ...formTextStep('brand', () => D.field(D.top(), 'Marca'), '¿Qué marca y modelo es?', 'Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.a.kind === 'movable' },
    { ...formTextStep('plate', () => D.field(D.top(), 'Dominio'), '¿Cuál es la patente?', 'Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.a.kind === 'movable' },
    { ...formTextStep('mileage', () => D.field(D.top(), 'KMs'), '¿Cuántos kilómetros tiene?', 'Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.extendedFields && c.a.kind === 'movable' },
    { ...formTextStep('color', () => D.field(D.top(), 'Color'), '¿De qué color es?', 'Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.extendedFields && c.a.kind === 'movable' },
    { ...formTextStep('notes', () => D.field(D.top(), 'Notas'), '¿Querés agregar una nota?', 'Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.extendedFields }
    ],
    summary: ctx => ({ title: 'Voy a crear este bien', lines: [`Nombre: ${ctx.a.title}`, `Tipo: ${ctx.labels.kind}${ctx.labels.propertyKind ? ` · ${ctx.labels.propertyKind}` : ''}`, `Titular: ${ctx.labels.owner}`,
      ...Object.entries({ location: 'Ubicación', brand: 'Marca', plate: 'Patente', mileage: 'Kilómetros', color: 'Color', notes: 'Notas' })
        .filter(([key]) => ctx.a[key]).map(([key, label]) => `${label}: ${ctx.a[key]}`)] }),
    commit: clickSave('Crear bien'),
    success: ctx => `Listo: agregué «${ctx.a.title}» a tus bienes.`
  });

  flow({
    id: 'asset.view', group: 'asset', kind: 'show', title: 'Ver la ficha de un bien',
    hint: 'Datos, cuentas, alquiler y economía',
    keywords: ['ficha', 'ver bien', 'ver propiedad', 'datos de la propiedad'],
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿Qué bien querés ver?', why: 'Abro su ficha: datos, obligaciones, alquiler, documentos y la economía del bien.',
      options: async () => (await assets(ctx)).map(item => ({ value: item.id, label: item.name, hint: item.type === 'immovable' ? (item.activeDeclarationId ? 'Alquilado' : 'Inmueble') : 'Vehículo' })),
      apply: async (c, value) => { await focusAssetCard(value); AssetsPage.showDetails(value); await D.dialog(assetName(c, value) || /.*/, 12000); },
      label: (value, c) => assetName(c, value)
    }],
    success: ctx => `Te abrí la ficha de ${ctx.labels.asset}.`
  });

  flow({
    id: 'asset.history', group: 'asset', kind: 'show', title: 'Ver el historial de un bien',
    hint: 'Pagos, cobros y comprobantes por mes',
    keywords: ['historial', 'que pague de', 'movimientos del bien', 'comprobantes'],
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué bien?', why: 'El historial muestra mes a mes los pagos, cobros y comprobantes.',
      options: async () => (await assets(ctx)).map(item => ({ value: item.id, label: item.name })),
      apply: async (c, value) => { await focusAssetCard(value); AssetHistory.open(value); await D.dialog('Historial', 12000); },
      label: (value, c) => assetName(c, value)
    }],
    success: ctx => `Te abrí el historial de ${ctx.labels.asset}. Arriba podés cambiar el año y el mes.`
  });

  flow({
    id: 'asset.note', group: 'asset', title: 'Anotar una nota en un bien',
    hint: 'Algo para recordar de una propiedad',
    keywords: ['nota', 'anotar', 'recordar', 'apunte'],
    intro: 'Vamos a dejar una nota en la ficha de un bien.',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿En qué bien dejo la nota?', why: 'La nota queda en la ficha del bien, con la fecha de hoy.',
      options: async () => (await assets(ctx)).map(item => ({ value: item.id, label: item.name })),
      apply: async (c, value) => {
        await focusAssetCard(value);
        AssetsPage.showDetails(value);
        const dialog = await D.dialog(assetName(c, value) || /.*/, 12000);
        const box = await D.until(() => dialog.querySelector('textarea[aria-label="Texto de la nota"]'), 10000);
        D.spot(box);
      },
      label: (value, c) => assetName(c, value)
    },
    formTextStep('noteTitle', () => D.field(D.top(), 'Título de la nota'), '¿Le pongo un título?', 'Opcional.', { optional: true, skipLabel: 'Sin título' }),
    formTextStep('note', () => D.field(D.top(), 'Texto de la nota'), '¿Qué querés anotar?', 'Escribilo con tus palabras.')],
    summary: ctx => ({ title: 'Voy a guardar esta nota', lines: [`Bien: ${ctx.labels.asset}`, ...(ctx.a.noteTitle ? [`Título: ${ctx.a.noteTitle}`] : []), `Nota: ${ctx.a.note}`] }),
    commit: async () => { await D.click(D.button(D.top(), 'Añadir nota')); return { stays: true }; },
    success: ctx => `Listo: guardé la nota en ${ctx.labels.asset}.`
  });

  // ── Personas, cuentas y categorías ──

  const entityFlow = (role, section, title, noun, keywords) => flow({
    id: `entity.${role}`, group: 'setup', title: `Agregar ${title}`,
    hint: role === 'tenant' ? 'Alguien que alquila' : role === 'owner' ? 'El dueño de bienes o cuentas' : 'A quién le pagás servicios',
    keywords,
    intro: `Vamos a agregar ${title}. Abro el formulario en Configuración y lo completo con tus respuestas.`,
    start: async () => {
      await D.go(`/settings?section=${section}`);
      const button = await D.until(() => $$('.settings-section-heading button.btn-primary, .settings-panel button.btn-primary').find(item => item.textContent.trim().startsWith('Agregar')), 8000);
      await D.click(button);
      await D.dialog(/^Nuevo /, 10000);
    },
    steps: ctx => {
      const dialog = D.top();
      const hasOrigin = Boolean(dialog && dialog.querySelector('[data-entity-origin]'));
      const steps = [];
      if (hasOrigin) {
        steps.push({
          key: 'origin', type: 'choose', ask: `¿Ya está cargado en la app con otro rol?`,
          why: 'Por ejemplo, un titular que también alquila. Si ya está, le agrego el rol sin duplicarlo.',
          options: async () => D.options(D.top().querySelector('[data-entity-origin]')),
          apply: async (c, value) => D.set(D.top().querySelector('[data-entity-origin]'), value)
        }, {
          key: 'existing', type: 'choose', when: c => c.a.origin === 'existing', ask: '¿Quién es?', why: 'Se mantiene el mismo registro.',
          options: async () => D.options(D.top().querySelector('[data-existing-entity]')),
          apply: async (c, value) => D.set(D.top().querySelector('[data-existing-entity]'), value)
        });
      }
      const fresh = c => c.a.origin !== 'existing';
      const kindSelect = () => $$('select', D.top()).find(item => !item.dataset.entityOrigin && !item.dataset.existingEntity && !(item.closest('[data-existing-picker]')));
      steps.push(
        { key: 'kind', type: 'choose', when: fresh, ask: `¿Es una persona o una empresa?`, why: 'Según lo que elijas te pido nombre y apellido, o razón social.',
          options: async () => [{ value: 'person', label: 'Una persona' }, { value: 'entity', label: 'Una empresa u organización' }],
          apply: async (c, value) => D.set(kindSelect(), value) },
        { ...formTextStep('firstName', () => D.field(D.top(), 'Nombre'), '¿Cuál es el nombre?', 'Solo el nombre de pila.'), when: c => fresh(c) && c.a.kind === 'person' },
        { ...formTextStep('lastName', () => D.field(D.top(), 'Apellido'), '¿Y el apellido?', 'Obligatorio.'), when: c => fresh(c) && c.a.kind === 'person' },
        { ...formTextStep('dni', () => D.field(D.top(), 'DNI'), '¿Tenés el DNI?', 'Solo números y puntos. Opcional.', { optional: true, skipLabel: 'No lo tengo' }), when: c => fresh(c) && c.a.kind === 'person' },
        { ...formTextStep('business', () => D.field(D.top(), 'Razón social'), '¿Cuál es la razón social?', 'El nombre de la empresa.'), when: c => fresh(c) && c.a.kind === 'entity' },
        { ...formTextStep('taxId', () => D.field(D.top(), 'CUIL/CUIT'), '¿Tenés el CUIT?', 'Opcional.', { optional: true, skipLabel: 'No lo tengo' }), when: c => fresh(c) && c.a.kind === 'entity' },
        { ...formTextStep('phone', () => D.field(D.top(), 'Teléfono'), '¿Un teléfono de contacto?', 'Opcional.', { optional: true, skipLabel: 'No lo tengo' }), when: fresh }
      );
      if (ctx.extendedFields) steps.push(
        { ...formTextStep('email', () => D.field(D.top(), 'Correo electrónico'), '¿Un correo electrónico de contacto?', 'Opcional.', { optional: true }), when: fresh },
        { ...formTextStep('address', () => D.field(D.top(), 'Dirección'), '¿Cuál es la dirección de la organización?', 'Opcional.', { optional: true }), when: c => fresh(c) && c.a.kind === 'entity' },
        { ...formTextStep('notes', () => D.field(D.top(), 'Notas generales'), '¿Querés agregar alguna nota?', 'Opcional.', { optional: true }), when: fresh }
      );
      if (role === 'provider') {
        steps.push({
          key: 'categories', type: 'multi', when: fresh, ask: '¿Qué tipo de gastos te cobra?', why: 'Elegí al menos una categoría. La primera se usa al crear sus obligaciones.',
          options: async () => $$('.category-multiselect input[type=checkbox]', D.top()).map(input => ({ value: input.value, label: input.parentElement.textContent.trim() })),
          empty: 'No hay categorías de gasto. Primero creá una con «Agregar una categoría».',
          apply: async (c, value) => $$('.category-multiselect input[type=checkbox]', D.top()).forEach(input => D.set(input, value.includes(input.value)))
        });
      }
      return steps;
    },
    summary: ctx => {
      if (ctx.a.origin === 'existing') return { title: `Voy a agregar este ${noun}`, lines: [`${ctx.labels.existing} pasa a figurar también como ${noun}.`] };
      const name = ctx.a.kind === 'person' ? `${ctx.a.firstName} ${ctx.a.lastName}` : ctx.a.business;
      return { title: `Voy a agregar este ${noun}`, lines: [`Nombre: ${name}`,
        ...Object.entries({ dni: 'DNI', taxId: 'CUIT', phone: 'Teléfono', email: 'Correo electrónico', address: 'Dirección', notes: 'Notas' })
          .filter(([key]) => ctx.a[key]).map(([key, label]) => `${label}: ${ctx.a[key]}`),
        ...(ctx.labels.categories ? [`Categorías: ${ctx.labels.categories}`] : [])] };
    },
    inverse: (entry, ctx) => {
      const p = AssistantInverse.parts(entry.url);
      if (entry.method !== 'PUT' || p[0] !== 'owners' || ctx.a.origin !== 'existing') return undefined;
      const before = (ctx.cache.entityBefore || {});
      return { label: 'quitarle el rol agregado', run: () => API.owners.update(p[1], { roles: before.roles || ['owner'] }) };
    },
    beforeCommit: async ctx => {
      if (ctx.a.origin === 'existing') ctx.cache.entityBefore = (await API.owners.list()).find(item => item.id === ctx.a.existing) || null;
    },
    commit: async () => {
      const dialog = D.top();
      const buttons = $$('.modal-footer button.btn-primary', dialog);
      await D.click(buttons[buttons.length - 1]);
      return { dialog };
    },
    success: () => `Listo: quedó cargado el ${noun}.`
  });
  entityFlow('tenant', 'tenants', 'un inquilino', 'inquilino', ['inquilino nuevo', 'agregar inquilino', 'cargar inquilino', 'nuevo inquilino']);
  entityFlow('owner', 'owners', 'un titular', 'titular', ['titular nuevo', 'agregar titular', 'dueño', 'propietario']);
  entityFlow('provider', 'providers', 'un proveedor', 'proveedor', ['proveedor', 'agregar proveedor', 'empresa de servicios', 'administracion']);

  flow({
    id: 'account.create', group: 'setup', title: 'Agregar una cuenta',
    hint: 'Un banco, efectivo o billetera',
    keywords: ['cuenta nueva', 'agregar cuenta', 'banco', 'caja', 'efectivo', 'billetera'],
    intro: 'Vamos a agregar una cuenta: un lugar donde está el dinero (banco, efectivo, billetera).',
    start: async () => {
      await D.go('/settings?section=accounts');
      const button = await D.until(() => $$('.settings-panel button.btn-primary, button.btn-primary').find(item => item.textContent.trim() === 'Agregar cuenta'), 8000);
      await D.click(button);
      await D.dialog('Nueva cuenta', 10000);
    },
    steps: () => [
      formTextStep('name', '#account-name', '¿Cómo se llama la cuenta?', 'Por ejemplo «Banco Nación pesos» o «Efectivo».'),
      {
        key: 'currency', type: 'choose', ask: '¿En qué moneda está?', why: 'Cada cuenta tiene una sola moneda.',
        options: async () => [{ value: 'ARS', label: 'Pesos (ARS)' }, { value: 'USD', label: 'Dólares (USD)' }, { value: 'EUR', label: 'Euros (EUR)' }],
        apply: async (c, value) => {
          const dialog = D.top();
          const trigger = dialog.querySelector('#account-currency');
          if (trigger && trigger.tagName === 'SELECT') return D.set(trigger, value);
          if (trigger) await D.click(trigger);
          await D.click(await D.until(() => dialog.querySelector(`.currency-option[data-currency="${value}"]`), 3000));
          D.spot(trigger);
          return undefined;
        }
      },
      formSelectStep('owner', '#account-owner', '¿De quién es la cuenta?', 'El titular de la cuenta. Sirve para el IVA y para sugerir cuentas al pagar.', { options: async () => D.options(D.top().querySelector('#account-owner'), { keepEmpty: true }) })
    ],
    summary: ctx => ({ title: 'Voy a crear esta cuenta', lines: [`Nombre: ${ctx.a.name}`, `Moneda: ${ctx.labels.currency}`, `Titular: ${ctx.labels.owner}`], note: 'El saldo se muestra cuando la concilies (Configuración › Cuentas › Conciliar saldo).' }),
    commit: clickSave('Crear cuenta'),
    success: ctx => `Listo: creé la cuenta «${ctx.a.name}».`
  });

  flow({
    id: 'category.create', group: 'setup', title: 'Agregar una categoría',
    hint: 'Para clasificar gastos',
    keywords: ['categoria', 'nueva categoria', 'clasificar'],
    intro: 'Vamos a agregar una categoría de gastos.',
    start: async () => {
      await D.go('/settings?section=categories');
      const button = await D.until(() => $$('.settings-panel button.btn-primary, .page-header button.btn-primary').find(item => item.textContent.includes('Nueva')), 8000);
      await D.click(button);
      await D.dialog('Nueva categoría', 10000);
    },
    steps: () => [
      formTextStep('name', () => $('input.form-control', D.top()), '¿Cómo se llama?', 'Por ejemplo «Mantenimiento» o «Seguros».'),
      formSelectStep('parent', 'select', '¿Va dentro de otra categoría?', 'Si la ponés dentro de otra, suma en esa categoría.', {
        options: async () => D.options($('select', D.top()), { keepEmpty: true }),
        apply: async (c, value) => D.set($('select', D.top()), value)
      })
    ],
    summary: ctx => ({ title: 'Voy a crear esta categoría', lines: [`Nombre: ${ctx.a.name}`, `Dentro de: ${ctx.labels.parent}`] }),
    commit: clickSave('Crear'),
    success: ctx => `Listo: creé la categoría «${ctx.a.name}».`
  });

  flow({
    id: 'logs.view', group: 'fix', kind: 'show', title: 'Ver todo lo que se hizo',
    hint: 'El registro de actividad (Logs)',
    keywords: ['logs', 'registro', 'que hice', 'actividad', 'historial de acciones'],
    start: async () => D.go('/logs'),
    steps: () => [],
    success: () => 'Te llevé a Logs: ahí está todo lo que se hizo, de lo más nuevo a lo más viejo. Los pagos, resoluciones y cobros tienen un botón «Deshacer».'
  });

  // ── Avisos: what is pending, and the flow that solves each one ──

  const ALERT_FLOWS = {
    obligation_due: alert => ({ flow: 'obl.pay', preset: { asset: alert.assetId || '__none__', obligation: alert.obligationId, occurrence: alert.occurrenceId } }),
    obligation_overdue: alert => ({ flow: 'obl.pay', preset: { asset: alert.assetId || '__none__', obligation: alert.obligationId, occurrence: alert.occurrenceId } }),
    partial_payment: alert => ({ flow: 'obl.pay', preset: { asset: alert.assetId || '__none__', obligation: alert.obligationId, occurrence: alert.occurrenceId } }),
    tenant_obligation_pending: alert => ({ flow: 'obl.resolve', preset: { asset: alert.assetId || '__none__', obligation: alert.obligationId, occurrence: alert.occurrenceId } }),
    rent_due: alert => ({ flow: 'rent.collect', preset: { asset: alert.assetId, month: alert.monthKey, contractId: alert.contractId, occurrenceId: alert.rentOccurrenceId } }),
    cheque_due: alert => ({ flow: 'alert.cheque', preset: { alert: alert.id } }),
    transaction_cheque_due: alert => ({ flow: 'alert.confirmCheque', preset: { alert: alert.id } })
  };

  async function alertCard(id) {
    await D.go('/avisos');
    const card = await D.until(() => $(`article.alert-item[data-alert-id="${CSS.escape(id)}"]`), 8000).catch(() => null);
    D.focus(card);
    return card;
  }

  flow({
    id: 'alerts.review', group: 'alerts', kind: 'route', title: 'Ver qué tengo pendiente',
    hint: 'Vencimientos, cobros y comprobantes',
    keywords: ['pendiente', 'avisos', 'que tengo', 'que debo', 'vencido', 'atrasado'],
    start: async () => D.go('/avisos'),
    steps: ctx => [{
      key: 'alert', type: 'choose', ask: 'Esto es lo que tenés pendiente. ¿Qué querés resolver?',
      why: 'Están ordenados por fecha. Al elegir uno, te guío para resolverlo.',
      options: async () => {
        const list = await cached(ctx, 'alerts', () => API.alerts.list());
        ctx.cache.alertMap = Object.fromEntries(list.map(item => [item.id, item]));
        return list.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 14).map(item => ({
          value: item.id,
          label: item.title || item.message,
          hint: `${item.date ? `${item.date < today() ? 'Vencido · ' : ''}${day(item.date)} · ` : ''}${item.responsibility === 'tenant' ? 'A cargo del inquilino' : 'A tu cargo'}${item.message && item.title ? ` · ${item.message}` : ''}`
        }));
      },
      empty: '¡Está todo al día! No hay avisos pendientes.',
      apply: async (c, value) => alertCard(value),
      label: (value, c) => ((c.cache.alertMap || {})[value] || {}).title || 'Aviso'
    }],
    // After choosing, the runner jumps into the flow that solves the alert (with its data already chosen).
    route: ctx => {
      const alert = (ctx.cache.alertMap || {})[ctx.a.alert];
      if (!alert) return null;
      const target = ALERT_FLOWS[alert.type];
      if (target) return target(alert);
      const tips = {
        document_pending: 'Ese pago no tiene comprobante. En el aviso tocá «Adjuntar comprobante» y elegí el archivo (foto o PDF).',
        contract_expiry: 'Ese contrato está por vencer. Si se renueva, conviene actualizar el alquiler; si termina, usá «Terminar un alquiler».',
        rent_adjustment_due: 'Se acerca un ajuste del alquiler. Cuando tengas el nuevo monto, usá «Actualizar el monto del alquiler».',
        card_installment_due: 'Es una cuota de tarjeta. En el aviso tocá «Contabilizar cuota» y confirmá el importe.',
        credit_installment_upcoming: 'Es una cuota de una compra con crédito que se acerca. No hay que hacer nada: se anota sola en su fecha.',
        account_forecast: 'Una cuenta podría quedarse sin saldo para un pago próximo. Revisá Configuración › Cuentas o pasá dinero con «Pasar dinero entre cuentas».'
      };
      return { text: tips[alert.type] || 'Te marqué el aviso en la pantalla: sus botones te llevan a resolverlo.' };
    }
  });

  flow({
    id: 'alert.cheque', group: 'alerts', hidden: true, title: 'Marcar un cheque como cobrado',
    intro: 'Vamos a marcar como cobrado el cheque de un alquiler.',
    start: async () => D.go('/avisos'),
    steps: () => [{
      key: 'alert', type: 'choose', ask: '¿Qué cheque?', why: 'Elegí el aviso del cheque.',
      options: async () => (await API.alerts.list()).filter(item => item.type === 'cheque_due').map(item => ({ value: item.id, label: item.title || item.message, hint: item.message })),
      apply: async (c, value) => {
        const card = await alertCard(value);
        await D.click(card && card.querySelector('.alert-item-primary'));
        await D.dialog('Marcar cheque como cobrado', 8000);
      }
    }],
    summary: ctx => ({ title: 'Voy a marcar el cheque como cobrado', lines: [ctx.labels.alert] }),
    commit: async () => { const dialog = D.top(); await D.click(dialog.querySelector('[data-confirm-action]')); return { dialog }; },
    success: () => 'Listo: el cheque quedó marcado como cobrado.'
  });

  flow({
    id: 'alert.confirmCheque', group: 'alerts', hidden: true, title: 'Confirmar la imputación de un cheque',
    intro: 'Vamos a confirmar una cuota con cheque: desde ahora cuenta en los totales de su mes.',
    start: async () => D.go('/avisos'),
    steps: () => [{
      key: 'alert', type: 'choose', ask: '¿Qué cuota?', why: 'Elegí el aviso de la cuota.',
      options: async () => (await API.alerts.list()).filter(item => item.type === 'transaction_cheque_due').map(item => ({ value: item.id, label: item.title || item.message, hint: item.message })),
      apply: async (c, value) => {
        const card = await alertCard(value);
        await D.click(card && card.querySelector('.alert-item-primary'));
        await D.dialog('Confirmar imputación', 8000);
      }
    }],
    summary: ctx => ({ title: 'Voy a confirmar esta cuota', lines: [ctx.labels.alert] }),
    commit: async () => { const dialog = D.top(); await D.click(dialog.querySelector('[data-confirm-action]')); return { dialog }; },
    success: () => 'Listo: la cuota quedó confirmada.'
  });

  // ── Eliminar: every object the screens let you delete ──
  // Each case lists only what can be deleted (when the app can know it beforehand), marks it on the real screen,
  // explains what is deleted and that it cannot be undone, and then presses the real "Eliminar" of the screen. That
  // button now asks its own confirmation: the person already said "Sí, eliminar" in the conversation, so the
  // assistant answers that dialog for them (never asks twice). The server rules still apply: when it refuses (for
  // example, a record still in use), the reason is shown and nothing changes.

  // Presses a real "Eliminar" and then the "Sí, eliminar" of the confirmation it opens on top.
  async function pressDelete(button) {
    if (!button) throw new Error('No encontré el botón «Eliminar» en la pantalla.');
    const below = D.top();
    await D.click(button);
    const confirm = await D.until(() => {
      const top = D.top();
      return top && top !== below ? top.querySelector('[data-confirm-action]') : null;
    }, 8000, 'No se abrió la confirmación de la app.');
    await D.sleep(D.reduced() ? 0 : 300);
    await D.click(confirm);
  }

  const DELETE_COMMON = {
    saveLabel: 'Sí, eliminar',
    busyLabel: 'Eliminando…',
    failLabel: 'No se pudo eliminar',
    final: true,
    deletes: true
  };
  const deleteKeywords = nouns => nouns.flatMap(noun => ['eliminar', 'borrar', 'quitar', 'dar de baja'].map(verb => `${verb} ${noun}`));

  async function focusIn(selector, timeout = 6000) {
    const el = await D.until(() => $(selector), timeout).catch(() => null);
    D.focus(el);
    return el;
  }

  // Ids used somewhere the server checks before deleting a person or organization (what the app can see from here).
  async function entityIdsInUse(ctx) {
    return cached(ctx, 'entitiesInUse', async () => {
      const [accountList, assetList, obligationList] = await Promise.all([
        API.accounts.list().catch(() => []), assets(ctx).catch(() => []), API.obligations.list().catch(() => [])
      ]);
      const used = new Set();
      accountList.forEach(item => item.ownerId && used.add(item.ownerId));
      assetList.forEach(item => (item.owners || []).forEach(owner => owner && owner.id && used.add(owner.id)));
      obligationList.forEach(item => [item.providerEntityId, item.responsibleEntityId, item.responsibleThirdEntityId].forEach(id => id && used.add(id)));
      return used;
    });
  }

  const ROLE_NOUNS = { tenant: 'inquilino', owner: 'titular', provider: 'proveedor' };
  const ROLE_PLURALS = { tenant: 'inquilinos', owner: 'titulares', provider: 'proveedores' };
  // Minor units → amount (same rule as Configuración › Cuentas when it is loaded).
  const fromMinor = (minor, currency) => (typeof ledgerAmount === 'function' ? ledgerAmount(minor, currency) : Number(minor) / 100);

  const entityDeleteFlow = (role, section, article, keywords) => flow({
    ...DELETE_COMMON,
    id: `entity.${role}.delete`, group: 'setup', title: `Eliminar ${article} ${ROLE_NOUNS[role]}`,
    hint: role === 'provider' ? 'Una persona u organización que ya no te cobra' : `Un ${ROLE_NOUNS[role]} cargado de más o por error`,
    keywords,
    intro: `Vamos a eliminar ${article} ${ROLE_NOUNS[role]}. Solo te muestro los que se pueden eliminar: si figura en cuentas, bienes, alquileres, obligaciones o documentos, primero hay que quitarlo de ahí.`,
    start: async () => D.go(`/settings?section=${section}`),
    steps: ctx => [{
      key: 'entity', type: 'choose', ask: `¿A qué ${ROLE_NOUNS[role]} elimino?`,
      why: 'Queda marcado en la pantalla. Se elimina el registro completo (con todos sus roles).',
      options: async () => {
        const [list, used] = await Promise.all([owners(ctx), entityIdsInUse(ctx)]);
        return list.filter(item => (item.roles || ['owner']).includes(role) && !used.has(item.id))
          .sort((a, b) => String(a.name).localeCompare(String(b.name)))
          .map(item => ({ value: item.id, label: item.name, hint: (item.roles || ['owner']).length > 1 ? `También es ${(item.roles || []).filter(r => r !== role).map(r => ROLE_NOUNS[r] || r).join(' y ')}` : '' }));
      },
      empty: `No hay ${ROLE_PLURALS[role]} que se puedan eliminar: los que figuran en cuentas, bienes u obligaciones se tienen que quitar de ahí primero.`,
      apply: async (c, value) => { await D.go(`/settings?section=${section}`); await focusIn(`article[data-entity-id="${CSS.escape(value)}"]`); },
      label: (value, c) => ((c.cache.owners || []).find(item => item.id === value) || {}).name || ''
    }],
    summary: ctx => {
      const entity = (ctx.cache.owners || []).find(item => item.id === ctx.a.entity) || {};
      const others = (entity.roles || []).filter(r => r !== role);
      return {
        title: `Voy a eliminar este ${ROLE_NOUNS[role]}`,
        lines: [`${ROLE_NOUNS[role][0].toUpperCase()}${ROLE_NOUNS[role].slice(1)}: ${ctx.labels.entity}`, ...(others.length ? [`También figura como ${others.map(r => ROLE_NOUNS[r] || r).join(' y ')}: se elimina el registro completo.`] : [])],
        note: 'Si la app encuentra que todavía está en uso (por ejemplo, en un alquiler o un documento), no lo elimina y te digo por qué.'
      };
    },
    finalNote: 'Eliminar un registro no se puede deshacer: si te equivocás, hay que volver a cargarlo.',
    commit: async ctx => {
      const card = await focusIn(`article[data-entity-id="${CSS.escape(ctx.a.entity)}"]`);
      await pressDelete(card && card.querySelector('[data-entity-delete]'));
      return {};
    },
    success: ctx => `Listo: eliminé a «${ctx.labels.entity}».`
  });
  entityDeleteFlow('tenant', 'tenants', 'un', deleteKeywords(['inquilino', 'inquilina']));
  entityDeleteFlow('owner', 'owners', 'un', deleteKeywords(['titular', 'dueño', 'propietario']));
  entityDeleteFlow('provider', 'providers', 'un', deleteKeywords(['proveedor', 'empresa', 'organizacion', 'persona']));

  flow({
    ...DELETE_COMMON,
    id: 'asset.delete', group: 'asset', title: 'Eliminar un bien',
    hint: 'Una propiedad o vehículo cargado por error',
    keywords: deleteKeywords(['bien', 'propiedad', 'inmueble', 'vehiculo', 'auto', 'departamento', 'casa']),
    intro: 'Vamos a eliminar un bien. Solo se puede si no tiene movimientos, obligaciones, alquileres, documentos ni notas; si tiene, la app no lo elimina y te digo qué tiene asociado.',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿Qué bien elimino?', why: 'Te abro su ficha y marco el botón «Eliminar». Los bienes alquilados o con cuentas a pagar no aparecen.',
      options: async () => {
        const [list, obligationList] = await Promise.all([assets(ctx), API.obligations.list().catch(() => [])]);
        const withObligations = new Set(obligationList.map(item => item.assetId).filter(Boolean));
        return list.filter(item => !item.activeDeclarationId && !withObligations.has(item.id))
          .map(item => ({ value: item.id, label: item.name, hint: item.type === 'immovable' ? 'Inmueble' : 'Vehículo' }));
      },
      empty: 'No hay bienes que se puedan eliminar: los que tienen alquiler u obligaciones se conservan por su historial.',
      apply: async (c, value) => {
        await focusAssetCard(value);
        AssetsPage.showDetails(value);
        const dialog = await D.dialog(assetName(c, value) || /.*/, 12000);
        D.focus(await D.until(() => dialog.querySelector('[data-asset-delete]'), 8000).catch(() => null));
      },
      label: (value, c) => assetName(c, value)
    }],
    summary: ctx => ({ title: 'Voy a eliminar este bien', lines: [`Bien: ${ctx.labels.asset}`], note: 'Se borra junto con sus titulares y su historial de estados.' }),
    finalNote: 'Eliminar un bien no se puede deshacer: si te equivocás, hay que volver a cargarlo.',
    commit: async ctx => {
      // A previous refusal leaves its explanation open: close it and use the ficha again.
      if (/^No se puede eliminar/.test(D.title(D.top()))) Modal.hide();
      let dialog = D.top();
      let button = dialog && dialog.querySelector('[data-asset-delete]');
      if (!button) {
        AssetsPage.showDetails(ctx.a.asset);
        dialog = await D.dialog(ctx.labels.asset || /.*/, 12000);
        button = await D.until(() => dialog.querySelector('[data-asset-delete]'), 8000);
      }
      await pressDelete(button);
      return { dialog };
    },
    success: ctx => `Listo: eliminé el bien «${ctx.labels.asset}».`
  });

  // Notes and documents of an asset (its ficha).
  const recordDeleteFlow = ({ id, title, hint, keywords, noun, list, rowSelector, buttonSelector, label }) => flow({
    ...DELETE_COMMON,
    id, group: 'asset', title, hint, keywords,
    intro: `Vamos a eliminar ${noun} de la ficha de un bien.`,
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué bien?', why: `Te abro su ficha, donde están ${noun === 'una nota' ? 'las notas' : 'los documentos'}.`,
      options: async () => (await assets(ctx)).map(item => ({ value: item.id, label: item.name })),
      apply: async (c, value) => {
        await focusAssetCard(value);
        AssetsPage.showDetails(value);
        await D.dialog(assetName(c, value) || /.*/, 12000);
      },
      label: (value, c) => assetName(c, value)
    }, {
      key: 'record', type: 'choose', ask: `¿Cuál elimino?`, why: 'Queda marcado en la ficha.',
      options: async () => (await cached(ctx, `${id}:${ctx.a.asset}`, () => list(ctx.a.asset))).map(item => ({ value: item.id, label: label(item), hint: day(item.date || String(item.uploadedAt || '').slice(0, 10)) })),
      empty: `Ese bien no tiene ${noun === 'una nota' ? 'notas' : 'documentos'}.`,
      apply: async (c, value) => focusIn(rowSelector(value), 10000)
    }],
    summary: ctx => ({ title: `Voy a eliminar ${noun}`, lines: [`Bien: ${ctx.labels.asset}`, `${noun === 'una nota' ? 'Nota' : 'Documento'}: ${ctx.labels.record}`] }),
    finalNote: `Eliminar ${noun} no se puede deshacer: si te equivocás, hay que volver a ${noun === 'una nota' ? 'escribirla' : 'subirlo'}.`,
    commit: async ctx => {
      const row = await focusIn(rowSelector(ctx.a.record), 10000);
      await pressDelete(row && row.querySelector(buttonSelector));
      return {};
    },
    success: ctx => `Listo: eliminé ${noun === 'una nota' ? 'la nota' : 'el documento'} «${ctx.labels.record}».`
  });
  recordDeleteFlow({
    id: 'asset.noteDelete', title: 'Eliminar una nota de un bien', hint: 'Una nota que ya no sirve', noun: 'una nota',
    keywords: deleteKeywords(['nota', 'apunte']),
    list: assetId => API.wealthNotes.list('asset', assetId),
    rowSelector: noteId => `article[data-note-id="${CSS.escape(noteId)}"]`, buttonSelector: '[data-delete-note]',
    label: note => (typeof WealthRecords !== 'undefined' && WealthRecords.noteHeading ? WealthRecords.noteHeading(note) : '') || note.title || String(note.content || '').slice(0, 60) || 'Nota sin título'
  });
  recordDeleteFlow({
    id: 'asset.documentDelete', title: 'Eliminar un documento de un bien', hint: 'Un archivo subido por error', noun: 'un documento',
    keywords: deleteKeywords(['documento', 'archivo', 'comprobante', 'escritura']),
    list: assetId => API.documents.list('asset', assetId),
    rowSelector: docId => `[data-document-id="${CSS.escape(docId)}"]`, buttonSelector: '[data-delete-document]',
    label: doc => doc.title || doc.fileName || doc.originalName || 'Documento'
  });

  flow({
    ...DELETE_COMMON,
    id: 'rent.delete', group: 'rent', title: 'Eliminar un alquiler terminado',
    hint: 'Uno declarado por error, sin cobros',
    keywords: deleteKeywords(['alquiler', 'contrato', 'declaracion']),
    intro: 'Vamos a eliminar un alquiler ya terminado. Solo se puede si no tiene cobros: si los tiene, primero hay que deshacerlos con «Deshacer un cobro de alquiler». Un alquiler vigente se termina con «Terminar un alquiler».',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué propiedad?', why: 'Te muestro los inmuebles que tienen algún alquiler terminado que se puede eliminar.',
      options: async () => {
        const list = (await assets(ctx)).filter(item => item.type === 'immovable');
        const rows = await Promise.all(list.map(item => cached(ctx, `rentals:${item.id}`, () => API.rentals.declarations.summary(item.id).catch(() => []))));
        return list.map((item, index) => ({ item, count: rows[index].filter(row => row.deletable).length }))
          .filter(entry => entry.count).map(({ item, count }) => ({ value: item.id, label: item.name, hint: `${count} alquiler${count > 1 ? 'es' : ''} para eliminar` }));
      },
      empty: 'No hay alquileres que se puedan eliminar: los vigentes se terminan con «Terminar un alquiler» y los que tienen cobros necesitan deshacerlos primero.',
      apply: async (c, value) => {
        const asset = (await assets(c)).find(item => item.id === value);
        await focusAssetCard(value);
        RentalModal.showHistory(asset);
        await D.dialog('Histórico de alquileres', 12000);
      },
      label: (value, c) => assetName(c, value)
    }, {
      key: 'rental', type: 'choose', ask: '¿Cuál elimino?', why: 'Queda marcado en el histórico de alquileres.',
      options: async () => (ctx.cache[`rentals:${ctx.a.asset}`] || []).filter(row => row.deletable).map(row => ({
        value: row.id,
        label: `${day(row.from)} – ${row.to ? day(row.to) : 'sin fecha de fin'}`,
        hint: (row.tenants || []).map(item => item.name).join(', ') || 'Sin inquilino'
      })),
      apply: async (c, value) => focusIn(`[data-rental-history-row="${CSS.escape(value)}"]`, 10000)
    }],
    summary: ctx => ({ title: 'Voy a eliminar este alquiler', lines: [`Propiedad: ${ctx.labels.asset}`, `Período: ${ctx.labels.rental}`], note: 'Se eliminan o desvinculan sus períodos, documentos y notas.' }),
    finalNote: 'Eliminar un alquiler no se puede deshacer: si te equivocás, hay que declararlo de nuevo.',
    commit: async ctx => {
      const row = await focusIn(`[data-rental-history-row="${CSS.escape(ctx.a.rental)}"]`, 10000);
      await pressDelete(row && $$('button', row).find(item => (item.getAttribute('aria-label') || '').startsWith('Eliminar alquiler')));
      return {};
    },
    success: ctx => `Listo: eliminé el alquiler de ${ctx.labels.asset} (${ctx.labels.rental}).`
  });

  flow({
    ...DELETE_COMMON,
    id: 'obl.delete', group: 'obl', title: 'Eliminar una cuenta a pagar (obligación)',
    hint: 'Un impuesto o servicio que ya no corresponde',
    keywords: deleteKeywords(['obligacion', 'impuesto', 'servicio', 'expensas', 'cuenta a pagar']),
    intro: 'Vamos a eliminar una obligación (un impuesto, servicio o expensa). Los pagos ya hechos se conservan; los vencimientos sin pagar se cancelan.',
    start: async () => D.go('/obligations'),
    steps: ctx => [{
      key: 'obligation', type: 'choose', ask: '¿Qué obligación elimino?', why: 'Queda marcada en la pantalla Obligaciones.',
      options: async () => {
        const [list] = await Promise.all([obligations(ctx), assets(ctx)]);
        return list.map(item => ({ value: item.id, label: item.title, hint: [item.assetId ? assetName(ctx, item.assetId) : 'Sin bien', item.providerName].filter(Boolean).join(' · ') }));
      },
      empty: 'No hay obligaciones cargadas.',
      apply: async (c, value) => {
        const item = (await obligations(c)).find(entry => entry.id === value);
        await showObligationsOf(item && item.assetId ? item.assetId : '__none__');
        await focusObligation(value);
      }
    }],
    summary: ctx => ({ title: 'Voy a eliminar esta obligación', lines: [`Obligación: ${ctx.labels.obligation}`], note: 'Se conserva el historial de pagos. Deja de aparecer en la lista y no genera más avisos.' }),
    finalNote: 'Eliminar una obligación no se puede deshacer desde el asistente: si te equivocás, hay que volver a cargarla.',
    commit: async ctx => {
      const card = await focusObligation(ctx.a.obligation);
      await pressDelete(card && card.querySelector('[data-obligation-delete]'));
      return {};
    },
    success: ctx => `Listo: eliminé la obligación «${ctx.labels.obligation}».`
  });

  flow({
    ...DELETE_COMMON,
    id: 'account.delete', group: 'setup', title: 'Eliminar una cuenta',
    hint: 'Una cuenta creada por error, sin movimientos',
    keywords: deleteKeywords(['cuenta', 'banco', 'billetera', 'caja']),
    intro: 'Vamos a eliminar una cuenta. Solo se pueden eliminar las que no son la principal, sin sub-cuentas y sin movimientos; las que tienen movimientos se pueden «Archivar» en Configuración › Cuentas.',
    start: async () => D.go('/settings?section=accounts'),
    steps: ctx => [{
      key: 'account', type: 'choose', ask: '¿Qué cuenta elimino?', why: 'Solo te muestro las que se pueden eliminar.',
      options: async () => {
        const list = await cached(ctx, 'allAccounts', () => API.accounts.list());
        const parents = new Set(list.map(item => item.parentId).filter(Boolean));
        return list.filter(item => !item.primary && !item.hasMovement && !parents.has(item.id))
          .map(item => ({ value: item.id, label: item.nombre || item.name, hint: [item.currency, item.activo === false ? 'Archivada' : ''].filter(Boolean).join(' · ') }));
      },
      empty: 'No hay cuentas que se puedan eliminar: la principal y las que tienen movimientos se conservan (se pueden «Archivar»).',
      apply: async (c, value) => { await D.go('/settings?section=accounts'); await focusIn(`article[data-account-id="${CSS.escape(value)}"]`, 8000); }
    }],
    summary: ctx => ({ title: 'Voy a eliminar esta cuenta', lines: [`Cuenta: ${ctx.labels.account}`] }),
    finalNote: 'Eliminar una cuenta no se puede deshacer: si te equivocás, hay que volver a crearla.',
    commit: async ctx => {
      const card = await focusIn(`article[data-account-id="${CSS.escape(ctx.a.account)}"]`, 8000);
      await pressDelete(card && card.querySelector('[data-account-delete]'));
      return {};
    },
    success: ctx => `Listo: eliminé la cuenta «${ctx.labels.account}».`
  });

  flow({
    ...DELETE_COMMON,
    id: 'transfer.delete', group: 'tx', title: 'Eliminar una transferencia entre cuentas',
    hint: 'Un traspaso de dinero cargado por error',
    keywords: deleteKeywords(['transferencia', 'pase de plata', 'traspaso de dinero', 'conversion']),
    intro: 'Vamos a eliminar una transferencia entre cuentas. Los saldos de las dos cuentas se recalculan.',
    start: async () => D.go('/settings?section=accounts'),
    steps: ctx => [{
      key: 'transfer', type: 'choose', ask: '¿Qué transferencia elimino?', why: 'Te muestro las 30 más recientes. Queda marcada en Configuración › Cuentas.',
      options: async () => {
        const [list, accountList] = await Promise.all([API.transfers.list(), cached(ctx, 'allAccounts', () => API.accounts.list())]);
        const name = id => ((accountList.find(item => item.id === id) || {}).nombre) || 'Cuenta archivada';
        return list.slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).slice(0, 30)
          .map(item => ({ value: item.id, label: `${name(item.fromAccountId)} → ${name(item.toAccountId)} · ${day(item.fecha)} · ${money(fromMinor(item.sentMinor, item.fromCurrency), item.fromCurrency)}`, hint: item.status === 'scheduled' ? 'Programada' : '' }));
      },
      empty: 'No hay transferencias cargadas.',
      apply: async (c, value) => {
        await D.go('/settings?section=accounts');
        const button = await D.until(() => $(`[data-transfer-delete="${CSS.escape(value)}"]`), 10000).catch(() => null);
        D.focus(button && button.closest('article'));
      }
    }],
    summary: ctx => ({ title: 'Voy a eliminar esta transferencia', lines: [`Transferencia: ${ctx.labels.transfer}`], note: 'Los saldos de las dos cuentas se recalculan.' }),
    finalNote: 'Eliminar una transferencia no se puede deshacer: si te equivocás, hay que volver a cargarla.',
    commit: async ctx => {
      const button = await D.until(() => $(`[data-transfer-delete="${CSS.escape(ctx.a.transfer)}"]`), 10000).catch(() => null);
      await pressDelete(button);
      return {};
    },
    success: ctx => `Listo: eliminé la transferencia ${ctx.labels.transfer}.`
  });

  flow({
    ...DELETE_COMMON,
    id: 'category.delete', group: 'setup', title: 'Eliminar una categoría',
    hint: 'Una categoría que no se usa',
    keywords: deleteKeywords(['categoria', 'subcategoria', 'rubro']),
    intro: 'Vamos a eliminar una categoría de gastos. Si ya tiene movimientos cargados, la app no la elimina y te aviso.',
    start: async () => D.go('/settings?section=categories'),
    steps: ctx => [{
      key: 'category', type: 'choose', ask: '¿Qué categoría elimino?', why: 'Queda marcada en Configuración › Categorías.',
      options: async () => {
        const list = await cached(ctx, 'categories', () => API.categories.list());
        const names = Object.fromEntries(list.map(item => [item.id, item.nombre]));
        return list.map(item => ({ value: item.id, label: item.nombre, hint: item.parentId ? `Dentro de ${names[item.parentId] || 'otra categoría'}` : '' }));
      },
      empty: 'No hay categorías cargadas.',
      apply: async (c, value) => { await D.go('/settings?section=categories'); await focusIn(`li[data-category-id="${CSS.escape(value)}"]`, 8000); }
    }],
    summary: ctx => ({ title: 'Voy a eliminar esta categoría', lines: [`Categoría: ${ctx.labels.category}`] }),
    finalNote: 'Eliminar una categoría no se puede deshacer: si te equivocás, hay que volver a crearla.',
    commit: async ctx => {
      const item = await focusIn(`li[data-category-id="${CSS.escape(ctx.a.category)}"]`, 8000);
      await pressDelete(item && item.querySelector('[data-category-delete]'));
      return {};
    },
    success: ctx => `Listo: eliminé la categoría «${ctx.labels.category}».`
  });

  // ── Editar: correcting an already loaded record ──
  // Every object of the app has its case. Each one opens the real edit window of the record, asks which data to
  // change and only asks those; it ends with the screen's own save button, so the same rules and validations apply.
  // Editing does not keep the previous values, so these cases are `final` and the summary warns about it.
  const editKeywords = words => words.flatMap(word => [`editar ${word}`, `modificar ${word}`, `corregir ${word}`, `cambiar ${word}`, `actualizar datos ${word}`]);
  const editFlow = definition => flow({ group: 'edit', final: true, edits: true, finalNote: editFinalNote, ...definition });

  // ── Bienes ──

  const ownerName = (ctx, id) => ((ctx.cache.owners || []).find(item => item.id === id) || {}).name || 'Titular';
  const ownerRows = () => $$('[data-owner-row]', D.top());
  const obligationRowSelect = id => D.top() && D.top().querySelector(`[data-obligation-row="${CSS.escape(id)}"] select`);

  async function setAssetOwners(ids) {
    const dialog = D.top();
    while (ownerRows().length < ids.length) await D.click(D.button(dialog, 'Agregar titular'));
    while (ownerRows().length > ids.length) {
      const rows = ownerRows();
      await D.click(D.button(rows[rows.length - 1], 'Quitar'));
    }
    ownerRows().forEach((row, index) => D.set(row.querySelector('select'), ids[index]));
  }

  // Holders of the asset: who they are and, when there is more than one, the percentage of each (they add up to 100).
  const ownersField = {
    key: 'owners', label: 'Titulares', type: 'multi',
    ask: '¿Quiénes son los titulares? Podés elegir más de uno.',
    why: 'Si elegís más de uno, después te pido el porcentaje de cada uno (entre todos tiene que dar 100%).',
    note: 'Si son varios, te pido el porcentaje de cada uno',
    options: async () => D.options(ownerRows()[0] && ownerRows()[0].querySelector('select')),
    current: () => ownerRows().map(row => controlText(row.querySelector('select'))).filter(Boolean).join(', '),
    set: async (ctx, value) => setAssetOwners(value),
    display: (value, ctx) => value.map(id => ownerName(ctx, id)).join(', '),
    follow: ctx => ((ctx.a.owners || []).length > 1 ? ctx.a.owners : []).map((id, index, all) => ({
      key: `share.${id}`, type: 'number', decimals: true, min: 0.01, max: 100, title: `Porcentaje de ${ownerName(ctx, id)}`,
      ask: `¿Qué porcentaje tiene ${ownerName(ctx, id)}?`,
      why: c => {
        const used = all.slice(0, index).reduce((total, other) => total + Number(c.a[`share.${other}`] || 0), 0);
        return `Solo el número, por ejemplo 50. Entre todos tiene que sumar 100%${index ? ` (ya asignaste ${Math.round(used * 100) / 100}%)` : ''}.`;
      },
      apply: async (c, value) => {
        if (index === all.length - 1) {
          const total = all.reduce((sum, other) => sum + Number(other === id ? value : c.a[`share.${other}`] || 0), 0);
          if (Math.abs(total - 100) > 0.01) throw new Error(`Los porcentajes tienen que sumar 100% y ahora suman ${Math.round(total * 100) / 100}%. Escribí el que corresponde o tocá «Deshacer última acción» para corregir los anteriores.`);
        }
        D.set(ownerRows()[index].querySelector('input[aria-label="Porcentaje"]'), String(value));
      },
      label: value => `${value}%`
    }))
  };

  // "A cargo de" of each obligation listed in the asset (or rental) window: the owner or the tenant pays it.
  const responsibleObligations = ctx => ((rec(ctx) || {}).obligations || []).filter(item => ['owner', 'tenant'].includes(item.responsibilityType));
  const responsibilityField = {
    key: 'responsibilities', label: 'Quién paga cada obligación', type: 'multi',
    offer: ctx => responsibleObligations(ctx).length > 0,
    note: 'Titular o inquilino',
    ask: '¿De qué obligaciones querés cambiar quién las paga?',
    why: 'Podés ponerlas a cargo del titular o del inquilino. Solo se pueden poner a cargo del inquilino si el bien tiene un alquiler vigente. Las compartidas no se cambian acá.',
    options: async ctx => responsibleObligations(ctx).map(item => ({ value: item.id, label: item.title || item.providerName || 'Obligación', hint: item.responsibilityType === 'tenant' ? 'Hoy: inquilino' : 'Hoy: titular' })),
    set: async () => {},
    display: (value, ctx) => value.map(id => (responsibleObligations(ctx).find(item => item.id === id) || {}).title || id).join(', '),
    follow: ctx => (ctx.a.responsibilities || []).map(id => {
      const name = (responsibleObligations(ctx).find(item => item.id === id) || {}).title || 'la obligación';
      return {
        key: `resp.${id}`, type: 'choose', title: `Paga «${name}»`, ask: `¿Quién paga «${name}»?`,
        why: 'Si elegís inquilino, el inquilino la paga y vos la resolvés cuando te traiga el comprobante.',
        options: async () => D.options(obligationRowSelect(id)),
        apply: async (c, value) => D.set(obligationRowSelect(id), value)
      };
    })
  };

  const assetFields = ctx => {
    const record = rec(ctx) || {};
    const optionalText = (key, label, ask, why) => ({ key, label, ask, why, optional: true, skipLabel: 'Borrar el dato' });
    const optionalDate = (key, label, ask, why) => ({ key, label, type: 'date', ask, why: `${why} Escribila como día-mes-año.`, optional: true, skipLabel: 'Borrar la fecha' });
    const common = [{ key: 'title', label: 'Título', ask: '¿Qué título querés ponerle?', why: 'El nombre con el que aparece en la lista.' }];
    const typed = record.type === 'movable' ? [
      optionalText('brand', 'Marca', '¿Qué marca y modelo es?', 'Opcional.'),
      optionalText('plate', 'Dominio', '¿Cuál es la patente (dominio)?', 'Opcional.'),
      optionalText('mileage', 'KMs', '¿Cuántos kilómetros tiene?', 'Opcional.'),
      optionalText('color', 'Color', '¿De qué color es?', 'Opcional.')
    ] : [
      { key: 'propertyKind', label: 'Tipo', type: 'choose', ask: '¿Qué tipo de inmueble es?', why: 'Si el tipo que necesitás no está, agregalo desde la ventana con «Agregar tipo…».',
        options: async () => D.options(D.field(D.top(), 'Tipo')).filter(item => item.value !== '__add-kind__') },
      optionalText('characteristics', 'Características', '¿Qué características tiene?', 'Opcional. Lo que escribas reemplaza lo anterior.'),
      optionalText('location', 'Ubicación', '¿Dónde queda?', 'Opcional. La dirección del inmueble.'),
      { key: 'coveredAreaM2', label: 'Superficie cubierta (m²)', type: 'number', min: 0, ask: '¿Cuántos m² cubiertos tiene?', why: 'Solo el número entero, sin «m²».', optional: true, skipLabel: 'Borrar el dato' },
      { key: 'freeAreaM2', label: 'Superficie libre (m²)', type: 'number', min: 0, ask: '¿Cuántos m² libres tiene?', why: 'Solo el número entero, sin «m²».', optional: true, skipLabel: 'Borrar el dato' },
      optionalText('cadastralId', 'Identificación catastral', '¿Cuál es la identificación catastral?', 'Opcional. Hasta 100 caracteres.'),
      optionalText('deedNumber', 'Número de escritura', '¿Cuál es el número de escritura?', 'Opcional. Hasta 100 caracteres.'),
      optionalDate('deedDate', 'Fecha de escritura', '¿Cuál es la fecha de la escritura?', 'Opcional.'),
      optionalText('registryNumber', 'Número de matrícula', '¿Cuál es el número de matrícula?', 'Opcional. Hasta 100 caracteres.'),
      optionalDate('constructionEndDate', 'Fecha de final de obra', '¿Cuándo terminó la obra?', 'Opcional.'),
      { ...optionalDate('constructionDate', 'Fecha de construcción', '¿Cuándo se construyó?', 'Opcional. Se usa para calcular la antigüedad y no puede ser una fecha futura.'), note: 'No puede ser futura' },
      responsibilityField
    ];
    return [ownersField, ...common, ...typed, optionalText('notes', 'Notas', '¿Qué querés anotar?', 'Opcional. Lo que escribas reemplaza las notas anteriores.')];
  };

  editFlow({
    id: 'asset.edit', title: 'Editar un bien',
    hint: 'Una propiedad o un vehículo: titulares, datos, escritura, notas…',
    keywords: [...editKeywords(['bien', 'propiedad', 'inmueble', 'auto', 'vehiculo', 'mueble']), 'cambiar datos del bien', 'numero de escritura', 'numero de matricula', 'fecha de final de obra', 'cambiar titular del bien', 'porcentaje de titularidad'],
    intro: 'Vamos a editar un bien. Abro su ficha para editar y me decís qué datos cambiar: solo completo esos y dejo el resto como está. No se guarda nada hasta que confirmes.',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿Qué bien querés editar?', why: 'Te abro su ficha y marco el botón «Editar».',
      options: async () => (await assets(ctx)).map(item => ({
        value: item.id, label: item.name,
        hint: [item.type === 'movable' ? 'Mueble' : 'Inmueble', item.location, item.brand].filter(Boolean).join(' · ')
      })),
      empty: 'Todavía no hay bienes cargados.',
      apply: async (c, value) => {
        c.cache.record = await API.assets.get(value);
        await owners(c);
        const card = await focusAssetCard(value);
        await D.click(D.button(card, 'Editar'));
        await D.dialog('Editar bien', 12000);
      }
    }, ...editSteps(ctx, assetFields(ctx), { why: 'La clasificación (mueble o inmueble) no se puede cambiar.' })],
    summary: ctx => ({ title: `Voy a editar «${ctx.labels.asset || ''}»`, lines: editSummaryLines(ctx), note: 'La app pide confirmar los cambios del bien: lo confirmo por vos cuando digas «Sí, guardar».' }),
    // Two-step save on the asset screen: "Guardar cambios" shows the confirmation, then "Confirmar y guardar" saves.
    commit: async () => {
      const dialog = D.top();
      await D.click($$('.modal-footer button, button', dialog).find(item => item.textContent.trim() === 'Guardar cambios'));
      const confirm = await D.until(() => dialog.querySelector('[data-save-confirm] button'), 8000, D.errorText(dialog) || 'No apareció la confirmación para guardar el bien.');
      await D.click(confirm);
      return { dialog };
    },
    success: () => 'Listo: guardé los cambios del bien.'
  });

  // ── Inquilinos, titulares y proveedores ──

  const ENTITY_ROLES = [['owner', 'Propietario (titular)'], ['tenant', 'Inquilino'], ['provider', 'Proveedor'], ['payment_responsible', 'Responsable de pago'], ['other', 'Otro']];
  const entityKind = ctx => ctx.a.kind || ((rec(ctx) || {}).kind === 'person' ? 'person' : 'entity');
  const kindChangedTo = (ctx, kind) => ctx.a.kind === kind && ((rec(ctx) || {}).kind === 'person' ? 'person' : 'entity') !== kind;
  const entityRoles = ctx => ctx.a.roles || (rec(ctx) || {}).roles || [];
  const roleBox = value => D.top().querySelector(`[data-role-option="${value}"]`);
  const categoryBoxes = () => $$('.category-multiselect input[type="checkbox"]', D.top());

  const entityFields = role => [
    { key: 'kind', label: 'Tipo (persona u organización)', type: 'choose', control: () => D.field(D.top(), 'Tipo'),
      ask: '¿Es una persona o una organización?', why: 'Si cambia el tipo, te pido los datos obligatorios del tipo nuevo.',
      note: 'Si cambia, te pido los datos del tipo nuevo',
      options: async () => [{ value: 'person', label: 'Persona' }, { value: 'entity', label: 'Organización' }] },
    { key: 'firstName', label: 'Nombre', ask: '¿Cuál es el nombre?', why: 'Solo el nombre de pila.', offer: c => entityKind(c) === 'person', need: c => kindChangedTo(c, 'person') },
    { key: 'lastName', label: 'Apellido', ask: '¿Y el apellido?', why: 'Es obligatorio para las personas.', offer: c => entityKind(c) === 'person', need: c => kindChangedTo(c, 'person') },
    { key: 'dni', label: 'DNI', ask: '¿Cuál es el DNI?', why: 'Solo números y puntos.', optional: true, skipLabel: 'Borrar el DNI', offer: c => entityKind(c) === 'person' },
    { key: 'business', label: 'Razón social', ask: '¿Cuál es la razón social?', why: 'El nombre de la organización.', offer: c => entityKind(c) === 'entity', need: c => kindChangedTo(c, 'entity') },
    { key: 'taxId', label: 'CUIL/CUIT', ask: '¿Cuál es el CUIT?', why: 'Opcional.', optional: true, skipLabel: 'Borrar el CUIT', offer: c => entityKind(c) === 'entity' },
    { key: 'phone', label: 'Teléfono', ask: '¿Cuál es el teléfono?', why: 'Opcional.', optional: true, skipLabel: 'Borrar el teléfono' },
    { key: 'email', label: 'Correo electrónico', ask: '¿Cuál es el correo electrónico?', why: 'Opcional. Tiene que ser un correo válido.', optional: true, skipLabel: 'Borrar el correo' },
    { key: 'address', label: 'Dirección', ask: '¿Cuál es la dirección?', why: 'Opcional.', optional: true, skipLabel: 'Borrar la dirección', offer: c => entityKind(c) === 'entity' },
    { key: 'roles', label: 'Roles', type: 'multi', ask: '¿Qué roles tiene? Elegí todos los que correspondan.',
      why: `Un mismo registro puede tener varios roles. Si le quitás el rol ${ENTITY_ROLE_TITLES[role].toLowerCase()}, deja de aparecer en esta lista.`,
      note: 'Propietario, inquilino, proveedor…',
      options: async () => ENTITY_ROLES.map(([value, label]) => ({ value, label })),
      current: c => (rec(c) ? (rec(c).roles || []).map(value => (ENTITY_ROLES.find(item => item[0] === value) || [value, value])[1]).join(', ') : ''),
      set: async (c, value) => ENTITY_ROLES.forEach(([key]) => D.set(roleBox(key), value.includes(key))),
      display: value => value.map(key => (ENTITY_ROLES.find(item => item[0] === key) || [key, key])[1]).join(', ') },
    { key: 'categories', label: 'Categorías de gasto', type: 'multi', ask: '¿Qué categorías de gasto le corresponden?',
      why: 'Se usan para sugerir la categoría cuando cargás un gasto de este proveedor. Una organización proveedora necesita al menos una.',
      offer: c => entityRoles(c).includes('provider'),
      need: c => entityRoles(c).includes('provider') && !((rec(c) || {}).roles || []).includes('provider') && entityKind(c) === 'entity',
      options: async () => categoryBoxes().map(box => ({ value: box.value, label: box.parentElement.textContent.trim() })),
      current: () => categoryBoxes().filter(box => box.checked).map(box => box.parentElement.textContent.trim()).join(', '),
      set: async (c, value) => categoryBoxes().forEach(box => D.set(box, value.includes(box.value))) },
    { key: 'notes', label: 'Notas generales', ask: '¿Qué querés anotar?', why: 'Opcional. Lo que escribas reemplaza las notas anteriores.', optional: true, skipLabel: 'Borrar las notas' }
  ];

  const entityEditFlow = (role, section, noun, keywords) => editFlow({
    id: `entity.${role}.edit`, title: `Editar un ${noun.toLowerCase()}`,
    hint: role === 'tenant' ? 'Datos, contacto o roles de alguien que alquila' : role === 'owner' ? 'Datos del dueño de bienes o cuentas' : 'Datos, roles o categorías de un proveedor',
    keywords,
    intro: `Vamos a editar un ${noun.toLowerCase()}. Abro su ficha en Configuración y me decís qué datos cambiar.`,
    start: async () => D.go(`/settings?section=${section}`),
    steps: ctx => [{
      key: 'entity', type: 'choose', ask: '¿A quién querés editar?', why: 'Marco su ficha y abro «Editar».',
      options: async () => (await owners(ctx)).filter(item => (item.roles || ['owner']).includes(role))
        .map(item => ({ value: item.id, label: item.name, hint: item.kind === 'person' ? 'Persona' : 'Organización' })),
      empty: `No hay ningún ${noun.toLowerCase()} cargado todavía.`,
      apply: async (c, value) => {
        c.cache.record = (await owners(c)).find(item => item.id === value) || null;
        const card = await D.until(() => $(`article[data-entity-id="${CSS.escape(value)}"]`), 8000, 'No encontré la ficha en la pantalla.');
        D.focus(card);
        await D.click(D.button(card, 'Editar'));
        await D.dialog(`Editar ${ENTITY_ROLE_TITLES[role]}`, 10000);
      }
    }, ...editSteps(ctx, entityFields(role))],
    summary: ctx => ({ title: `Voy a editar «${ctx.labels.entity || ''}»`, lines: editSummaryLines(ctx) }),
    commit: clickSave('Guardar cambios'),
    success: () => 'Listo: guardé los cambios del registro.'
  });

  entityEditFlow('tenant', 'tenants', 'Inquilino', [...editKeywords(['inquilino', 'tenant', 'locatario']), 'cambiar datos del inquilino', 'telefono del inquilino']);
  entityEditFlow('owner', 'owners', 'Titular', [...editKeywords(['titular', 'propietario', 'dueno']), 'cambiar datos del titular']);
  entityEditFlow('provider', 'providers', 'Proveedor', [...editKeywords(['proveedor', 'empresa de servicio']), 'cambiar datos del proveedor', 'categorias del proveedor']);

  // ── Alquileres ──

  const declarationModalities = ctx => (((rec(ctx) || {}).declaration || {}).modalities || []).filter(item => ['active', 'draft'].includes(item.status)).map(item => item.kind);
  const rentalModalities = ctx => ctx.a.modalities || declarationModalities(ctx);
  const modalityBox = kind => D.top().querySelector(`fieldset[data-modality="${kind}"]`);
  const addedModality = (ctx, kind) => rentalModalities(ctx).includes(kind) && !declarationModalities(ctx).includes(kind);

  async function setModalities(value) {
    for (const [kind] of MODALITIES) {
      const box = D.top().querySelector(`[data-modality-check="${kind}"]`);
      if (value.includes(kind)) { D.set(box, true); continue; }
      if (!box.checked) continue;
      D.set(box, false);
      // A modality with data asks before discarding it: the person already chose to remove it.
      const discard = D.button(modalityBox(kind), 'Descartar datos');
      if (discard) await D.click(discard);
    }
  }

  const modalityFields = ([kind, title]) => {
    const offer = c => rentalModalities(c).includes(kind);
    const control = label => () => D.field(modalityBox(kind), label);
    const fields = [
      { key: `${kind}.start`, label: `${title}: fecha de inicio`, type: 'date', control: control(`Fecha de inicio (${title})`), offer, need: c => addedModality(c, kind),
        ask: `${title}: ¿desde qué fecha empieza?`, why: 'Los cobros vencen todos los meses el mismo día que esta fecha.' },
      { key: `${kind}.end`, label: `${title}: fecha de finalización`, type: 'date', control: control(`Fecha de finalización (${title})`), offer,
        ask: `${title}: ¿hasta cuándo dura?`, why: 'Si no tiene fecha de fin, elegí «Sin fecha de fin».', optional: true, skipLabel: 'Sin fecha de fin' },
      { key: `${kind}.currency`, label: `${title}: moneda`, type: 'choose', control: control(`Moneda (${title})`), offer, need: c => addedModality(c, kind),
        ask: `${title}: ¿en qué moneda se cobra?`, why: 'El monto no se convierte: se interpreta en la moneda nueva.' },
      { key: `${kind}.amount`, label: `${title}: monto original`, type: 'money', control: control(modalityAmountLabel(kind, title)), offer, need: c => addedModality(c, kind),
        currency: c => c.a[`${kind}.currency`] || (D.top() && controlText(D.field(modalityBox(kind), `Moneda (${title})`))) || 'ARS',
        ask: `${title}: ¿cuál es el monto original por mes?`, why: 'El monto del contrato. Para registrar un aumento usá «Actualizar el monto del alquiler».' }
    ];
    if (kind === 'locacion') {
      fields.push({ key: `${kind}.iva`, label: `${title}: IVA (%)`, type: 'number', decimals: true, min: 0, max: 100, control: control('IVA (%)'), offer,
        ask: '¿Qué porcentaje de IVA lleva?', why: 'Solo el número, por ejemplo 21. Si no lleva IVA, elegí «Sin IVA».', optional: true, skipLabel: 'Sin IVA' });
    }
    fields.push(
      { key: `${kind}.frequency`, label: `${title}: frecuencia de ajuste`, type: 'number', min: 1, control: control(`Frecuencia de ajuste en meses (${title})`), offer,
        ask: `${title}: ¿cada cuántos meses se ajusta?`, why: 'Solo el número de meses, por ejemplo 3.', optional: true, skipLabel: 'No se ajusta' },
      { key: `${kind}.criterion`, label: `${title}: criterio de ajuste`, control: control(`Criterio de ajuste (${title})`), offer,
        ask: `${title}: ¿con qué criterio se ajusta?`, why: 'Por ejemplo «ICL» o «IPC». Hasta 120 caracteres.', optional: true, skipLabel: 'Sin criterio' }
    );
    return fields;
  };

  const rentalFields = () => [
    { key: 'tenants', label: 'Inquilinos', type: 'multi', control: () => D.field(D.top(), 'Inquilino'),
      ask: '¿Quiénes alquilan? Podés elegir más de una persona.', why: 'Los titulares del inmueble no aparecen: nadie puede alquilarse su propio bien.',
      display: (value, c) => value.map(id => ownerName(c, id)).join(', ') },
    { key: 'modalities', label: 'Tipos de contrato', type: 'multi',
      ask: '¿Qué tipos de contrato tiene? Elegí todos los que estén vigentes.',
      why: 'Si agregás uno, te pido su fecha de inicio, moneda y monto. Si quitás uno que tiene datos, esos datos se descartan.',
      note: 'Locación, comodato o mutuo',
      options: async () => MODALITIES.map(([value, label]) => ({ value, label })),
      current: c => declarationModalities(c).map(modalityTitle).join(' + '),
      set: async (c, value) => setModalities(value),
      display: value => value.map(modalityTitle).join(' + ') },
    ...MODALITIES.flatMap(modalityFields),
    responsibilityField,
    { key: 'notes', label: 'Notas', control: () => D.field(D.top(), 'Notas'), ask: '¿Qué querés anotar en el alquiler?', why: 'Opcional. Lo que escribas reemplaza las notas anteriores.', optional: true, skipLabel: 'Borrar las notas' }
  ];

  editFlow({
    id: 'rent.edit', title: 'Editar un alquiler',
    hint: 'Inquilinos, contratos, fechas, montos o quién paga cada cosa',
    keywords: [...editKeywords(['alquiler', 'contrato de alquiler', 'declaracion de alquiler', 'contrato']), 'cambiar inquilino del alquiler', 'cambiar fecha del contrato'],
    intro: 'Vamos a editar un alquiler vigente. Abro su ficha y la declaración de alquiler, y me decís qué cambiar. Los meses que todavía no se cobraron se vuelven a generar con los datos nuevos; los cobrados no cambian.',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué inmueble es el alquiler?', why: 'Te muestro los inmuebles con un alquiler vigente.',
      options: async () => (await assets(ctx)).filter(item => item.type === 'immovable' && item.activeDeclarationId)
        .map(item => ({ value: item.id, label: item.name, hint: item.location || '' })),
      empty: 'No hay alquileres vigentes. Para cargar uno, elegí «Declarar un alquiler».',
      apply: async (c, value) => {
        c.cache.record = await API.assets.get(value);
        await owners(c);
        const dialog = await openRentalWindow(c, value, 'resumen');
        const button = D.button(dialog, 'Editar alquiler');
        if (!button) throw new Error('Este alquiler no se puede editar desde su ficha.');
        await D.click(button);
        await D.dialog('Declaración de alquiler', 12000);
      }
    }, ...editSteps(ctx, rentalFields(), { why: 'Para registrar un aumento usá «Actualizar el monto del alquiler»; para terminarlo, «Terminar un alquiler».' })],
    summary: ctx => ({ title: `Voy a editar el alquiler de «${ctx.labels.asset || ''}»`, lines: editSummaryLines(ctx), note: 'Los meses sin cobrar se vuelven a generar con estos datos. La app pide confirmar y lo confirmo por vos cuando digas «Sí, guardar».' }),
    commit: async () => {
      const dialog = D.top();
      await D.click($$('.modal-footer button, button', dialog).find(item => item.textContent.trim() === 'Guardar cambios'));
      const confirm = await D.until(() => dialog.querySelector('[data-save-confirm] button') || (D.errorText(dialog) ? 'error' : null), 8000, 'No apareció la confirmación para guardar el alquiler.');
      if (confirm === 'error') return { dialog };
      await D.click(confirm);
      return { dialog };
    },
    success: () => 'Listo: guardé los cambios del alquiler.'
  });

  // ── Obligaciones y vencimientos ──

  const obligationHasPayments = ctx => {
    const item = rec(ctx);
    return Boolean(item && (item.occurrences || []).some(occurrence => Number(occurrence.totalPaid) > 0));
  };
  const obligationCurrency = ctx => ctx.a.currency || (D.top() && D.field(D.top(), 'Moneda') ? D.field(D.top(), 'Moneda').value : (rec(ctx) || {}).currencyCode) || 'ARS';

  const obligationFields = () => [
    { key: 'title', label: 'Nombre', ask: '¿Cómo se llama la obligación?', why: 'El nombre que ves en la lista, por ejemplo «Luz Edenor».' },
    { key: 'type', label: 'Tipo', type: 'choose', ask: '¿De qué tipo es?', why: 'Impuesto, servicio, expensas, seguro…' },
    { key: 'asset', label: 'Bien', type: 'choose', keepEmpty: true, ask: '¿De qué bien es?', why: 'Si no es de ningún bien, elegí «Sin bien vinculado».',
      set: async (c, value) => { D.set(D.field(D.top(), 'Bien'), value || ''); await D.sleep(600); } },
    { key: 'provider', label: 'Proveedor', type: 'choose', keepEmpty: true, ask: '¿Quién la cobra?', why: 'El proveedor del servicio o el organismo. Si no está, cargalo antes como proveedor.' },
    { key: 'identifierKind', label: 'Cuenta o contrato', type: 'choose', ask: '¿Qué tipo de identificación tiene?', why: 'Si es un número de cuenta, de contrato, de partida…' },
    { key: 'identifier', label: 'Número de cuenta o contrato', ask: '¿Cuál es el número?', why: 'El número que figura en la factura.', optional: true, skipLabel: 'Borrar el número' },
    { key: 'frequency', label: 'Frecuencia', type: 'choose', keepEmpty: true, ask: '¿Cada cuánto vence?', why: 'Si vence una sola vez, elegí «Única vez».',
      note: c => (obligationHasPayments(c) ? 'Con pagos: rige desde la fecha que elijas' : '') },
    { key: 'startDate', label: 'Primer vencimiento', type: 'date', ask: '¿Cuándo es el primer vencimiento?', why: 'A partir de esta fecha se generan los vencimientos.' },
    { key: 'endDate', label: 'Último vencimiento (opcional)', type: 'date', ask: '¿Cuándo es el último vencimiento?', why: 'Si no tiene fin, elegí «Sin último vencimiento».', optional: true, skipLabel: 'Sin último vencimiento' },
    { key: 'currency', label: 'Moneda', type: 'choose', ask: '¿En qué moneda se paga?', why: 'El importe no se convierte: se interpreta en la moneda nueva.' },
    { key: 'amount', label: 'Importe estimado', type: 'money', currency: obligationCurrency, ask: '¿Cuál es el importe estimado?', why: 'El monto que se espera pagar en cada vencimiento. Para cambiar solo uno, usá «Editar un vencimiento».' },
    { key: 'category', label: 'Categoría', type: 'choose', keepEmpty: true, ask: '¿En qué categoría de gasto va?', why: 'Se usa al registrar los pagos.' },
    { key: 'responsible', label: 'Responsable', type: 'choose', ask: '¿Quién la paga?',
      why: 'Solo puede quedar a cargo del inquilino si el bien tiene un alquiler vigente.', note: 'Titular o inquilino' },
    { key: 'notes', label: 'Notas', ask: '¿Querés dejar una nota?', why: 'Opcional. Lo que escribas reemplaza la nota anterior.', optional: true, skipLabel: 'Borrar la nota' },
    { key: 'effectiveFrom', label: 'Aplicar cambios desde', type: 'date', title: 'Se aplican desde', offer: () => false, need: c => obligationHasPayments(c),
      control: () => D.field(D.top(), 'Aplicar cambios desde', { prefix: true }),
      ask: '¿Desde cuándo se aplican los cambios?', why: 'La obligación ya tiene pagos: los cambios valen desde la fecha que elijas y los pagos hechos no se modifican.',
      options: async () => [{ value: today(), label: `Hoy (${day(today())})` }, ...[1, 2, 3].map(offset => ({ value: firstOfMonth(offset), label: `Desde el 1 de ${monthName(firstOfMonth(offset))}` }))] }
  ];

  // Asset first, then only that asset's obligations: with many obligations a single list is too long to scan.
  // keep(obligation) limits which obligations count (for example, only those with an editable due date).
  const editAssetStep = (ctx, keep, why, empty = 'No hay obligaciones cargadas.') => ({
    key: 'asset', type: 'choose', ask: '¿De qué bien es la obligación?', why, empty,
    options: async () => {
      const [list, items] = await Promise.all([assets(ctx), obligations(ctx)]);
      const counts = new Map();
      items.filter(keep).forEach(item => counts.set(item.assetId || '__none__', (counts.get(item.assetId || '__none__') || 0) + 1));
      const plural = count => `${count} ${count === 1 ? 'obligación' : 'obligaciones'}`;
      const options = list.filter(asset => counts.has(asset.id)).map(asset => ({ value: asset.id, label: asset.name, hint: plural(counts.get(asset.id)) }));
      if (counts.has('__none__')) options.push({ value: '__none__', label: 'Obligaciones que no son de ningún bien', hint: plural(counts.get('__none__')) });
      return options;
    },
    apply: async (c, value) => showObligationsOf(value),
    label: (value, c) => (value === '__none__' ? 'Sin bien' : assetName(c, value))
  });
  const obligationsOfAsset = async (ctx, keep) => (await obligations(ctx))
    .filter(item => keep(item) && (ctx.a.asset === '__none__' ? !item.assetId : item.assetId === ctx.a.asset));

  editFlow({
    id: 'obl.edit', title: 'Editar una obligación',
    hint: 'Un impuesto, servicio o cuenta a pagar: nombre, importe, fechas, quién paga…',
    keywords: [...editKeywords(['obligacion', 'cuenta a pagar', 'impuesto', 'servicio', 'expensas']), 'cambiar importe estimado', 'cambiar responsable de la obligacion', 'cambiar frecuencia'],
    intro: 'Vamos a editar una obligación (una cuenta, impuesto o servicio a pagar). Abro su ficha y me decís qué cambiar. Si ya tiene pagos, al final te pido desde qué fecha se aplican los cambios.',
    start: async () => D.go('/obligations'),
    steps: ctx => [editAssetStep(ctx, () => true, 'Primero el bien, así te muestro solo sus obligaciones.'), {
      key: 'obligation', type: 'choose', ask: '¿Qué obligación querés editar?', why: 'Estas son las obligaciones de ese bien. Marco la tarjeta y abro «Editar».',
      options: async () => (await obligationsOfAsset(ctx, () => true)).map(item => ({
        value: item.id, label: item.title,
        hint: [item.providerName, item.recurrenceFrequency ? ObligationsPage.frequencyLabel(item.recurrenceFrequency) : 'Única vez'].filter(Boolean).join(' · ')
      })),
      empty: 'Ese bien no tiene obligaciones.',
      apply: async (c, value) => {
        c.cache.record = (await obligations(c)).find(item => item.id === value) || null;
        await showObligationsOf(c.a.asset);
        const card = await focusObligation(value);
        if (!card) throw new Error('No encontré la obligación en la pantalla.');
        await D.click([...card.querySelectorAll('button.btn-secondary')].find(item => item.textContent.trim() === 'Editar'));
        await D.dialog('Editar obligación', 10000);
      }
    }, ...editSteps(ctx, obligationFields())],
    summary: ctx => ({ title: 'Voy a editar esta obligación', lines: [`Bien: ${ctx.labels.asset}`, `Obligación: ${ctx.labels.obligation}`, ...editSummaryLines(ctx)], note: obligationHasPayments(ctx) ? 'Los pagos ya registrados no se modifican.' : '' }),
    commit: async ctx => {
      const dialog = D.top();
      await D.click($$('.modal-footer button, button', dialog).find(item => item.textContent.trim() === 'Guardar cambios'));
      if (obligationHasPayments(ctx)) {
        const confirm = await D.dialog('Editar obligación con pagos', 8000);
        await D.click(confirm.querySelector('[data-confirm-action]'));
      }
      return { dialog };
    },
    success: () => 'Listo: guardé los cambios de la obligación.'
  });

  // Due dates that can still change: not paid, cancelled or resolved, and without payments (the server refuses those).
  const editableOccurrences = obligation => (obligation.occurrences || [])
    .filter(occ => !PAID.includes(occ.status) && !occ.resolution && !(occ.paymentIds || []).length)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12);
  const pickedOccurrence = ctx => {
    const item = rec(ctx);
    return item && (item.occurrences || []).find(occ => occ.id === ctx.a.occurrence);
  };

  editFlow({
    id: 'occ.edit', title: 'Editar un vencimiento',
    hint: 'El importe real de un vencimiento (y de los siguientes)',
    keywords: [...editKeywords(['vencimiento', 'importe real', 'factura de un mes']), 'cambiar importe de un vencimiento', 'vino otro importe'],
    intro: 'Vamos a editar un vencimiento: el importe real que vino en la factura. Podés cambiar solo ese o también los siguientes.',
    start: async () => D.go('/obligations'),
    steps: ctx => [editAssetStep(ctx, item => editableOccurrences(item).length > 0,
      'Solo aparecen los bienes con vencimientos sin pagar. Los pagados, cancelados o resueltos no se editan: primero hay que revertir el pago o anular la resolución.',
      'No hay vencimientos sin pagar para editar.'), {
      key: 'obligation', type: 'choose', ask: '¿De qué obligación es el vencimiento?', why: 'Estas son las obligaciones de ese bien con vencimientos sin pagar.',
      options: async () => (await obligationsOfAsset(ctx, item => editableOccurrences(item).length > 0)).map(item => ({ value: item.id, label: item.title, hint: item.providerName || '' })),
      empty: 'Ese bien no tiene vencimientos sin pagar.',
      apply: async (c, value) => {
        c.cache.record = (await obligations(c)).find(item => item.id === value) || null;
        await showObligationsOf(c.a.asset);
        await focusObligation(value);
      }
    }, {
      key: 'occurrence', type: 'choose', ask: '¿Qué vencimiento?', why: 'Los vencidos aparecen primero.',
      options: async c => editableOccurrences(rec(c) || {}).map(occ => ({ value: occ.id, label: occLabel(occ, 'actualDueAmount') })),
      apply: async (c, value) => {
        const occurrence = pickedOccurrence(c);
        if (!occurrence) throw new Error('Ese vencimiento ya no está disponible.');
        await ObligationsPage.editOccurrence(rec(c), occurrence);
        await D.dialog('Editar vencimiento', 8000);
      }
    }, {
      key: 'amount', type: 'money', title: 'Importe real', currency: c => (pickedOccurrence(c) || {}).currencyCode || 'ARS',
      ask: '¿Cuál es el importe real?', why: c => `El importe que vino en la factura de ese vencimiento. Ahora: ${money((pickedOccurrence(c) || {}).actualDueAmount, (pickedOccurrence(c) || {}).currencyCode)}.`,
      apply: async (c, value) => D.set(D.field(D.top(), 'Importe real del vencimiento'), value)
    }, {
      key: 'scope', type: 'choose', title: 'Se aplica a',
      ask: '¿Lo cambio solo en este vencimiento o también en los siguientes?',
      why: c => ((pickedOccurrence(c) || {}).date < today()
        ? 'Es un vencimiento pasado: el cambio vale solo para ese.'
        : '«Este y los siguientes» cambia también el importe de los próximos vencimientos de la obligación.'),
      options: async () => D.options(D.field(D.top(), 'Aplicar a')),
      apply: async (c, value) => D.set(D.field(D.top(), 'Aplicar a'), value)
    }, {
      key: 'notes', type: 'text', title: 'Notas del vencimiento',
      ask: '¿Querés dejar una nota en el vencimiento?', why: c => ((pickedOccurrence(c) || {}).notes ? `Ahora: «${pickedOccurrence(c).notes}».` : 'Opcional.'),
      options: async () => [{ value: '__keep__', label: 'Dejar las notas como están' }],
      optional: true, skipLabel: 'Borrar las notas',
      label: value => (value === '__keep__' ? 'Sin cambios' : value === null ? 'Borradas' : value),
      apply: async (c, value) => { if (value !== '__keep__') D.set(D.field(D.top(), 'Notas del vencimiento'), value || ''); }
    }],
    summary: ctx => ({ title: 'Voy a editar este vencimiento', lines: [`Bien: ${ctx.labels.asset}`, `Obligación: ${ctx.labels.obligation}`, `Vencimiento: ${ctx.labels.occurrence}`, ...editSummaryLines(ctx)] }),
    commit: clickSave('Guardar vencimiento'),
    success: () => 'Listo: guardé el vencimiento.'
  });

  // ── Movimientos ──

  const TX_TYPES = [['expense', 'Gasto'], ['income', 'Ingreso'], ['refund', 'Reembolso']];
  const CLASSIFICATIONS = { income: [['A', 'A'], ['B', 'B'], ['Mixto', 'Mixto']], expense: [['fijo', 'Fijo'], ['variable', 'Variable']] };
  const txType = ctx => ctx.a.tipo || (rec(ctx) || {}).tipo || 'expense';
  const txClassification = ctx => ctx.a.classification || (rec(ctx) || {}).clasificacion || '';
  const txRecurringInstance = ctx => Boolean((rec(ctx) || {}).isRecurringInstance);
  const byDomId = id => () => D.top().querySelector(`#${id}`);
  const txCurrency = ctx => {
    const accountId = ctx.a.account || (rec(ctx) || {}).accountId;
    const account = (ctx.cache.allAccounts || []).find(item => item.id === accountId);
    return (account && account.currency) || (rec(ctx) || {}).currencyCode || 'ARS';
  };
  const attributionRow = () => D.top().querySelector('[data-attribution-row]');
  async function ensureAttributionRow() {
    if (!attributionRow()) await D.click(D.button(D.top(), '+ Añadir atribución'));
    return D.until(attributionRow, 4000, 'No pude agregar la atribución en la pantalla.');
  }
  const classificationBox = label => {
    const box = $$('.classification-options label', D.top()).find(item => item.textContent.trim() === label);
    return box && box.querySelector('input');
  };
  const checkboxLabelled = (root, text) => {
    if (!root) return null;
    const label = $$('label.checkbox-label', root).find(item => item.textContent.trim() === text);
    return label && label.querySelector('input');
  };

  const txFields = () => [
    { key: 'tipo', label: 'Tipo (gasto, ingreso o reembolso)', type: 'choose', offer: c => !txRecurringInstance(c),
      ask: '¿Qué tipo de movimiento es?', why: 'Al cambiar el tipo cambian los datos que pide la ventana (por ejemplo, un ingreso no lleva categoría).',
      options: async () => TX_TYPES.map(([value, label]) => ({ value, label })),
      current: c => ((TX_TYPES.find(item => item[0] === (rec(c) || {}).tipo) || [])[1] || ''),
      set: async (c, value) => D.click(D.top().querySelector(`.type-btn[data-type="${value}"]`)) },
    { key: 'account', label: 'Cuenta', type: 'choose', control: byDomId('transaction-account'), ask: '¿De qué cuenta salió o a cuál entró?', why: 'Ojo: cambiar de cuenta no convierte el importe; se interpreta en la moneda de la cuenta nueva.' },
    { key: 'paymentMethod', label: 'Medio de pago', type: 'choose', keepEmpty: true, control: byDomId('transaction-payment-method'), ask: '¿Con qué medio se pagó o cobró?', why: 'Efectivo, transferencia, tarjeta…' },
    { key: 'attribution', label: 'Atribución a un bien', type: 'choose', keepEmpty: true, offer: c => !txRecurringInstance(c) && txType(c) !== 'refund',
      ask: '¿A qué bien corresponde el movimiento?', why: 'Describe el destino del importe; no crea movimientos ni cambia los totales. Si tiene varias atribuciones, cambio la primera.',
      note: 'Si tiene varias, cambio la primera',
      control: () => attributionRow() && attributionRow().querySelector('select[id^="attribution-asset"]'),
      options: async () => D.options((await ensureAttributionRow()).querySelector('select[id^="attribution-asset"]'), { keepEmpty: true }),
      set: async (c, value) => D.set((await ensureAttributionRow()).querySelector('select[id^="attribution-asset"]'), value || ''),
      follow: () => [{
        key: 'attributionDetail', type: 'choose', title: 'Obligación o período', when: c => filled(c.a.attribution),
        ask: '¿Corresponde a una obligación o período de ese bien?', why: 'Opcional.', optional: true, skipLabel: 'No, solo al bien',
        options: async () => D.options(attributionRow().querySelector('select[id^="attribution-detail"]')),
        apply: async (c, value) => D.set(attributionRow().querySelector('select[id^="attribution-detail"]'), value || '')
      }, {
        key: 'attributionAmount', type: 'money', title: 'Importe atribuido', when: c => filled(c.a.attribution), currency: txCurrency,
        ask: '¿Qué importe le corresponde a ese bien?', why: 'Si es todo el movimiento, elegí «Todo el importe».', optional: true, skipLabel: 'Todo el importe',
        apply: async (c, value) => D.set(attributionRow().querySelector('[data-money-input]'), value)
      }] },
    { key: 'category', label: 'Categoría', type: 'choose', control: byDomId('transaction-category'), offer: c => txType(c) !== 'income', ask: '¿En qué categoría va?', why: 'Si no está, primero creala en Configuración › Categorías.' },
    { key: 'refundSource', label: 'Gasto de origen', type: 'choose', keepEmpty: true, control: byDomId('refund-source'), offer: c => txType(c) === 'refund', ask: '¿De qué gasto es el reembolso?', why: 'Opcional: vincula el reembolso con el gasto que devuelve.' },
    { key: 'title', label: 'Título', control: byDomId('transaction-title'), ask: '¿Qué título le ponés?', why: 'Si lo dejás vacío se usa el nombre de la categoría.', optional: true, skipLabel: 'Usar el nombre de la categoría' },
    { key: 'amount', label: 'Monto', type: 'money', control: byDomId('transaction-amount'), currency: txCurrency, ask: '¿Cuál es el monto?', why: 'El importe total del movimiento.' },
    { key: 'classification', label: 'Clasificación', type: 'choose', offer: c => ['income', 'expense'].includes(txType(c)),
      ask: '¿Qué clasificación tiene?', why: c => (txType(c) === 'income' ? 'A, B o Mixto (parte A y parte B; te pido cada parte).' : 'Fijo o variable.'),
      options: async c => (CLASSIFICATIONS[txType(c)] || []).map(([value, label]) => ({ value, label })),
      current: c => txClassification(c),
      set: async (c, value) => D.set(classificationBox((CLASSIFICATIONS[txType(c)] || []).find(item => item[0] === value)[1]), true),
      follow: () => [
        { key: 'amountA', type: 'money', title: 'Parte A', currency: txCurrency, when: c => txType(c) === 'income' && c.a.classification === 'Mixto',
          ask: '¿Cuánto es la parte A?', why: 'La parte A más la parte B tienen que sumar el monto total.', apply: async (c, value) => D.set(D.field(D.top(), 'Importe A'), value) },
        { key: 'amountB', type: 'money', title: 'Parte B', currency: txCurrency, when: c => txType(c) === 'income' && c.a.classification === 'Mixto',
          ask: '¿Cuánto es la parte B?', why: 'La parte A más la parte B tienen que sumar el monto total.', apply: async (c, value) => D.set(D.field(D.top(), 'Importe B'), value) }
      ] },
    { key: 'iva', label: 'IVA (%)', type: 'number', decimals: true, min: 0, max: 100, control: byDomId('transaction-iva'),
      offer: c => txType(c) === 'expense' || (txType(c) === 'income' && ['A', 'Mixto'].includes(txClassification(c))),
      ask: '¿Qué porcentaje de IVA tiene la factura?', why: 'Solo el número, por ejemplo 21.', optional: true, skipLabel: 'Sin IVA' },
    { key: 'ivaHolder', label: 'Factura a nombre de', type: 'choose', keepEmpty: true, control: byDomId('transaction-iva-holder'), offer: c => txType(c) === 'expense',
      ask: '¿A nombre de quién está la factura?', why: 'Ese titular toma el crédito de IVA. Solo cuenta si la factura tiene IVA.' },
    { key: 'date', label: 'Fecha', type: 'date', control: byDomId('transaction-date'), ask: '¿Qué día fue?', why: 'La fecha del movimiento.' },
    { key: 'recurring', label: 'Recurrente', type: 'bool', offer: c => txType(c) === 'expense' && !txRecurringInstance(c),
      control: () => D.top().querySelector('.recurring-section > .checkbox-label input'),
      ask: '¿Se repite (gasto recurrente)?', why: 'Si se repite, te pido cada cuánto y hasta cuándo.', yes: 'Sí, se repite', no: 'No, es de una vez',
      follow: () => [
        { key: 'frequency', type: 'choose', title: 'Frecuencia', when: c => c.a.recurring === 'yes', ask: '¿Cada cuánto se repite?', why: 'Mensual, bimestral…',
          options: async () => D.options(D.top().querySelector('#transaction-frequency')), apply: async (c, value) => D.set(D.top().querySelector('#transaction-frequency'), value) },
        { key: 'recurringEnd', type: 'date', title: 'Fecha fin', when: c => c.a.recurring === 'yes', ask: '¿Hasta cuándo se repite?', why: 'Si no tiene fin, elegí «Sin fecha de fin».',
          options: dateChoices([]), optional: true, skipLabel: 'Sin fecha de fin',
          apply: async (c, value) => {
            const open = checkboxLabelled(D.top().querySelector('.recurring-options'), 'Indeterminado');
            D.set(open, !value);
            if (value) D.set(D.top().querySelector('#transaction-end-date'), value);
          } }
      ] },
    { key: 'comments', label: 'Comentarios', control: byDomId('transaction-comments'), ask: '¿Qué comentario querés dejar?', why: 'Opcional. Lo que escribas reemplaza el comentario anterior.', optional: true, skipLabel: 'Borrar el comentario' },
    { key: 'scope', label: 'Aplicar cambios', title: 'Se aplica a', type: 'choose', offer: () => false, need: txRecurringInstance,
      ask: '¿Lo cambio solo en esta ocurrencia o también en las siguientes?', why: 'Es un gasto recurrente: podés cambiar solo esta vez o esta y las que siguen.' }
  ];

  editFlow({
    id: 'tx.edit', title: 'Editar un movimiento',
    hint: 'Un gasto, ingreso o reembolso: monto, fecha, cuenta, categoría…',
    keywords: [...editKeywords(['movimiento', 'gasto', 'ingreso', 'reembolso', 'transaccion']), 'cambiar monto de gasto', 'cambiar fecha de un gasto', 'cambiar categoria de un gasto'],
    intro: 'Vamos a editar un movimiento cargado. Abro su ficha y me decís qué cambiar.',
    start: async () => D.go('/home'),
    steps: ctx => [{
      key: 'month', type: 'choose', ask: '¿De qué mes es el movimiento?', why: 'Así te muestro la lista de ese mes.',
      options: async () => Array.from({ length: 12 }, (unused, index) => { const value = firstOfMonth(-index).slice(0, 7); return { value, label: formatMonthLabel(value) }; }),
      apply: async (c, value) => D.go(`/home?month=${value}`)
    }, {
      key: 'tx', type: 'choose', ask: '¿Cuál querés editar?',
      why: 'No aparecen los cobros de alquiler (se corrigen con «Deshacer un cobro de alquiler»), los pagos de obligaciones (con «Revertir un pago»), las transferencias (con «Editar una transferencia») ni las cuotas programadas.',
      options: async () => {
        const list = await cached(ctx, `tx:${ctx.a.month}`, () => API.transactions.list(ctx.a.month));
        return list.filter(item => !item.isTransfer && !item.rentCollectionId && !item.mirrorRentCollectionId && !item.obligationOccurrenceId && item.status !== 'pending')
          .sort((a, b) => String(b.fecha || b.date).localeCompare(String(a.fecha || a.date))).slice(0, 40)
          .map(item => ({ value: item.id, label: `${item.titulo || item.title || 'Sin título'} — ${money(item.monto ?? item.amount, item.currency || item.currencyCode)}`, hint: [day(item.fecha || item.date), item.isRecurringInstance ? 'Recurrente' : ''].filter(Boolean).join(' · ') }));
      },
      empty: 'No encontré movimientos para editar en ese mes.',
      apply: async (c, value) => {
        const list = await cached(c, `tx:${c.a.month}`, () => API.transactions.list(c.a.month));
        c.cache.record = list.find(item => item.id === value) || null;
        await cached(c, 'allAccounts', () => API.accounts.list());
        const categories = await cached(c, 'categories', () => API.categories.list());
        HomePage.showTransactionOptions(c.cache.record, Object.fromEntries(categories.map(item => [item.id, item])));
        const options = await D.dialog('Transacción', 8000);
        const edit = D.button(options, 'Editar');
        if (!edit) throw new Error('Este movimiento no se puede editar desde su ficha.');
        await D.click(edit);
        await D.dialog('Editar transacción', 12000);
      }
    }, ...editSteps(ctx, txFields(), { why: c => (txRecurringInstance(c) ? 'Es una ocurrencia de un gasto recurrente: al final te pregunto si el cambio vale solo para esta vez.' : '') })],
    summary: ctx => ({ title: 'Voy a editar este movimiento', lines: [ctx.labels.tx, ...editSummaryLines(ctx)] }),
    commit: clickSave('Guardar'),
    success: () => 'Listo: guardé los cambios del movimiento.'
  });

  // ── Transferencias ──

  const transferAccountCurrency = (ctx, key, fallback) => {
    const id = ctx.a[key] || (rec(ctx) || {})[key === 'from' ? 'fromAccountId' : 'toAccountId'];
    const account = (ctx.cache.allAccounts || []).find(item => item.id === id);
    return (account && account.currency) || (rec(ctx) || {})[fallback] || 'ARS';
  };

  const transferSameCurrency = ctx => transferAccountCurrency(ctx, 'from', 'fromCurrency') === transferAccountCurrency(ctx, 'to', 'toCurrency');

  const transferFields = () => [
    { key: 'from', label: 'Cuenta de origen', type: 'choose', control: byDomId('transfer-from'), ask: '¿De qué cuenta salió la plata?', why: 'Solo aparecen cuentas activas.' },
    { key: 'to', label: 'Cuenta de destino', type: 'choose', control: byDomId('transfer-to'), ask: '¿A qué cuenta llegó?', why: 'Tiene que ser distinta de la de origen.' },
    { key: 'sent', label: 'Importe enviado', type: 'money', control: byDomId('transfer-sent'), currency: c => transferAccountCurrency(c, 'from', 'fromCurrency'),
      ask: '¿Cuánto se envió?', why: 'En la moneda de la cuenta de origen. Si las dos cuentas son de la misma moneda, el importe recibido se iguala solo.',
      set: async (c, value) => {
        D.set(D.top().querySelector('#transfer-sent'), value);
        // Same currency: the app requires both amounts to match, so the received amount follows the sent one.
        if (!picked(c, 'received') && transferSameCurrency(c)) D.set(D.top().querySelector('#transfer-received'), value);
      } },
    { key: 'received', label: 'Importe recibido', type: 'money', control: byDomId('transfer-received'), currency: c => transferAccountCurrency(c, 'to', 'toCurrency'),
      ask: '¿Cuánto llegó realmente?', why: 'Es obligatorio si las cuentas tienen distinta moneda: la tasa sale de los importes reales. Con la misma moneda tiene que coincidir con lo enviado.',
      note: 'Obligatorio si cambia la moneda', optional: true, skipLabel: 'Lo mismo que se envió',
      need: c => (picked(c, 'from') || picked(c, 'to')) && !transferSameCurrency(c) },
    { key: 'date', label: 'Fecha', type: 'date', control: byDomId('transfer-date'), ask: '¿Qué día fue?', why: 'La fecha de la transferencia.' },
    { key: 'status', label: 'Estado', type: 'choose', control: byDomId('transfer-status'), ask: '¿Ya se hizo o está programada?', why: 'Una programada solo cuenta para el pronóstico de saldo.' },
    { key: 'reference', label: 'Descripción', control: byDomId('transfer-reference'), ask: '¿Qué descripción le ponés?', why: 'Opcional. Hasta 100 caracteres.', optional: true, skipLabel: 'Sin descripción' },
    { key: 'fee', label: 'Comisión', type: 'money', control: byDomId('transfer-fee'), currency: c => transferAccountCurrency(c, 'from', 'fromCurrency'),
      ask: '¿Cuánto cobraron de comisión?', why: 'Opcional, en la moneda de la cuenta de origen. Si hay comisión, elegí también su categoría.', optional: true, skipLabel: 'Sin comisión' },
    { key: 'feeCategory', label: 'Categoría de comisión', type: 'choose', keepEmpty: true, control: byDomId('transfer-fee-category'), ask: '¿En qué categoría va la comisión?', why: 'Solo se usa si hay comisión.' }
  ];

  editFlow({
    id: 'transfer.edit', title: 'Editar una transferencia',
    hint: 'Un pase de plata o conversión entre cuentas',
    keywords: [...editKeywords(['transferencia', 'conversion', 'pase de plata', 'traspaso']), 'cambiar importe de transferencia'],
    intro: 'Vamos a editar una transferencia o conversión entre cuentas. Abro su ficha en Configuración › Cuentas y me decís qué cambiar. Los saldos de las cuentas se recalculan.',
    start: async () => D.go('/settings?section=accounts'),
    steps: ctx => [{
      key: 'transfer', type: 'choose', ask: '¿Qué transferencia querés editar?', why: 'Te muestro las 30 más recientes.',
      options: async () => {
        const [list, accountList] = await Promise.all([cached(ctx, 'transfers', () => API.transfers.list()), cached(ctx, 'allAccounts', () => API.accounts.list())]);
        const name = id => ((accountList.find(item => item.id === id) || {}).nombre) || 'Cuenta archivada';
        return list.slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).slice(0, 30)
          .map(item => ({ value: item.id, label: `${name(item.fromAccountId)} → ${name(item.toAccountId)} · ${day(item.fecha)} · ${money(fromMinor(item.sentMinor, item.fromCurrency), item.fromCurrency)}`, hint: item.status === 'scheduled' ? 'Programada' : '' }));
      },
      empty: 'No hay transferencias cargadas.',
      apply: async (c, value) => {
        await cached(c, 'allAccounts', () => API.accounts.list());
        c.cache.record = (await cached(c, 'transfers', () => API.transfers.list())).find(item => item.id === value) || null;
        await D.go('/settings?section=accounts');
        const remove = await D.until(() => $(`[data-transfer-delete="${CSS.escape(value)}"]`), 10000, 'No encontré la transferencia en la pantalla.');
        D.focus(remove.parentElement.parentElement);
        await D.click(D.button(remove.parentElement, 'Editar'));
        await D.dialog('Transferencia o conversión', 10000);
      }
    }, ...editSteps(ctx, transferFields(), { why: 'Los ingresos a normalizar se cambian directamente en la ventana.' })],
    summary: ctx => ({ title: 'Voy a editar esta transferencia', lines: [`Transferencia: ${ctx.labels.transfer}`, ...editSummaryLines(ctx)], note: 'Los saldos de las dos cuentas se recalculan.' }),
    commit: clickSave('Guardar movimiento'),
    success: () => 'Listo: guardé los cambios de la transferencia.'
  });

  // ── Cuentas ──

  const currencyLocked = ctx => {
    const account = rec(ctx) || {};
    return Boolean(account.hasMovement || account.reconciled || (account.openingBalanceMinor !== null && account.openingBalanceMinor !== undefined));
  };
  const primaryBox = () => checkboxLabelled(D.top(), 'Cuenta principal');

  const accountFields = () => [
    { key: 'name', label: 'Nombre de cuenta', control: byDomId('account-name'), ask: '¿Cómo se llama la cuenta?', why: 'Por ejemplo «Banco Nación pesos». Hasta 80 caracteres.' },
    { key: 'currency', label: 'Moneda', type: 'choose', offer: c => !currencyLocked(c),
      ask: '¿En qué moneda es la cuenta?', why: 'Solo se puede cambiar mientras la cuenta no tenga movimientos ni saldo conciliado.',
      options: async () => $$('.currency-dropdown [data-currency]', D.top()).map(item => ({ value: item.dataset.currency, label: item.dataset.currency })),
      current: () => controlText(D.top().querySelector('#account-currency')) || (D.top().querySelector('#account-currency') || {}).textContent || '',
      set: async (c, value) => {
        await D.click(D.top().querySelector('#account-currency'));
        await D.click(D.top().querySelector(`.currency-dropdown [data-currency="${value}"]`));
      } },
    { key: 'owner', label: 'Titular de la cuenta', type: 'choose', keepEmpty: true, control: byDomId('account-owner'), ask: '¿De quién es la cuenta?', why: 'El titular de la cuenta.' },
    { key: 'lastFour', label: 'Últimos 4 dígitos', control: byDomId('account-last-four'), ask: '¿Cuáles son los últimos 4 dígitos?', why: 'Exactamente 4 números.', optional: true, skipLabel: 'Borrar los dígitos',
      set: async (c, value) => {
        if (value && !/^\d{4}$/.test(String(value).trim())) throw new Error('Tienen que ser exactamente 4 números, por ejemplo 1234.');
        D.set(D.top().querySelector('#account-last-four'), value || '');
      } },
    { key: 'primary', label: 'Cuenta principal', type: 'bool', control: primaryBox,
      offer: c => !(rec(c) || {}).parentId && Boolean(primaryBox()) && !primaryBox().disabled,
      ask: '¿Es la cuenta principal?', why: 'La principal es la que aparece elegida al cargar un movimiento. Si deja de serlo, te pido cuál pasa a ser la principal.',
      yes: 'Sí, es la principal', no: 'No',
      follow: () => [{
        key: 'newPrimary', type: 'choose', title: 'Nueva cuenta principal', when: c => (rec(c) || {}).primary && c.a.primary === 'no',
        ask: '¿Qué cuenta pasa a ser la principal?', why: 'Siempre tiene que haber una cuenta principal.',
        options: async () => D.options(D.top().querySelector('#account-new-primary')),
        apply: async (c, value) => D.set(D.top().querySelector('#account-new-primary'), value)
      }] }
  ];

  const accountCardStep = (ctx, button, dialogTitle) => ({
    key: 'account', type: 'choose', ask: '¿Qué cuenta?', why: typeof button === 'function' ? 'Marco la tarjeta de la cuenta y abro su ventana.' : `Marco la tarjeta de la cuenta y abro «${button}».`,
    options: async () => (await accounts(ctx)).map(item => ({
      value: item.id, label: item.nombre || item.name,
      hint: [item.currency, item.lastFour ? `dígitos ${item.lastFour}` : '', item.primary ? 'Principal' : ''].filter(Boolean).join(' · ')
    })),
    empty: 'No hay cuentas activas.',
    apply: async (c, value) => {
      c.cache.record = (await accounts(c)).find(item => item.id === value) || null;
      const card = await D.until(() => $(`article.settings-card[data-account-id="${CSS.escape(value)}"]`), 8000, 'No encontré la tarjeta de la cuenta.');
      D.focus(card);
      const target = typeof button === 'function' ? button(c) : button;
      await D.click($$('button', card).find(item => item.textContent.trim() === target && item.closest('article') === card));
      await D.dialog(dialogTitle, 8000);
    }
  });

  editFlow({
    id: 'account.edit', title: 'Editar una cuenta',
    hint: 'Nombre, moneda, titular, dígitos o cuenta principal',
    keywords: [...editKeywords(['cuenta', 'cuenta bancaria', 'tarjeta']), 'renombrar cuenta', 'cambiar titular de la cuenta', 'ultimos 4 digitos', 'cambiar cuenta principal'],
    intro: 'Vamos a editar una cuenta. Abro su ficha en Configuración y me decís qué cambiar.',
    start: async () => D.go('/settings?section=accounts'),
    steps: ctx => [accountCardStep(ctx, 'Editar', 'Editar cuenta'),
      ...editSteps(ctx, accountFields(), { why: c => (currencyLocked(c) ? 'La moneda no aparece porque la cuenta ya tiene movimientos o un saldo conciliado.' : '') })],
    summary: ctx => ({ title: 'Voy a editar la cuenta', lines: [`Cuenta: ${ctx.labels.account}`, ...editSummaryLines(ctx)] }),
    commit: clickSave('Guardar cuenta'),
    success: () => 'Listo: guardé los cambios de la cuenta.'
  });

  const movementBoxes = () => $$('.reconcile-movement-list input[type="checkbox"]', D.top());
  editFlow({
    id: 'account.reconcile', title: 'Conciliar o corregir el saldo de una cuenta',
    hint: 'El saldo inicial de una fecha y qué movimientos ya incluye',
    keywords: ['conciliar', 'conciliar saldo', 'editar conciliacion', 'corregir saldo', 'saldo inicial', 'saldo de apertura', 'ajustar saldo'],
    intro: 'Vamos a conciliar el saldo de una cuenta: decime cuánto había al inicio de una fecha y qué movimientos anteriores ya están incluidos en ese saldo.',
    start: async () => D.go('/settings?section=accounts'),
    steps: ctx => [accountCardStep(ctx, c => ((rec(c) || {}).reconciled ? 'Editar conciliación' : 'Conciliar saldo'), 'Conciliar saldo'), {
      key: 'balance', type: 'money', signed: true, title: 'Saldo', currency: c => (rec(c) || {}).currency || 'ARS',
      ask: '¿Cuál era el saldo al inicio de la fecha de referencia?', why: 'Puede ser cero o negativo (por ejemplo, un descubierto: -2.500).',
      apply: async (c, value) => D.set(D.top().querySelector('#opening-balance'), value)
    }, {
      key: 'date', type: 'date', title: 'Fecha de referencia', options: dateChoices([]),
      ask: '¿A qué fecha corresponde ese saldo?', why: 'El saldo es el del inicio de esa fecha: los movimientos de ese mismo día se suman después.',
      apply: async (c, value) => { D.set(D.top().querySelector('#opening-date'), value); await D.sleep(150); }
    }, {
      key: 'included', type: 'choose', title: 'Movimientos incluidos',
      ask: '¿Qué movimientos anteriores a esa fecha ya están incluidos en el saldo?', why: c => (movementBoxes().length ? `Hay ${movementBoxes().length} movimientos anteriores a esa fecha.` : 'No hay movimientos anteriores a esa fecha.'),
      options: async () => [
        ...(movementBoxes().length ? [{ value: 'all', label: 'Todos' }] : []),
        { value: 'none', label: 'Ninguno' },
        ...(movementBoxes().length ? [{ value: 'pick', label: 'Elegir cuáles' }] : [])
      ],
      apply: async (c, value) => { if (value !== 'pick') movementBoxes().forEach(box => D.set(box, value === 'all')); }
    }, {
      key: 'movements', type: 'multi', title: 'Movimientos elegidos', when: c => c.a.included === 'pick',
      ask: '¿Cuáles ya están incluidos?', why: 'Elegí uno o más.',
      options: async () => movementBoxes().map(box => ({ value: box.value, label: box.parentElement.textContent.trim() })),
      apply: async (c, value) => movementBoxes().forEach(box => D.set(box, value.includes(box.value)))
    }],
    summary: ctx => ({ title: 'Voy a guardar la conciliación', lines: [`Cuenta: ${ctx.labels.account}`, ...editSummaryLines(ctx)], note: 'El saldo de la cuenta se recalcula desde esa fecha.' }),
    commit: clickSave('Guardar conciliación'),
    success: () => 'Listo: guardé la conciliación de la cuenta.'
  });

  // ── Categorías ──

  const CATEGORY_COLORS = [['#FF6B6B', 'Rojo coral'], ['#4ECDC4', 'Turquesa'], ['#FFE66D', 'Amarillo'], ['#95E1D3', 'Verde agua'], ['#AA96DA', 'Lavanda'], ['#F38181', 'Rosa'],
    ['#A8D8EA', 'Celeste'], ['#FFA07A', 'Salmón'], ['#DDA0DD', 'Ciruela'], ['#98D8C8', 'Verde menta'], ['#F7DC6F', 'Amarillo maíz'], ['#85C1E9', 'Azul cielo']];
  const colorName = value => (CATEGORY_COLORS.find(item => item[0].toLowerCase() === String(value || '').toLowerCase()) || [value, value])[1];

  const categoryFields = () => [
    { key: 'name', label: 'Nombre', ask: '¿Cómo se llama la categoría?', why: 'Por ejemplo «Mantenimiento» o «Seguros».' },
    { key: 'parent', label: 'Categoría padre', type: 'choose', keepEmpty: true, ask: '¿Va dentro de otra categoría?',
      why: 'Solo se puede poner dentro de una categoría principal (no de una subcategoría). Si va sola, elegí «Ninguna».' },
    { key: 'color', label: 'Color', type: 'choose', ask: '¿De qué color la querés?', why: 'El color con el que aparece en los gráficos.',
      options: async () => CATEGORY_COLORS.map(([value, label]) => ({ value, label })),
      current: () => colorName((D.top().querySelector('.color-picker') || { dataset: {} }).dataset.selected),
      set: async (c, value) => D.click(D.top().querySelector(`.color-option[data-color="${value}"]`)) }
  ];

  editFlow({
    id: 'category.edit', title: 'Editar una categoría',
    hint: 'Nombre, categoría padre o color',
    keywords: [...editKeywords(['categoria', 'subcategoria']), 'renombrar categoria', 'mover categoria', 'color de la categoria'],
    intro: 'Vamos a editar una categoría. Abro su ficha en Configuración y me decís qué cambiar.',
    start: async () => D.go('/settings?section=categories'),
    steps: ctx => [{
      key: 'category', type: 'choose', ask: '¿Qué categoría querés editar?', why: 'Marco la categoría y abro el lápiz de edición.',
      options: async () => {
        const list = await cached(ctx, 'categories', () => API.categories.list());
        return list.map(item => ({ value: item.id, label: item.nombre, hint: item.parentId ? `Dentro de ${(list.find(other => other.id === item.parentId) || {}).nombre || 'otra'}` : '' }));
      },
      apply: async (c, value) => {
        const item = await D.until(() => $(`li[data-category-id="${CSS.escape(value)}"]`), 8000, 'No encontré la categoría en la pantalla.');
        D.focus(item);
        await D.click(item.querySelector('button[title="Editar"]'));
        await D.dialog('Editar categoría', 8000);
      }
    }, ...editSteps(ctx, categoryFields())],
    summary: ctx => ({ title: 'Voy a editar la categoría', lines: [`Categoría: ${ctx.labels.category}`, ...editSummaryLines(ctx)] }),
    commit: clickSave('Guardar'),
    success: () => 'Listo: guardé los cambios de la categoría.'
  });

  // ── Avisos: cuándo aparece cada uno ──

  const alertForm = () => $('[data-alert-settings]');
  const alertTypeRows = () => $$('[data-alert-type]', alertForm()).filter(row => row.querySelector('input'));
  const overrideRows = () => $$('[data-alert-override]', alertForm());

  const alertFields = () => [
    { key: 'lead', label: 'Anticipación de un tipo de aviso', type: 'multi', note: 'Cuántos días antes aparece',
      ask: '¿De qué tipos de aviso querés cambiar la anticipación?', why: 'Para cada uno te pido cuántos días antes tiene que aparecer.',
      options: async () => alertTypeRows().map(row => ({ value: row.dataset.alertType, label: row.querySelector('strong').textContent.trim(), hint: `Ahora: ${row.querySelector('input').value} días` })),
      set: async () => {},
      display: value => value.map(type => { const row = alertTypeRows().find(item => item.dataset.alertType === type); return row ? row.querySelector('strong').textContent.trim() : type; }).join(', '),
      follow: ctx => (ctx.a.lead || []).map(type => {
        const row = () => alertTypeRows().find(item => item.dataset.alertType === type);
        const name = row() ? row().querySelector('strong').textContent.trim() : type;
        return {
          key: `lead.${type}`, type: 'number', min: 0, max: 365, title: `Días para «${name}»`,
          ask: `«${name}»: ¿cuántos días antes tiene que aparecer?`, why: c => `Un número entre 0 y 365. Ahora: ${row() ? row().querySelector('input').value : '?'}.`,
          apply: async (c, value) => D.set(row().querySelector('input'), String(value))
        };
      }) },
    { key: 'override', label: 'Agregar o cambiar una excepción', type: 'choose', note: 'Otra anticipación para un bien, obligación o cuenta',
      ask: '¿Para qué tipo de aviso es la excepción?', why: 'Una excepción usa otra anticipación para un bien, una obligación o una cuenta puntual. Si ya existe para el mismo elemento, la reemplazo.',
      control: () => $('#alert-override-type'), current: () => '',
      follow: () => [
        { key: 'overrideScope', type: 'choose', title: 'Se aplica a', ask: '¿A qué se aplica?', why: 'Un bien, una obligación o una cuenta.',
          options: async () => D.options($('#alert-override-scope')), apply: async (c, value) => D.set($('#alert-override-scope'), value) },
        { key: 'overrideTarget', type: 'choose', title: 'Elemento', ask: '¿A cuál?', why: 'El elemento puntual que tiene otra anticipación.',
          options: async () => D.options($('#alert-override-target')), apply: async (c, value) => D.set($('#alert-override-target'), value) },
        { key: 'overrideDays', type: 'number', min: 0, max: 365, title: 'Días de la excepción', ask: '¿Cuántos días antes tiene que aparecer para ese elemento?', why: 'Un número entre 0 y 365.',
          apply: async (c, value) => {
            D.set($('#alert-override-days'), String(value));
            await D.click(D.button($('[data-alert-override-form]'), 'Agregar'));
          } }
      ] },
    { key: 'removeOverride', label: 'Quitar una excepción', type: 'choose', offer: () => overrideRows().length > 0,
      ask: '¿Qué excepción quito?', why: 'Ese aviso vuelve a usar la anticipación de su tipo.',
      options: async () => overrideRows().map(row => ({ value: row.dataset.alertOverride, label: `${row.querySelector('strong').textContent.trim()} · ${row.querySelector('p').textContent.trim()}` })),
      current: () => '',
      set: async (c, value) => {
        const row = overrideRows().find(item => item.dataset.alertOverride === value);
        if (!row) throw new Error('No encontré esa excepción en la pantalla.');
        await D.click(D.button(row, 'Eliminar'));
        const confirm = await D.dialog('Eliminar excepción', 8000);
        await D.click(confirm.querySelector('[data-confirm-action]'));
      } },
    { key: 'horizon', label: 'Horizonte de pronóstico (días)', type: 'number', min: 1, max: 365, control: () => $('#alert-horizon'),
      ask: '¿Cuántos días hacia adelante mira el pronóstico de saldo?', why: 'Los avisos de saldo bajo miran esa cantidad de días. Entre 1 y 365.' },
    { key: 'daily', label: 'Revisión diaria en el servidor', type: 'bool', control: () => checkboxLabelled(alertForm(), 'Revisión diaria en el servidor'),
      ask: '¿Querés que el servidor revise los avisos todos los días?', why: 'Son avisos internos: no se mandan correos ni se hacen pagos.', yes: 'Sí', no: 'No' }
  ];

  editFlow({
    id: 'alerts.edit', title: 'Editar los avisos',
    hint: 'Cuántos días antes aparece cada aviso, excepciones y pronóstico',
    keywords: [...editKeywords(['avisos', 'aviso', 'alertas', 'recordatorios']), 'anticipacion de avisos', 'dias de anticipacion', 'excepcion de aviso', 'horizonte de pronostico'],
    intro: 'Vamos a editar los avisos. Los avisos en sí no se editan: se resuelven pagando, cobrando o con «Ver qué tengo pendiente». Acá se cambia cuándo aparece cada uno.',
    start: async () => { await D.go('/settings?section=alerts'); await D.refresh(); await D.until(alertForm, 8000, 'No se abrió la configuración de avisos.'); },
    steps: ctx => editSteps(ctx, alertFields()),
    summary: ctx => ({ title: 'Voy a guardar las preferencias de avisos', lines: editSummaryLines(ctx) }),
    commit: async () => {
      await D.click(D.button(alertForm(), 'Guardar'));
      return {};
    },
    success: () => 'Listo: guardé las preferencias de avisos.'
  });

  // ── Mi usuario ──

  flow({
    id: 'profile.view', group: 'edit', kind: 'show', title: 'Mi usuario: email o contraseña',
    hint: 'Te llevo a Perfil para cambiarlos',
    keywords: ['cambiar email', 'cambiar correo', 'cambiar contrasena', 'cambiar clave', 'mi usuario', 'editar perfil', 'mi perfil'],
    start: async () => D.go('/profile'),
    steps: () => [],
    success: () => 'Te llevé a Perfil. Tocá «Acciones de cuenta» y elegí «Cambiar email» o «Cambiar contraseña». Por seguridad no escribo contraseñas en esta conversación: completalas vos en esa ventana.'
  });

  // Every object of the app that can be edited, in the order of the menu «Editar un objeto».
  const EDIT_FLOWS = ['asset.edit', 'entity.tenant.edit', 'entity.owner.edit', 'entity.provider.edit', 'rent.edit', 'obl.edit', 'occ.edit', 'tx.edit',
    'transfer.edit', 'account.edit', 'account.reconcile', 'category.edit', 'alerts.edit', 'profile.view'];

  const DELETE_FLOWS = ['entity.tenant.delete', 'entity.owner.delete', 'entity.provider.delete', 'asset.delete', 'rent.delete', 'obl.delete',
    'account.delete', 'category.delete', 'tx.delete', 'transfer.delete', 'asset.noteDelete', 'asset.documentDelete'];

  // ───────────── Menus ─────────────

  const MENUS = {
    root: {
      title: '¿Qué necesitás hacer?',
      text: 'Elegí una opción o escribí con tus palabras (por ejemplo «pagar expensas» o «cobrar alquiler»).',
      options: [
        { label: 'Alquileres e inquilinos', hint: 'Declarar, cobrar, ajustar o terminar', menu: 'rent', route: '/assets' },
        { label: 'Pagar impuestos, servicios y expensas', hint: 'Pagos y comprobantes del inquilino', menu: 'obl', route: '/obligations' },
        { label: 'Ver qué tengo pendiente', hint: 'Lo que vence o hay que cobrar', flow: 'alerts.review' },
        { label: 'Anotar dinero que entró o salió', hint: 'Gastos, ingresos y transferencias', menu: 'tx', route: '/home' },
        { label: 'Mis propiedades y vehículos', hint: 'Agregar, ver ficha e historial', menu: 'asset', route: '/assets' },
        { label: 'Personas, cuentas y categorías', hint: 'Inquilinos, titulares, proveedores', menu: 'setup', route: '/settings' },
        { label: 'Editar un objeto', hint: 'Bienes, personas, alquileres, obligaciones, movimientos, cuentas, avisos…', menu: 'edit' },
        { label: 'Corregir algo que salió mal', hint: 'Revertir, anular o borrar', menu: 'fix' },
        { label: 'Aprender cómo se hace algo', hint: 'El manual paso a paso', manual: true }
      ]
    },
    rent: { title: 'Alquileres e inquilinos', text: '¿Qué querés hacer con los alquileres?', flows: ['rent.collect', 'rent.declare', 'rent.adjust', 'rent.end', 'rent.view', 'rent.edit', 'obl.resolve', 'entity.tenant', 'entity.tenant.edit', 'rent.delete', 'entity.tenant.delete'] },
    obl: { title: 'Impuestos, servicios y expensas', text: '¿Qué necesitás?', flows: ['obl.pay', 'obl.resolve', 'obl.create', 'obl.edit', 'occ.edit', 'obl.view', 'obl.revert', 'obl.cancel', 'obl.delete'] },
    tx: { title: 'Dinero que entró o salió', text: '¿Qué querés anotar?', flows: ['tx.expense', 'tx.income', 'tx.transfer', 'tx.refund', 'tx.month', 'tx.edit', 'transfer.edit', 'tx.delete', 'transfer.delete'] },
    asset: { title: 'Propiedades y vehículos', text: '¿Qué querés hacer?', flows: ['asset.view', 'asset.history', 'asset.create', 'asset.edit', 'asset.note', 'rent.declare', 'asset.delete', 'asset.noteDelete', 'asset.documentDelete'] },
    setup: { title: 'Personas, cuentas y categorías', text: '¿Qué querés agregar, editar o eliminar?', flows: ['entity.tenant', 'entity.owner', 'entity.provider', 'account.create', 'category.create', 'entity.tenant.edit', 'entity.owner.edit', 'entity.provider.edit', 'account.edit', 'account.reconcile', 'category.edit', 'entity.tenant.delete', 'entity.owner.delete', 'entity.provider.delete', 'account.delete', 'category.delete'] },
    fix: { title: 'Corregir algo que salió mal', text: '¿Qué salió mal? Si fue lo último que hice yo, también podés tocar «Deshacer última acción».', flows: ['obl.revert', 'obl.void', 'rent.undoCollection', 'tx.delete', 'obl.cancel', { menu: 'edit', label: 'Editar un dato cargado', hint: 'Bienes, personas, alquileres, movimientos, cuentas…' }, { menu: 'del', label: 'Eliminar algo', hint: 'Inquilino, titular, proveedor, bien, cuenta, categoría…' }, 'logs.view'] },
    edit: { title: 'Editar un objeto', text: '¿Qué necesitás editar? Elegí el tipo de objeto: después te muestro cuáles hay y qué datos se pueden cambiar.', flows: EDIT_FLOWS },
    del: { title: 'Eliminar algo', text: '¿Qué querés eliminar? Antes de eliminar te muestro qué es y te pido que confirmes.', flows: DELETE_FLOWS }
  };

  flow({
    id: 'rent.undoCollection', group: 'fix', final: true, title: 'Deshacer un cobro de alquiler',
    hint: 'Si cargaste mal un cobro',
    keywords: ['deshacer cobro', 'cobro mal', 'cobre mal', 'anular cobro'],
    intro: 'Vamos a deshacer un cobro mal registrado. El mes vuelve a quedar pendiente y se puede cobrar de nuevo, bien.',
    start: async () => D.go('/assets'),
    steps: ctx => [{
      key: 'asset', type: 'choose', ask: '¿De qué propiedad es el cobro?', why: 'Solo aparecen los inmuebles con alquiler vigente.',
      options: async () => (await assets(ctx)).filter(item => item.activeDeclarationId).map(item => ({ value: item.id, label: item.name })),
      empty: 'No hay inmuebles con un alquiler vigente.',
      apply: async (c, value) => openRentalWindow(c, value, 'periodos'),
      label: (value, c) => assetName(c, value)
    }, {
      key: 'month', type: 'choose', ask: '¿Qué mes?', why: 'Te muestro los meses con cobros registrados, del más nuevo al más viejo.',
      options: async () => (await cached(ctx, `months:${ctx.a.asset}`, () => API.rentals.months(ctx.a.asset)))
        .filter(item => (item.collectionIds || []).length).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12)
        .map(item => ({ value: item.key, label: `${monthName(item.period || item.date)} — vence el ${day(item.date)}`, hint: item.status === 'collected' ? 'Cobrado' : 'Cobrado en parte' })),
      empty: 'Ese alquiler no tiene cobros registrados.',
      apply: async (c, value) => {
        const dialog = D.top();
        const row = dialog && dialog.querySelector(`tr[data-rent-month="${CSS.escape(value)}"]`);
        D.focus(row);
        const button = row && row.querySelector('[data-undo-collection]');
        if (!button) throw new Error('No encontré el botón «Deshacer cobro» de ese mes en la pantalla.');
        await D.click(button);
        await D.dialog('Deshacer cobro', 8000);
      }
    }, formTextStep('reason', () => D.top().querySelector('[data-undo-reason]'), '¿Por qué lo deshacés?', 'El motivo es obligatorio y queda en el historial del bien.',
      { options: () => [{ value: 'Cobro cargado por error', label: '«Cobro cargado por error»' }, { value: 'Importe equivocado', label: '«Importe equivocado»' }, { value: 'Cuenta equivocada', label: '«Cuenta equivocada»' }] })],
    summary: ctx => ({ title: 'Voy a deshacer este cobro', lines: [`Propiedad: ${ctx.labels.asset}`, `Mes: ${ctx.labels.month}`, `Motivo: ${ctx.a.reason}`], note: 'Se borran los ingresos de ese mes y vuelve a figurar pendiente de cobro.' }),
    finalNote: 'Deshacer un cobro no se puede revertir: si te equivocás, se vuelve a cobrar con «Cobrar el alquiler de un mes».',
    commit: async () => { const dialog = D.top(); await D.click(dialog.querySelector('[data-undo-confirm]')); return { dialog }; },
    success: ctx => `Listo: deshice el cobro de ${ctx.labels.month}. Ya lo podés volver a cobrar.`
  });

  const byId = Object.fromEntries(FLOWS.map(item => [item.id, item]));

  // Words → flows, for "escribí con tus palabras". Accent- and case-insensitive; the best matches win.
  const normalize = text => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();
  function search(text) {
    const query = normalize(text);
    if (query.length < 3) return [];
    const words = query.split(' ').filter(word => word.length > 2);
    // "eliminar / borrar / quitar / dar de baja": the delete cases that already match go first.
    const deleteIntent = words.some(word => /^(elimin|borr|quit)/.test(word)) || query.includes('dar de baja');
    // "editar / modificar / corregir / cambiar": the edit cases that already match go first.
    const editIntent = !deleteIntent && words.some(word => /^(edit|modific|corregi|cambi)/.test(word));
    return FLOWS.filter(item => !item.hidden).map(item => {
      let score = 0;
      (item.keywords || []).forEach(keyword => {
        const key = normalize(keyword);
        if (query.includes(key)) score += 3 + key.split(' ').length;
        else {
          const parts = key.split(' ').filter(part => part.length > 2);
          if (parts.length && parts.every(part => words.some(word => word.startsWith(part.slice(0, 4))))) score += 2;
        }
      });
      const title = normalize(item.title);
      words.forEach(word => { if (title.includes(word)) score += 1; });
      if (deleteIntent && item.deletes && score >= 2) score += 8;
      if (editIntent && item.edits && score >= 2) score += 6;
      return { flow: item, score };
    }).filter(item => item.score >= 2).sort((a, b) => b.score - a.score).slice(0, 5).map(item => item.flow);
  }

  return { FLOWS, MENUS, byId, search, normalize, helpers: { today, day, money, shift } };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AssistantFlows;
