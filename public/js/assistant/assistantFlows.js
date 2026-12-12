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
  const D = AssistantDrive;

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
  const resolvable = obligation => shown(obligation).filter(occ => occ.tenantDueAmount !== undefined && !occ.resolution && occ.status !== 'cancelled');
  const withPayments = obligation => (obligation.occurrences || []).filter(occ => !tenantOnly(obligation, occ) && !occ.resolution && (occ.paymentIds || []).length)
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

  // ───────────── Edit-flow helpers ─────────────
  // An edit flow opens the real edit dialog, asks which fields to change, and then only asks those. Every answer is
  // written into the same control the person would use, so the app's own validation and rules still apply.

  const editedField = (ctx, key) => Array.isArray(ctx.a.fields) && ctx.a.fields.includes(key);

  // "¿Qué querés cambiar?" plus one conditional step per field; a field is asked only when it was picked.
  const editSteps = fields => [
    {
      key: 'fields', type: 'multi',
      ask: '¿Qué querés cambiar?',
      why: 'Elegí uno o más datos (por número o tocándolos). Solo te pregunto esos y dejo el resto como está.',
      options: () => fields.map(field => ({ value: field.key, label: field.label })),
      apply: async () => {}
    },
    ...fields.map(field => {
      const step = {
        key: field.key, type: field.type || 'text', ask: field.ask, why: field.why,
        when: ctx => editedField(ctx, field.key),
        apply: async (ctx, value) => {
          const control = field.selector ? field.selector(ctx) : D.field(D.top(), field.label, { prefix: field.prefix });
          await D.set(control, value == null ? '' : value);
        }
      };
      if (field.type === 'date') step.options = dateChoices(field.more || []);
      else if (field.options) step.options = field.options;
      if (field.min !== undefined) step.min = field.min;
      if (field.optional) { step.optional = true; step.skipLabel = field.skipLabel || 'Borrar el valor'; }
      return step;
    })
  ];

  // Lines for the summary, in the order the fields were picked, using each field's visible name.
  const editSummaryLines = (ctx, fields) => {
    const labels = Object.fromEntries(fields.map(field => [field.key, field.label]));
    return (ctx.a.fields || []).map(key => `${labels[key] || key}: ${ctx.labels[key]}`).filter(Boolean);
  };

  const ASSET_EDIT_FIELDS = asset => (asset.type === 'immovable' ? [
    { key: 'title', label: 'Título', ask: '¿Qué título querés ponerle?', why: 'El nombre con el que aparece en la lista.' },
    { key: 'propertyKind', label: 'Tipo', type: 'choose', ask: '¿Qué tipo de inmueble es?', why: 'Define el tipo de contrato que sugiere la app.',
      options: async () => D.options(D.field(D.top(), 'Tipo')).filter(item => item.value !== '__add-kind__') },
    { key: 'characteristics', label: 'Características', ask: '¿Qué características tiene?', why: 'Opcional. Podés borrar lo que estaba.', optional: true },
    { key: 'location', label: 'Ubicación', ask: '¿Dónde queda?', why: 'Opcional. La dirección del inmueble.', optional: true },
    { key: 'coveredAreaM2', label: 'Superficie cubierta (m²)', type: 'number', min: 0, ask: '¿Cuántos m² cubiertos tiene?', why: 'Solo el número, sin «m²».', optional: true },
    { key: 'freeAreaM2', label: 'Superficie libre (m²)', type: 'number', min: 0, ask: '¿Cuántos m² libres tiene?', why: 'Solo el número, sin «m²».', optional: true },
    { key: 'cadastralId', label: 'Identificación catastral', ask: '¿Cuál es la identificación catastral?', why: 'Opcional.', optional: true },
    { key: 'deedNumber', label: 'Número de escritura', ask: '¿Cuál es el número de escritura?', why: 'Opcional.', optional: true },
    { key: 'deedDate', label: 'Fecha de escritura', type: 'date', ask: '¿Cuál es la fecha de la escritura?', why: 'Opcional. Escribila como día-mes-año.', optional: true, skipLabel: 'Borrar la fecha' },
    { key: 'registryNumber', label: 'Número de matrícula', ask: '¿Cuál es el número de matrícula?', why: 'Opcional.', optional: true },
    { key: 'constructionEndDate', label: 'Fecha de final de obra', type: 'date', ask: '¿Cuándo terminó la obra?', why: 'Opcional. Escribila como día-mes-año.', optional: true, skipLabel: 'Borrar la fecha' },
    { key: 'constructionDate', label: 'Fecha de construcción', type: 'date', ask: '¿Cuándo se construyó?', why: 'Opcional. Se usa para calcular la antigüedad.', optional: true, skipLabel: 'Borrar la fecha' },
    { key: 'notes', label: 'Notas', ask: '¿Qué querés anotar?', why: 'Opcional.', optional: true }
  ] : [
    { key: 'title', label: 'Título', ask: '¿Qué título querés ponerle?', why: 'El nombre con el que aparece en la lista.' },
    { key: 'brand', label: 'Marca', ask: '¿Qué marca y modelo es?', why: 'Opcional.', optional: true },
    { key: 'plate', label: 'Dominio', ask: '¿Cuál es la patente?', why: 'Opcional.', optional: true },
    { key: 'mileage', label: 'KMs', ask: '¿Cuántos kilómetros tiene?', why: 'Opcional.', optional: true },
    { key: 'color', label: 'Color', ask: '¿De qué color es?', why: 'Opcional.', optional: true },
    { key: 'notes', label: 'Notas', ask: '¿Qué querés anotar?', why: 'Opcional.', optional: true }
  ]);

  const ENTITY_EDIT_FIELDS = entity => (entity && entity.kind === 'person' ? [
    { key: 'firstName', label: 'Nombre', ask: '¿Cuál es el nombre?', why: 'Solo el nombre de pila.' },
    { key: 'lastName', label: 'Apellido', ask: '¿Y el apellido?', why: 'Obligatorio.' },
    { key: 'dni', label: 'DNI', ask: '¿Cuál es el DNI?', why: 'Solo números y puntos.', optional: true },
    { key: 'phone', label: 'Teléfono', ask: '¿Un teléfono de contacto?', why: 'Opcional.', optional: true },
    { key: 'email', label: 'Correo electrónico', ask: '¿Un correo electrónico?', why: 'Opcional.', optional: true },
    { key: 'notes', label: 'Notas generales', ask: '¿Alguna nota sobre esta persona?', why: 'Opcional.', optional: true }
  ] : [
    { key: 'business', label: 'Razón social', ask: '¿Cuál es la razón social?', why: 'El nombre de la empresa.' },
    { key: 'taxId', label: 'CUIL/CUIT', ask: '¿Cuál es el CUIT?', why: 'Opcional.', optional: true },
    { key: 'phone', label: 'Teléfono', ask: '¿Un teléfono de contacto?', why: 'Opcional.', optional: true },
    { key: 'email', label: 'Correo electrónico', ask: '¿Un correo electrónico?', why: 'Opcional.', optional: true },
    { key: 'address', label: 'Dirección', ask: '¿Cuál es la dirección?', why: 'Opcional.', optional: true },
    { key: 'notes', label: 'Notas generales', ask: '¿Alguna nota sobre esta organización?', why: 'Opcional.', optional: true }
  ]);

  const ACCOUNT_EDIT_FIELDS = [
    { key: 'name', label: 'Nombre de cuenta', selector: () => D.top().querySelector('#account-name'), ask: '¿Cómo se llama la cuenta?', why: 'Por ejemplo «Banco Nación pesos».' },
    { key: 'owner', label: 'Titular de la cuenta', type: 'choose', selector: () => D.top().querySelector('#account-owner'),
      ask: '¿De quién es la cuenta?', why: 'El titular de la cuenta.',
      options: async () => D.options(D.top().querySelector('#account-owner'), { keepEmpty: true }) },
    { key: 'lastFour', label: 'Últimos 4 dígitos', selector: () => D.top().querySelector('#account-last-four'), ask: '¿Cuáles son los últimos 4 dígitos?', why: 'Solo 4 números.', optional: true, skipLabel: 'Borrar los dígitos' }
  ];

  const CATEGORY_EDIT_FIELDS = [
    { key: 'name', label: 'Nombre', ask: '¿Cómo se llama la categoría?', why: 'Por ejemplo «Mantenimiento» o «Seguros».' },
    { key: 'parent', label: 'Categoría padre', type: 'choose', ask: '¿Va dentro de otra categoría?', why: 'Si la ponés dentro de otra, suma en esa categoría.',
      options: async () => D.options(D.field(D.top(), 'Categoría padre'), { keepEmpty: true }) }
  ];

  const TX_EDIT_FIELDS = [
    { key: 'title', label: 'Título', selector: () => D.top().querySelector('#transaction-title'), ask: '¿Qué título le ponés?', why: 'Si lo dejás vacío en la app se usa el nombre de la categoría.' },
    { key: 'amount', label: 'Monto', type: 'money', selector: () => D.top().querySelector('#transaction-amount'), ask: '¿Cuál es el importe?', why: 'El monto del movimiento.' },
    { key: 'date', label: 'Fecha', type: 'date', selector: () => D.top().querySelector('#transaction-date'), ask: '¿Qué día fue?', why: 'La fecha del movimiento.' },
    { key: 'comments', label: 'Comentarios', selector: () => D.top().querySelector('#transaction-comments'), ask: '¿Querés dejar un comentario?', why: 'Opcional.', optional: true, skipLabel: 'Borrar el comentario' }
  ];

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
          formMoneyStep(`${kind}.amount`, inBox(`Monto original (${title})`), `${title}: ¿cuánto se cobra por mes?`,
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
          const limit = shift(today(), { days: 45 });
          return months.filter(item => !['collected', 'cancelled'].includes(item.status) && item.date <= limit)
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(item => {
              const pending = (item.parts || []).filter(part => Number(part.remainingAmount) > 0)
                .map(part => money(part.remainingAmount, part.currencyCode)).join(' + ');
              const late = item.date < today() ? ' · vencido' : '';
              return { value: item.key, label: `${monthName(item.period || item.date)} — vence el ${day(item.date)}`, hint: `Falta cobrar ${pending}${late}` };
            });
        },
        empty: 'Ese alquiler no tiene meses pendientes de cobro por ahora.',
        apply: async (c, value) => {
          const dialog = D.top();
          const row = dialog && dialog.querySelector(`tr[data-rent-month="${CSS.escape(value)}"]`);
          D.focus(row);
          const button = row && $$('button', row).find(item => item.textContent.trim() === 'Registrar cobro');
          if (button) await D.click(button);
          else RentalPeriods.collectMonth(c.a.asset, value, null);
          await D.dialog('Registrar cobro', 12000);
        }
      }];
      const dialog = D.top();
      if (ctx.a.month && dialog && D.title(dialog).startsWith('Registrar cobro')) {
        $$('fieldset[data-rent-line]', dialog).forEach(set => {
          const kind = set.dataset.rentLine;
          const amountInput = $$('input[data-money-input]', set).find(item => (item.getAttribute('aria-label') || '').startsWith('Importe '));
          const L = amountInput ? amountInput.getAttribute('aria-label').slice('Importe '.length) : modalityTitle(kind);
          const pendingMatch = /pendiente\s+(.+)$/i.exec((set.querySelector('legend') || {}).textContent || '');
          const inSet = label => () => D.field(D.top().querySelector(`fieldset[data-rent-line="${kind}"]`), label);
          steps.push(
            formMoneyStep(`${kind}.amount`, inSet(`Importe ${L}`), `${L}: ¿cuánto te pagaron?`,
              'Si es menos de lo pendiente, queda como pago parcial y el resto sigue pendiente.',
              { options: () => [{ value: amountInput ? MoneyInput.value(amountInput) : null, label: `Todo lo pendiente${pendingMatch ? ` (${pendingMatch[1]})` : ''}` }].filter(item => item.value) }),
            {
              key: `${kind}.account`, type: 'choose',
              ask: `${L}: ¿a qué cuenta entró el dinero?`,
              why: 'Solo aparecen cuentas de la moneda del alquiler. El dinero se suma al saldo de esa cuenta.',
              options: async () => D.options(inSet(`Cuenta (${L})`)()),
              apply: async (c, value) => D.set(inSet(`Cuenta (${L})`)(), value)
            },
            formDateStep(`${kind}.date`, inSet(`Fecha de cobro (${L})`), `${L}: ¿qué día te pagaron?`, 'No puede ser una fecha futura.'),
            {
              key: `${kind}.method`, type: 'choose',
              ask: `${L}: ¿cómo te pagaron?`,
              why: 'Si fue con cheque, te pregunto en cuántos días se cobra y la app te avisa cuando llegue la fecha.',
              options: async () => [{ value: 'Transferencia', label: 'Transferencia' }, { value: 'Efectivo', label: 'Efectivo' }, { value: 'Cheque', label: 'Cheque' }],
              apply: async (c, value) => D.set(inSet(`Medio de cobro (${L})`)(), value)
            },
            {
              key: `${kind}.days`, type: 'number', when: c => c.a[`${kind}.method`] === 'Cheque',
              ask: `${L}: ¿en cuántos días se cobra el cheque?`,
              why: 'Entre 1 y 365 días. El ingreso se registra en la fecha en que se cobra el cheque.',
              options: () => [30, 60, 90].map(value => ({ value, label: `${value} días` })),
              min: 1, max: 365,
              apply: async (c, value) => D.set(inSet(`Días para cobrar el cheque (${L})`)(), value)
            },
            {
              key: `${kind}.class`, type: 'choose',
              ask: `${L}: ¿se facturó?`,
              why: 'A = declarado (con factura). B = sin facturar. La locación suele ser A; comodato y mutuo, B.',
              options: async () => [{ value: 'A', label: 'Sí, con factura (A)' }, { value: 'B', label: 'No, sin factura (B)' }],
              apply: async (c, value) => D.set(inSet(`Clasificación ${L}`)(), value)
            },
            {
              key: `${kind}.tenantAccount`, type: 'choose',
              when: () => { const box = D.top() && D.top().querySelector(`fieldset[data-rent-line="${kind}"] [data-tenant-account-box]`); return Boolean(box && !box.hidden && box.offsetParent !== null); },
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
      Object.keys(ctx.a).filter(key => key.endsWith('.amount')).forEach(key => {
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
    intro: 'Vamos a registrar que el inquilino pagó una cuenta que está a su cargo. Esto no mueve dinero de tus cuentas: deja constancia del pago.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, resolvable, 'Te muestro los bienes con cuentas a cargo del inquilino que esperan su comprobante.'),
      obligationStep(ctx, resolvable, '¿Qué cuenta pagó el inquilino?'),
      {
        ...occurrenceStep(ctx, resolvable, '¿Qué vencimiento pagó?', 'tenantDueAmount'),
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
        { options: () => { const input = D.field(D.top(), 'Importe pagado por el inquilino'); const value = input && MoneyInput.value(input); return value ? [{ value, label: `Lo que le correspondía (${input.value})` }] : []; } }),
      formDateStep('date', () => D.field(D.top(), 'Fecha de resolución'), '¿Qué día lo registrás?', 'Normalmente hoy, el día que recibiste el comprobante.'),
      formTextStep('notes', () => D.field(D.top(), 'Notas'), '¿Qué nota le pongo?', 'Es obligatoria. Por ejemplo: «Pagó con comprobante 1234».',
        { options: notesSuggestions(ctx, 'El inquilino pagó') })
    ],
    summary: ctx => ({
      title: 'Voy a registrar que el inquilino pagó',
      lines: [`Cuenta: ${ctx.labels.obligation}`, ctx.labels.occurrence, `Inquilino: ${ctx.labels.tenant}`, `Importe: ${ctx.labels.amount}`, `Fecha: ${day(ctx.a.date)}`, `Nota: ${ctx.a.notes}`],
      note: 'No cambia saldos ni gastos: solo deja constancia y quita el aviso.'
    }),
    commit: clickSave('Registrar resolución'),
    success: ctx => `Listo: quedó registrado que el inquilino pagó ${ctx.labels.obligation}.`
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
    intro: 'Vamos a anular la constancia de que el inquilino pagó una cuenta. El vencimiento vuelve a figurar como pendiente de comprobante.',
    start: async () => D.go('/obligations'),
    steps: ctx => [
      assetStep(ctx, withResolution, 'Te muestro los bienes con pagos del inquilino registrados.'),
      obligationStep(ctx, withResolution, '¿Qué cuenta?'),
      {
        ...occurrenceStep(ctx, withResolution, '¿Qué vencimiento?', 'tenantDueAmount'),
        apply: async c => {
          const { obligation, occurrence } = await obligationPair(c);
          ObligationsPage.voidResolution(obligation, occurrence);
          await D.dialog('Anular resolución', 10000);
        }
      },
      formTextStep('reason', () => D.top().querySelector('[data-undo-reason]'), '¿Por qué la anulás?', 'El motivo es obligatorio y queda en el historial.',
        { options: () => [{ value: 'Registrado por error', label: '«Registrado por error»' }, { value: 'El comprobante no era válido', label: '«El comprobante no era válido»' }] })
    ],
    summary: ctx => ({ title: 'Voy a anular el pago del inquilino', lines: [`Cuenta: ${ctx.labels.obligation}`, ctx.labels.occurrence, `Motivo: ${ctx.a.reason}`] }),
    finalNote: 'No se puede deshacer automáticamente: si te equivocás, se vuelve a registrar con «El inquilino pagó una cuenta».',
    commit: async () => { const dialog = D.top(); await D.click(dialog.querySelector('[data-undo-confirm]')); return { dialog }; },
    success: ctx => `Listo: anulé el pago del inquilino de ${ctx.labels.obligation}.`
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
    keywords: ['nuevo bien', 'agregar propiedad', 'nueva propiedad', 'compre un departamento', 'auto nuevo', 'agregar auto'],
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
    { ...formTextStep('plate', () => D.field(D.top(), 'Dominio'), '¿Cuál es la patente?', 'Opcional.', { optional: true, skipLabel: 'No indicar' }), when: c => c.a.kind === 'movable' }
    ],
    summary: ctx => ({ title: 'Voy a crear este bien', lines: [`Nombre: ${ctx.a.title}`, `Tipo: ${ctx.labels.kind}${ctx.labels.propertyKind ? ` · ${ctx.labels.propertyKind}` : ''}`, `Titular: ${ctx.labels.owner}`, ...(ctx.a.location ? [`Ubicación: ${ctx.a.location}`] : []), ...(ctx.a.brand ? [`Marca: ${ctx.a.brand}`] : []), ...(ctx.a.plate ? [`Patente: ${ctx.a.plate}`] : [])] }),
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
      return { title: `Voy a agregar este ${noun}`, lines: [`Nombre: ${name}`, ...(ctx.a.dni ? [`DNI: ${ctx.a.dni}`] : []), ...(ctx.a.taxId ? [`CUIT: ${ctx.a.taxId}`] : []), ...(ctx.a.phone ? [`Teléfono: ${ctx.a.phone}`] : []), ...(ctx.labels.categories ? [`Categorías: ${ctx.labels.categories}`] : [])] };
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
    rent_due: alert => ({ flow: 'rent.collect', preset: { asset: alert.assetId, month: alert.monthKey } }),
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
  // Each case opens the real edit window of the record, asks which data to change and only asks those. It ends with
  // the screen's own save button, so the same rules and validations apply. Editing does not keep the previous values,
  // so these cases are marked `final` and the summary warns about it before the person confirms.
  const editFinalNote = 'La app no guarda una copia de los valores anteriores: si algo queda mal, hay que volver a editarlo.';

  const obligationHasPayments = ctx => {
    const item = (ctx.cache.obligations || []).find(entry => entry.id === ctx.a.obligation);
    return Boolean(item && (item.occurrences || []).some(occurrence => Number(occurrence.totalPaid) > 0));
  };

  const OBL_EDIT_FIELDS = [
    { key: 'title', label: 'Nombre', ask: '¿Cómo se llama la cuenta a pagar?', why: 'El nombre que ves en la lista, por ejemplo «Luz Edenor».' },
    { key: 'amount', label: 'Importe estimado', type: 'money', ask: '¿Cuál es el importe estimado?', why: 'El monto que se espera pagar en cada vencimiento.' },
    { key: 'notes', label: 'Notas', ask: '¿Querés dejar una nota?', why: 'Opcional. Podés borrar la que estaba.', optional: true, skipLabel: 'Borrar la nota' }
  ];

  flow({
    id: 'asset.edit', group: 'asset', final: true, title: 'Editar un bien',
    hint: 'Corregir o completar los datos de una propiedad o vehículo',
    keywords: ['editar bien', 'editar propiedad', 'modificar bien', 'modificar propiedad', 'corregir bien', 'cambiar datos del bien', 'editar inmueble', 'editar auto', 'numero de escritura', 'numero de matricula', 'fecha de final de obra'],
    intro: 'Vamos a editar un bien. Abro su ficha para editar y me decís qué datos cambiar: solo completo esos y dejo el resto como está. No se guarda nada hasta que confirmes.',
    start: async () => D.go('/assets'),
    steps: ctx => {
      const asset = (ctx.cache.assets || []).find(item => item.id === ctx.a.asset) || { type: 'immovable' };
      return [{
        key: 'asset', type: 'choose', ask: '¿Qué bien querés editar?', why: 'Te abro su ficha y marco el botón «Editar».',
        options: async () => (await assets(ctx)).map(item => ({
          value: item.id, label: item.name,
          hint: [item.location, item.propertyKind || item.brand].filter(Boolean).join(' · ')
        })),
        apply: async (c, value) => {
          const card = await focusAssetCard(value);
          await D.click(D.button(card, 'Editar'));
          await D.dialog('Editar bien', 12000);
        }
      }, ...editSteps(ASSET_EDIT_FIELDS(asset))];
    },
    summary: ctx => {
      const asset = (ctx.cache.assets || []).find(item => item.id === ctx.a.asset) || {};
      return { title: `Voy a editar «${asset.name || ''}»`, lines: editSummaryLines(ctx, ASSET_EDIT_FIELDS(asset)) };
    },
    finalNote: editFinalNote,
    // Two-step save on the asset screen: "Guardar cambios" shows the confirmation, then "Confirmar y guardar" saves.
    commit: async () => {
      const dialog = D.top();
      await D.click($$('.modal-footer button, button', dialog).find(item => item.textContent.trim() === 'Guardar cambios'));
      const confirm = await D.until(() => dialog.querySelector('[data-save-confirm] button'), 8000, 'No apareció la confirmación para guardar el bien.');
      await D.click(confirm);
      return { dialog };
    },
    success: () => 'Listo: guardé los cambios del bien.'
  });

  const entityEditFlow = (role, section, noun, keywords) => flow({
    id: `entity.${role}.edit`, group: 'setup', final: true, title: `Editar ${noun.toLowerCase()}`,
    hint: role === 'tenant' ? 'Corregir los datos de alguien que alquila' : role === 'owner' ? 'Corregir los datos del dueño de bienes o cuentas' : 'Corregir los datos de un proveedor',
    keywords,
    intro: `Vamos a editar ${noun.toLowerCase()}. Abro su ficha en Configuración y me decís qué datos cambiar.`,
    start: async () => D.go(`/settings?section=${section}`),
    steps: ctx => {
      const entity = (ctx.cache.owners || []).find(item => item.id === ctx.a.entity) || null;
      return [{
        key: 'entity', type: 'choose', ask: '¿A quién querés editar?', why: 'Marco su ficha y abro «Editar».',
        options: async () => (await owners(ctx)).filter(item => (item.roles || ['owner']).includes(role))
          .map(item => ({ value: item.id, label: item.name, hint: item.kind === 'entity' ? 'Organización' : 'Persona' })),
        empty: 'No hay registros para editar con este rol. Primero agregá uno.',
        apply: async (c, value) => {
          const card = await D.until(() => $(`article[data-entity-id="${CSS.escape(value)}"]`), 8000, 'No encontré la ficha de esta persona.');
          D.focus(card);
          await D.click(D.button(card, 'Editar'));
          await D.dialog(`Editar ${ENTITY_ROLE_TITLES[role]}`, 10000);
        }
      }, ...editSteps(ENTITY_EDIT_FIELDS(entity))];
    },
    summary: ctx => {
      const entity = (ctx.cache.owners || []).find(item => item.id === ctx.a.entity) || null;
      return { title: `Voy a editar «${ctx.labels.entity || ''}»`, lines: editSummaryLines(ctx, ENTITY_EDIT_FIELDS(entity)) };
    },
    finalNote: editFinalNote,
    commit: clickSave('Guardar cambios'),
    success: () => 'Listo: guardé los cambios del registro.'
  });

  entityEditFlow('tenant', 'tenants', 'Inquilino', ['editar inquilino', 'modificar inquilino', 'corregir inquilino', 'cambiar datos del inquilino', 'editar tenant']);
  entityEditFlow('owner', 'owners', 'Titular', ['editar titular', 'modificar titular', 'corregir titular', 'cambiar datos del titular', 'editar propietario', 'modificar propietario']);
  entityEditFlow('provider', 'providers', 'Proveedor', ['editar proveedor', 'modificar proveedor', 'corregir proveedor', 'cambiar datos del proveedor']);

  flow({
    id: 'account.edit', group: 'setup', final: true, title: 'Editar una cuenta',
    hint: 'Cambiar el nombre, el titular o los últimos 4 dígitos',
    keywords: ['editar cuenta', 'modificar cuenta', 'cambiar nombre de cuenta', 'renombrar cuenta', 'cambiar titular de la cuenta', 'ultimos 4 digitos'],
    intro: 'Vamos a editar una cuenta. Abro su ficha en Configuración y me decís qué cambiar.',
    start: async () => D.go('/settings?section=accounts'),
    steps: ctx => [{
      key: 'account', type: 'choose', ask: '¿Qué cuenta querés editar?', why: 'Marco la tarjeta de la cuenta y abro «Editar».',
      options: async () => (await accounts(ctx)).map(item => ({
        value: item.id, label: item.name,
        hint: [item.currency, item.lastFour ? `dígitos ${item.lastFour}` : ''].filter(Boolean).join(' · ')
      })),
      apply: async (c, value) => {
        const card = await D.until(() => $(`article.settings-card[data-account-id="${CSS.escape(value)}"]`), 8000, 'No encontré la tarjeta de la cuenta.');
        D.focus(card);
        await D.click(D.button(card, 'Editar'));
        await D.dialog('Editar cuenta', 8000);
      }
    }, ...editSteps(ACCOUNT_EDIT_FIELDS)],
    summary: ctx => ({ title: 'Voy a editar la cuenta', lines: [`Cuenta: ${ctx.labels.account}`, ...editSummaryLines(ctx, ACCOUNT_EDIT_FIELDS)] }),
    finalNote: editFinalNote,
    commit: clickSave('Guardar cuenta'),
    success: () => 'Listo: guardé los cambios de la cuenta.'
  });

  flow({
    id: 'category.edit', group: 'setup', final: true, title: 'Editar una categoría',
    hint: 'Cambiar el nombre o la categoría padre',
    keywords: ['editar categoria', 'renombrar categoria', 'cambiar nombre de categoria', 'mover categoria', 'cambiar categoria padre', 'modificar categoria'],
    intro: 'Vamos a editar una categoría. Abro su ficha en Configuración y me decís qué cambiar.',
    start: async () => D.go('/settings?section=categories'),
    steps: ctx => [{
      key: 'category', type: 'choose', ask: '¿Qué categoría querés editar?', why: 'Marco la categoría y abro el lápiz de edición.',
      options: async () => (await cached(ctx, 'categories', () => API.categories.list())).map(item => ({ value: item.id, label: item.nombre })),
      apply: async (c, value) => {
        const item = await D.until(() => $(`li[data-category-id="${CSS.escape(value)}"]`), 8000, 'No encontré la categoría en la pantalla.');
        D.focus(item);
        await D.click(item.querySelector('button[title="Editar"]'));
        await D.dialog('Editar categoría', 8000);
      }
    }, ...editSteps(CATEGORY_EDIT_FIELDS)],
    summary: ctx => ({ title: 'Voy a editar la categoría', lines: [`Categoría: ${ctx.labels.category}`, ...editSummaryLines(ctx, CATEGORY_EDIT_FIELDS)] }),
    finalNote: editFinalNote,
    commit: clickSave('Guardar'),
    success: () => 'Listo: guardé los cambios de la categoría.'
  });

  flow({
    id: 'obl.edit', group: 'obl', final: true, title: 'Editar una cuenta a pagar (obligación)',
    hint: 'Corregir el nombre, el importe estimado o las notas',
    keywords: ['editar obligacion', 'editar cuenta a pagar', 'modificar obligacion', 'corregir importe', 'cambiar importe estimado', 'editar impuesto', 'editar servicio', 'cambiar nombre de la obligacion'],
    intro: 'Vamos a editar una obligación (una cuenta, impuesto o servicio a pagar). Abro su ficha y me decís qué cambiar. Si ya tiene pagos, te pido desde qué fecha se aplican los cambios.',
    start: async () => D.go('/obligations'),
    steps: ctx => [{
      key: 'obligation', type: 'choose', ask: '¿Qué obligación querés editar?', why: 'Marco la tarjeta y abro «Editar».',
      options: async () => (await obligations(ctx)).map(item => ({
        value: item.id, label: item.title,
        hint: [item.providerName, item.assetName].filter(Boolean).join(' · ')
      })),
      apply: async (c, value) => {
        await showObligationsOf('__none__');
        const card = await focusObligation(value);
        if (!card) throw new Error('No encontré la obligación en la pantalla.');
        const button = [...card.querySelectorAll('button.btn-secondary')].find(item => item.textContent.trim() === 'Editar');
        await D.click(button);
        await D.dialog('Editar obligación', 10000);
      }
    }, ...editSteps(OBL_EDIT_FIELDS), {
      key: 'effectiveFrom', type: 'date',
      when: ctx => obligationHasPayments(ctx),
      ask: '¿Desde cuándo se aplican los cambios?', why: 'La obligación ya tiene pagos: los cambios valen para los próximos vencimientos, desde una fecha de hoy en adelante.',
      options: async () => [{ value: today(), label: `Hoy (${day(today())})` }, ...[1, 2, 3].map(offset => { const value = firstOfMonth(offset); return { value, label: `Desde el 1 de ${monthName(firstOfMonth(offset))}` }; })],
      apply: async (ctx, value) => D.set(D.field(D.top(), 'Aplicar cambios desde', { prefix: true }), value)
    }],
    summary: ctx => {
      const lines = [`Obligación: ${ctx.labels.obligation}`, ...editSummaryLines(ctx, OBL_EDIT_FIELDS)];
      if (ctx.a.effectiveFrom) lines.push(`Se aplican desde: ${day(ctx.a.effectiveFrom)}`);
      return { title: 'Voy a editar esta obligación', lines, note: obligationHasPayments(ctx) ? 'Los pagos ya registrados no se modifican.' : '' };
    },
    finalNote: editFinalNote,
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

  flow({
    id: 'tx.edit', group: 'tx', final: true, title: 'Editar un movimiento',
    hint: 'Corregir un gasto, ingreso o reembolso',
    keywords: ['editar movimiento', 'editar gasto', 'editar ingreso', 'corregir gasto', 'corregir movimiento', 'cambiar monto de gasto', 'modificar movimiento', 'cambiar fecha de un gasto', 'editar reembolso'],
    intro: 'Vamos a editar un movimiento cargado. Abro su ficha y me decís qué cambiar. Los cobros de alquiler y los pagos de cuentas se corrigen con sus propias opciones.',
    start: async () => D.go('/home'),
    steps: ctx => [{
      key: 'month', type: 'choose', ask: '¿De qué mes es el movimiento?', why: 'Así te muestro la lista de ese mes.',
      options: async () => [0, -1, -2].map(offset => { const value = firstOfMonth(offset).slice(0, 7); return { value, label: formatMonthLabel(value) }; }),
      apply: async (c, value) => D.go(`/home?month=${value}`)
    }, {
      key: 'tx', type: 'choose', ask: '¿Cuál querés editar?', why: 'Te muestro gastos, ingresos y reembolsos comunes de ese mes.',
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
        const options = await D.dialog('Transacción', 8000);
        await D.click(D.button(options, 'Editar'));
        await D.dialog('Editar transacción', 12000);
      }
    }, ...editSteps(TX_EDIT_FIELDS)],
    summary: ctx => ({ title: 'Voy a editar este movimiento', lines: [ctx.labels.tx, ...editSummaryLines(ctx, TX_EDIT_FIELDS)] }),
    finalNote: editFinalNote,
    commit: clickSave('Guardar'),
    success: () => 'Listo: guardé los cambios del movimiento.'
  });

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
        { label: 'Corregir algo que salió mal', hint: 'Revertir, anular o borrar', menu: 'fix' },
        { label: 'Aprender cómo se hace algo', hint: 'El manual paso a paso', manual: true }
      ]
    },
    rent: { title: 'Alquileres e inquilinos', text: '¿Qué querés hacer con los alquileres?', flows: ['rent.collect', 'rent.declare', 'rent.adjust', 'rent.end', 'rent.view', 'obl.resolve', 'entity.tenant', 'entity.tenant.edit', 'rent.delete', 'entity.tenant.delete'] },
    obl: { title: 'Impuestos, servicios y expensas', text: '¿Qué necesitás?', flows: ['obl.pay', 'obl.resolve', 'obl.create', 'obl.edit', 'obl.view', 'obl.revert', 'obl.cancel', 'obl.delete'] },
    tx: { title: 'Dinero que entró o salió', text: '¿Qué querés anotar?', flows: ['tx.expense', 'tx.income', 'tx.transfer', 'tx.refund', 'tx.month', 'tx.edit', 'tx.delete', 'transfer.delete'] },
    asset: { title: 'Propiedades y vehículos', text: '¿Qué querés hacer?', flows: ['asset.view', 'asset.history', 'asset.create', 'asset.edit', 'asset.note', 'rent.declare', 'asset.delete', 'asset.noteDelete', 'asset.documentDelete'] },
    setup: { title: 'Personas, cuentas y categorías', text: '¿Qué querés agregar, editar o eliminar?', flows: ['entity.tenant', 'entity.owner', 'entity.provider', 'account.create', 'category.create', 'entity.tenant.edit', 'entity.owner.edit', 'entity.provider.edit', 'account.edit', 'category.edit', 'entity.tenant.delete', 'entity.owner.delete', 'entity.provider.delete', 'account.delete', 'category.delete'] },
    fix: { title: 'Corregir algo que salió mal', text: '¿Qué salió mal? Si fue lo último que hice yo, también podés tocar «Deshacer última acción».', flows: ['obl.revert', 'obl.void', 'rent.undoCollection', 'tx.delete', 'obl.cancel', { menu: 'del', label: 'Eliminar algo', hint: 'Inquilino, titular, proveedor, bien, cuenta, categoría…' }, 'logs.view'] },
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
      return { flow: item, score };
    }).filter(item => item.score >= 2).sort((a, b) => b.score - a.score).slice(0, 5).map(item => item.flow);
  }

  return { FLOWS, MENUS, byId, search, normalize, helpers: { today, day, money, shift } };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AssistantFlows;
