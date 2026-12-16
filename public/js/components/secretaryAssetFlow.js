// Chat-side collection of fields. The asset service owns validation, the preview and the save.
const SecretaryAssetFlow = {
  async discard(session) {
    const plan = session.assetPlan;
    session.assetPlan = null;
    if (plan) await API.assets.discardSecretaryAsset(plan.proposalId);
  },

  async apply(chat, session, change) {
    await this.discard(session);
    chat.clearChoices(session);
    const draft = session.assetDraft || (session.assetDraft = {});
    if (change.owner) draft.ownerId = null;
    if (change.kind) draft.kindId = null;
    const { details, ...fields } = change;
    Object.assign(draft, fields);
    if (details) draft.details = { ...draft.details, ...details };
    await this.advance(chat, session);
  },

  async loadChoices(chat, session) {
    const options = await API.assets.secretaryOptions();
    if (!chat.current(session)) return;
    session.assetOptions = options;
    await this.advance(chat, session);
  },

  async advance(chat, session) {
    if (!chat.current(session)) return;
    chat.clearChoices(session);
    const draft = session.assetDraft;
    const options = session.assetOptions;
    const cancel = ['Cancelar alta', () => this.cancel(chat, session)];
    if (!draft?.name) {
      chat.addMessage('assistant', '¿Qué nombre le pongo al inmueble?');
      draft.awaiting = 'name';
      chat.showChoices(session, [cancel]);
      return;
    }
    if (!options) {
      draft.awaiting = 'lookup';
      chat.addMessage('assistant', `Para preparar «${draft.name}», necesito consultar los tipos de inmueble y titulares disponibles. ¿Los busco?`);
      chat.showChoices(session, [['Sí, consultar tipos y titulares', () => this.loadChoices(chat, session)], cancel]);
      return;
    }

    if (draft.sample) {
      if (options.sampleAllowed) {
        draft.kindId ||= SecretaryChat.matchChoice(options.kinds, 'casa')?.id;
        draft.ownerId ||= options.owners[0]?.id;
        draft.location ??= 'Ubicación ficticia de prueba';
        draft.sampleApplied = true;
      } else {
        chat.addMessage('assistant', 'Puedo proponer datos ficticios en la cuenta de prueba. En esta cuenta necesito el tipo y el titular reales.');
      }
      draft.sample = false;
    }

    const kind = SecretaryChat.matchChoice(options.kinds, draft.kind, draft.kindId);
    if (!kind) {
      draft.awaiting = 'kind';
      chat.addMessage('assistant', `¿Qué tipo de inmueble es «${draft.name}»?`);
      chat.showChoices(session, [...options.kinds.map(item => [item.label, () => this.apply(chat, session, { kindId: item.id })]), cancel]);
      return;
    }
    const owner = SecretaryChat.matchChoice(options.owners, draft.owner, draft.ownerId);
    if (!owner) {
      draft.awaiting = 'owner';
      chat.addMessage('assistant', options.owners.length ? `¿Quién es el titular de «${draft.name}»? Podés escribir el nombre o elegirlo.` : 'Primero hace falta dar de alta un titular en Configuración.');
      chat.showChoices(session, [...options.owners.map((item, index, items) => [
        items.filter(candidate => candidate.label === item.label).length > 1 ? `${item.label} (${index + 1})` : item.label,
        () => this.apply(chat, session, { ownerId: item.id })
      ]), cancel]);
      return;
    }

    if (!draft.optionalReviewed && !draft.sampleApplied) {
      draft.awaiting = 'optional';
      const labels = [!Object.hasOwn(draft, 'location') && 'Ubicación', ...Object.entries(SecretaryAssetFields)
        .filter(([key]) => !Object.hasOwn(draft.details || {}, key)).map(([, field]) => field.label)].filter(Boolean);
      if (labels.length) {
        chat.addMessage('assistant', `Ya tengo los datos obligatorios. Podés agregar datos opcionales: ${labels.join(', ')}. ¿Querés agregar alguno o seguimos con el resumen?`);
        chat.showChoices(session, [['Seguir al resumen', () => this.apply(chat, session, { optionalReviewed: true })], cancel]);
        return;
      }
    }
    draft.awaiting = null;
    const input = { name: draft.name, location: draft.location || '', propertyKind: kind.id, ownerId: owner.id, details: draft.details };
    const preview = await API.assets.previewSecretaryAsset(input);
    if (!chat.current(session)) return;
    const { details } = preview;
    session.assetPlan = { ...preview, input };
    chat.addMessage('assistant', [
      draft.sampleApplied ? 'Estos son los datos de prueba que propongo.' : 'Este es el plan.',
      '1. Voy a abrir Bienes y completar Nuevo bien.',
      `   Nombre: ${details.name}\n   Tipo: ${details.propertyKind}\n   Titular: ${details.owner}`,
      details.location ? `   Ubicación: ${details.location}` : '   Ubicación: sin indicar',
      ...Object.entries(details.extra || {}).map(([key, value]) => `   ${SecretaryAssetFields[key].label}: ${value}`),
      '2. Voy a guardar el inmueble activo, sin alquiler ni movimientos.',
      '¿Lo confirmás? Podés decir «hacelo», pedirme un cambio o cancelar.'
    ].join('\n'));
    this.showPlanButtons(chat, session);
  },

  showPlanButtons(chat, session) {
    chat.showChoices(session, [
      ['Sí, crear inmueble', () => this.execute(chat, session)],
      ['Cambiar datos', async () => {
        await this.discard(session);
        chat.clearChoices(session);
        chat.addMessage('assistant', 'Decime qué querés cambiar. Te muestro el resumen actualizado antes de guardar.');
        chat.els.input.focus();
      }],
      ['Cancelar alta', () => this.cancel(chat, session)]
    ]);
  },

  localCommand(session, text) {
    const draft = session.assetDraft;
    if (!draft) return null;
    const command = SecretaryChat.normalize(text);
    if (draft.awaiting === 'optional' && /^(no|no,? gracias|nada mas|por ahora nada mas|sin datos opcionales|seguir|continuar|segui|revisar)$/.test(command)) return { optionalReviewed: true };
    if (/^(no|cancelar?(?: (?:el )?alta)?|cancelalo|no lo hagas|olvidate|dejalo)$/.test(command)) return 'cancel';
    if (draft.awaiting === 'lookup' && /^(si|busca|consulta|si[, ]+(?:busca|consulta)(?: (?:los )?(?:tipos y )?titulares)?)$/.test(command)) return 'lookup';
    if (session.assetPlan && /^(si|hacelo|hazlo|confirmo|confirmado|si[, ]+(?:hacelo|hazlo|crealo|confirmo|dale)|crealo|dale)$/.test(command)) return 'confirm';
    const options = session.assetOptions;
    const step = draft.awaiting;
    if (step === 'kind' || step === 'owner') {
      const item = SecretaryChat.matchChoice(step === 'kind' ? options.kinds : options.owners, text);
      if (item) return { [`${step}Id`]: item.id };
    }
    return null;
  },

  async cancel(chat, session) {
    await this.discard(session);
    session.assetDraft = null;
    session.assetOptions = null;
    chat.clearChoices(session);
    if (chat.current(session)) chat.addMessage('assistant', 'Cancelé el alta. No guardé ningún inmueble.');
  },

  async execute(chat, session) {
    const plan = session.assetPlan;
    if (!plan || !chat.current(session)) return;
    chat.clearChoices(session);
    chat.dock(true);
    let form;
    try {
      await chat.showAssets(session, 'No pude abrir Bienes. Todavía no guardé el inmueble.');
      if (!chat.current(session)) return;
      form = await AssetsPage.showSecretaryExecution(plan.input);
      if (!chat.current(session) || !form.isConnected || !AssistantDrive.top()?.contains(form)) {
        if (chat.current(session)) throw new Error('El formulario se cerró. No se guardó el inmueble.');
        return;
      }
      const result = await API.assets.confirmSecretaryAsset(plan.proposalId);
      session.assetDraft = null;
      session.assetPlan = null;
      session.assetOptions = null;
      if (chat.current(session)) {
        chat.reportAssetSaved(session, result, plan.details);
        if (AssistantDrive.path() === '/assets') {
          await AssetsPage.render();
          AssistantDrive.focus($$('[data-asset-id]').find(card => card.dataset.assetId === result.id));
        }
      }
    } catch (error) {
      if (chat.current(session)) {
        chat.addMessage('assistant', error.message);
        if (error.status === 409) {
          session.assetPlan = null;
          session.assetOptions = null;
          chat.showChoices(session, [['Actualizar el resumen', () => this.advance(chat, session)], ['Cancelar alta', () => this.cancel(chat, session)]]);
        } else this.showPlanButtons(chat, session);
      }
    } finally {
      if (form && AssistantDrive.top()?.contains(form)) Modal.hide();
      if (chat.current(session)) chat.dock(false);
    }
  }
};
