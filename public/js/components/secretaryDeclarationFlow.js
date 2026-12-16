const SecretaryDeclarationFlow = {
  labels: { locacion: 'Locación', comodato: 'Comodato', mutuo: 'Mutuo' },

  async discard(draft) {
    const plan = draft.plan;
    draft.plan = null;
    if (plan) await API.secretary.discardDeclaration(plan.proposalId);
  },

  async apply(chat, session, patch, text) {
    const draft = session.declarationDraft ||= { modalities: {} };
    await this.discard(draft);
    if (!chat.current(session)) return;
    const reference = chat.normalize(text);
    const recent = chat.recentRecord(session, 'property');
    const referringBack = /\b(?:acaba(?:mos|s) de|esta (?:casa|propiedad)|esa (?:casa|propiedad)|declarale|le declar\w*)\b/.test(reference);
    if (patch.assetName && chat.normalize(patch.assetName) !== chat.normalize(draft.assetName)) {
      draft.assetName = patch.assetName;
      draft.asset = recent && (chat.normalize(recent.name) === chat.normalize(patch.assetName) ||
        (referringBack && chat.normalize(recent.name).includes(chat.normalize(patch.assetName)))) ? recent : null;
      draft.options = null;
      draft.responsibilities = null;
      draft.optionalReviewed = false;
    }
    if (Array.isArray(patch.tenantNames) && patch.tenantNames.length) {
      draft.tenantNames = patch.tenantNames;
      draft.tenantIds = null;
    }
    if (typeof patch.notes === 'string') draft.notes = patch.notes;
    const updates = Array.isArray(patch.modalities) ? patch.modalities : [];
    const selected = Object.keys(this.labels).filter(kind => new RegExp(`\\b${kind}\\b`).test(reference));
    const remove = /\b(?:quita|elimina|saca|borra)\b/.test(reference);
    const replace = /\b(?:solo|solamente|unicamente)\b/.test(reference);
    if (selected.length && replace) {
      for (const kind of Object.keys(draft.modalities)) if (!selected.includes(kind)) delete draft.modalities[kind];
    }
    for (const kind of Object.keys(this.labels)) {
      if (remove && selected.includes(kind)) {
        delete draft.modalities[kind];
        continue;
      }
      const change = updates.find(item => item?.kind === kind);
      if (change || selected.includes(kind)) {
        draft.modalities[kind] ||= { kind };
        if (change) Object.assign(draft.modalities[kind], Object.fromEntries(Object.entries(change).filter(([, value]) => value != null)));
      }
    }
    if (!draft.asset && !draft.assetName && draft.step !== 'asset' && recent &&
      (reference.includes(chat.normalize(recent.name)) || referringBack)) draft.asset = recent;
    await this.advance(chat, session);
  },

  async lookup(chat, session, draft) {
    if (!draft.asset) {
      const assets = await API.assets.list({ type: 'immovable' });
      if (!chat.current(session)) return;
      const target = chat.normalize(draft.assetName);
      const matches = assets.filter(item => item.type === 'immovable' && (!target || chat.normalize(item.name) === target));
      if (matches.length !== 1) {
        draft.step = 'asset';
        chat.addMessage('assistant', matches.length ? '¿Para cuál de estos inmuebles querés declarar el alquiler?' : 'No encontré un inmueble con ese nombre. Decime el título que figura en Bienes.');
        chat.showChoices(session, [...matches.map(asset => [`${asset.name}${asset.location ? ` · ${asset.location}` : ''}`, async () => {
          draft.asset = asset;
          await this.lookup(chat, session, draft);
        }]), ['Cancelar', () => this.cancel(chat, session)]]);
        return;
      }
      [draft.asset] = matches;
    }
    const [asset, owners] = await Promise.all([API.assets.get(draft.asset.id), API.owners.list()]);
    if (!chat.current(session)) return;
    draft.asset = { id: asset.id, name: asset.name };
    const today = typeof getToday === 'function' ? getToday() : new Date().toISOString().slice(0, 10);
    const holderIds = new Set((asset.ownerships || []).filter(item => !item.endDate || item.endDate >= today).map(item => item.ownerId));
    draft.options = owners.filter(item => item.roles?.includes('tenant') && !holderIds.has(item.id)).map(item => ({ id: item.id, label: item.name }));
    if (draft.tenantIds?.some(id => !draft.options.some(item => item.id === id))) draft.tenantIds = null;
    draft.obligations = (asset.obligations || []).filter(item => ['owner', 'tenant'].includes(item.responsibilityType));
    await this.advance(chat, session);
  },

  async advance(chat, session) {
    if (!chat.current(session)) return;
    const draft = session.declarationDraft;
    const cancel = ['Cancelar', () => this.cancel(chat, session)];
    const ask = (step, question, choices = []) => {
      draft.step = step;
      chat.addMessage('assistant', question);
      chat.showChoices(session, [...choices, cancel]);
    };
    if (!draft.options) {
      const asset = draft.asset?.name || draft.assetName;
      return ask('lookup', asset ? `Voy a preparar la declaración de «${asset}». ¿Consulto los inquilinos registrados${draft.asset ? '' : ' y verifico el inmueble'}?` :
        '¿Consulto los inmuebles y los inquilinos registrados para preparar la declaración?', [['Sí, consultar', () => this.lookup(chat, session, draft)]]);
    }
    if (!draft.tenantIds && draft.tenantNames?.length) {
      const matches = draft.tenantNames.map(name => chat.matchChoice(draft.options, name));
      if (matches.every(Boolean)) draft.tenantIds = [...new Set(matches.map(item => item.id))];
    }
    if (!draft.tenantIds) {
      return ask('tenant', draft.options.length ? '¿Quién va a alquilar el inmueble? Podés escribir los nombres de todos los inquilinos.' :
        'Primero cargá al menos un inquilino en Configuración → Personas. Después podés volver a consultar.', draft.options.length ? [] : [['Volver a consultar', () => this.lookup(chat, session, draft)]]);
    }
    const modalities = Object.values(draft.modalities);
    if (!modalities.length) return ask('modality', '¿Qué modalidades incluimos? Podés indicar una o más: Locación, Comodato o Mutuo.');
    for (const modality of modalities) {
      const label = this.labels[modality.kind];
      draft.askingModality = modality.kind;
      if (!modality.startDate) return ask('details', `¿En qué fecha empieza ${label}? Indicá el día, mes y año.`);
      if (!modality.amount || !modality.currencyCode) return ask('details', `¿Cuál es el monto mensual${modality.kind === 'locacion' ? ' sin IVA' : ''} y la moneda de ${label}?`);
    }
    draft.askingModality = null;
    if (!draft.optionalReviewed) {
      return ask('optional', 'Podés agregar por modalidad la fecha de finalización, frecuencia y criterio de ajuste, e IVA solo para Locación. También podés agregar notas o revisar las obligaciones del bien. ¿Agregamos algún dato opcional?',
        [['Revisar la declaración', async () => { draft.optionalReviewed = true; await this.advance(chat, session); }],
          ...(draft.obligations.length ? [['Asignar obligaciones', () => this.assignObligations(chat, session, draft)]] : []),
          ['Abrir declaración en Bienes', () => this.openForm(chat, session, draft)]]);
    }
    const obligationResponsibilities = Object.entries(draft.responsibilities || {}).map(([obligationId, responsibilityType]) => ({ obligationId, responsibilityType }));
    const plan = await API.secretary.previewDeclaration({ assetId: draft.asset.id, tenantIds: draft.tenantIds, modalities, notes: draft.notes || '', obligationResponsibilities });
    if (!chat.current(session)) return;
    draft.plan = plan;
    const { details } = plan;
    ask('confirm', [
      `Declaración para «${details.asset.name}»`,
      `Inquilinos: ${details.tenants.map(item => item.name).join(', ')}`,
      ...details.modalities.map(item => `${this.labels[item.kind]}: ${item.currencyCode} ${item.amount}${item.kind === 'locacion' ? ` netos · IVA ${item.ivaPercent ?? 0}%` : ''} por mes. Inicio: ${formatDate(item.startDate)}. Fin: ${item.endDate ? formatDate(item.endDate) : 'sin indicar'}. Ajuste: ${item.adjustmentFrequencyMonths ? `cada ${item.adjustmentFrequencyMonths} meses` : 'sin frecuencia'}${item.adjustmentCriterion ? ` (${item.adjustmentCriterion})` : ''}.`),
      ...((details.obligations || []).length ? details.obligations.map(item => `Obligación «${item.title}»: ${item.responsibilityType === 'tenant' ? 'Inquilino' : 'Titular'}`) : ['Obligaciones: sin cambios de responsable.']),
      `Notas: ${details.notes || 'sin indicar'}. La declaración genera períodos de alquiler. ¿Confirmás?`
    ].join('\n'), [
      ['Sí, declarar alquiler', () => this.execute(chat, session)],
      ['Cambiar datos de la declaración', async () => {
        await this.discard(draft);
        if (!chat.current(session)) return;
        draft.optionalReviewed = false;
        await this.advance(chat, session);
      }]
    ]);
  },

  assignObligations(chat, session, draft) {
    const update = (item, type) => {
      draft.responsibilities ||= {};
      if (item.responsibilityType === type) delete draft.responsibilities[item.id];
      else draft.responsibilities[item.id] = type;
      this.assignObligations(chat, session, draft);
    };
    chat.addMessage('assistant', 'Elegí quién va a quedar a cargo de cada obligación. Los cambios se guardan con la declaración.');
    chat.showChoices(session, [
      ...draft.obligations.flatMap(item => ['owner', 'tenant'].map(type => {
        const selected = (draft.responsibilities?.[item.id] || item.responsibilityType) === type;
        return [`${item.title} · ${type === 'tenant' ? 'Inquilino' : 'Titular'}${selected ? ' (seleccionado)' : ''}`, () => update(item, type)];
      })),
      ['Volver a la declaración', () => this.advance(chat, session)]
    ]);
  },

  async openForm(chat, session, draft) {
    await chat.showAssets(session, 'No pude abrir Bienes. La declaración sigue pendiente.');
    if (!chat.current(session)) return;
    await AssetsPage.openDeclaration(draft.asset.id, { newDeclaration: true, initialDraft: draft, onDone: async result => {
      if (chat.current(session) && session.declarationDraft === draft) {
        session.declarationDraft = null;
        chat.clearChoices(session);
        chat.rememberRecord(session, 'property', draft.asset);
        chat.rememberRecord(session, 'rentalDeclaration', { id: result.id, name: draft.asset.name });
        chat.addMessage('assistant', `Se guardó la declaración de «${draft.asset.name}».`);
      }
      await AssetsPage.render();
    } });
  },

  async command(chat, session, text) {
    const draft = session.declarationDraft;
    if (!draft) return false;
    const command = chat.normalize(text);
    const names = draft.step === 'tenant' && draft.options && (chat.matchChoice(draft.options, text) ? [text] : text.split(/\s*,\s*|\s+y\s+/i));
    const tenants = names && names.map(name => chat.matchChoice(draft.options, name));
    const date = draft.step === 'details' && draft.askingModality && /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})$/.test(command)
      ? AssistantRunner.parseDate(command) : null;
    if (/^(cancelar?|cancelalo|no lo hagas)$/.test(command) || (command === 'no' && draft.step !== 'optional')) await this.cancel(chat, session);
    else if (draft.step === 'lookup' && /^(si|si,? consulta|consulta|busca)$/.test(command)) await this.lookup(chat, session, draft);
    else if (draft.step === 'optional' && /^(no|sin datos opcionales|revisar|continuar)$/.test(command)) {
      draft.optionalReviewed = true;
      await this.advance(chat, session);
    } else if (draft.plan && /^(si|confirmo|si,? confirmo|hacelo|declara(?:lo)?)$/.test(command)) await this.execute(chat, session);
    else if (tenants && tenants.every(Boolean)) {
      draft.tenantIds = [...new Set(tenants.map(item => item.id))];
      await this.advance(chat, session);
    } else if (date && !draft.modalities[draft.askingModality].startDate) {
      draft.modalities[draft.askingModality].startDate = date;
      await this.advance(chat, session);
    } else return false;
    return true;
  },

  async cancel(chat, session) {
    await this.discard(session.declarationDraft);
    session.declarationDraft = null;
    if (!chat.current(session)) return;
    chat.clearChoices(session);
    chat.addMessage('assistant', 'Cancelé la declaración. No guardé el alquiler.');
  },

  async execute(chat, session) {
    const draft = session.declarationDraft;
    if (!draft?.plan) return;
    try {
      const result = await API.secretary.confirmDeclaration(draft.plan.proposalId);
      session.declarationDraft = null;
      if (!chat.current(session)) return;
      chat.rememberRecord(session, 'property', result.asset);
      chat.rememberRecord(session, 'rentalDeclaration', { id: result.id, name: result.asset.name });
      chat.clearChoices(session);
      chat.addMessage('assistant', `Declaré el alquiler de «${result.asset.name}» con ${result.modalities.map(item => this.labels[item.kind]).join(' y ')}. Los cobros se registran por separado.`);
      await AssistantDrive.refresh();
    } catch (error) {
      if (error.status === 409 && chat.current(session)) {
        draft.plan = null;
        chat.showChoices(session, [['Revisar de nuevo', () => this.advance(chat, session)], ['Cancelar', () => this.cancel(chat, session)]]);
      }
      throw error;
    }
  }
};
