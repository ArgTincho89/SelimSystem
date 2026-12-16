const { loadBrowser } = require('../helpers/fake-dom');

describe('Secretary conversational context', () => {
  function setup(globals) {
    const { SecretaryChat, SecretaryDeclarationFlow, SecretaryGuidedFlow } = loadBrowser([
      'js/components/secretaryChat.js', 'js/components/secretaryDeclarationFlow.js', 'js/components/secretaryGuidedFlow.js'
    ], ['SecretaryChat', 'SecretaryDeclarationFlow', 'SecretaryGuidedFlow'], { App: { user: { id: 'user' } }, ...globals });
    const chat = SecretaryChat;
    chat.session = { userId: 'user', messages: [], records: [], undoActions: [] };
    chat.addMessage = jest.fn();
    chat.clearChoices = jest.fn();
    chat.showChoices = jest.fn();
    chat.dock = jest.fn();
    return { chat, session: chat.session, SecretaryDeclarationFlow, SecretaryGuidedFlow };
  }

  it('reuses the saved property and collects the required fields before previewing locación and comodato', async () => {
    const property = { id: 'property', name: 'Casa Barrio Jardín' };
    const tenants = [{ id: 'tenant', name: 'Inquilino de prueba', roles: ['tenant'] }];
    const API = {
      assets: { get: jest.fn(async () => property), list: jest.fn() },
      owners: { list: jest.fn(async () => tenants) },
      secretary: { previewDeclaration: jest.fn(async input => ({ proposalId: 'proposal', details: { asset: property, tenants, modalities: input.modalities } })), confirmDeclaration: jest.fn() }
    };
    const { chat, session, SecretaryDeclarationFlow: flow } = setup({ API, formatDate: String });
    chat.rememberRecord(session, 'property', { ...property, owner: 'Holder kept locally' });
    await flow.apply(chat, session, {}, 'Ahora quiero que le declares un alquiler.');
    await flow.apply(chat, session, {}, 'Con locación y comodato, para la casa que acabamos de crear.');
    expect(chat.modelContext(session)).toMatchObject({ active: 'rentalDeclaration', hasRecentProperty: true });
    expect(JSON.stringify(chat.modelContext(session))).not.toContain('Holder kept locally');
    expect(API.owners.list).not.toHaveBeenCalled();
    await flow.command(chat, session, 'Sí');
    expect(API.assets.get).toHaveBeenCalledWith(property.id);
    expect(API.assets.list).not.toHaveBeenCalled();
    await flow.command(chat, session, 'Inquilino de prueba');
    expect(API.secretary.previewDeclaration).not.toHaveBeenCalled();
    await flow.apply(chat, session, { modalities: [
      { kind: 'locacion', startDate: '2026-12-16', amount: 150000, currencyCode: 'ARS', ivaPercent: 21 },
      { kind: 'comodato', startDate: '2026-12-16', amount: 50000, currencyCode: 'ARS' }
    ] }, 'Datos para los dos contratos');
    await flow.command(chat, session, 'Revisar');
    expect(API.secretary.previewDeclaration).toHaveBeenCalledWith(expect.objectContaining({ assetId: property.id, tenantIds: ['tenant'], modalities: [
      expect.objectContaining({ kind: 'locacion', amount: 150000 }), expect.objectContaining({ kind: 'comodato', amount: 50000 })
    ] }));
    expect(API.secretary.confirmDeclaration).not.toHaveBeenCalled();
  });

  it('opens a guided operation only after approval and passes a matching saved reference to its runner', async () => {
    const runner = { openFlow: jest.fn(), active: () => false, enterSuggested: jest.fn() };
    const flow = { id: 'obl.create', title: 'Crear una obligación' };
    const { chat, session, SecretaryGuidedFlow: guided } = setup({
      AssistantFlows: { byId: { [flow.id]: flow } }, AssistantRunner: { create: () => runner }
    });
    chat.rememberRecord(session, 'property', { id: 'asset-id', name: 'Casa Barrio Jardín' });
    guided.offer(chat, session, { id: flow.id, recordName: null, facts: { title: 'ABL' } }, 'Creá una obligación llamada ABL para ese bien.');
    expect(runner.openFlow).not.toHaveBeenCalled();
    await guided.command(chat, session, 'Sí');
    expect(runner.openFlow).toHaveBeenCalledWith(flow.id, { asset: 'asset-id' });
    guided.render(chat, session, { type: 'ask', text: '¿Cuál es el título?', stepKey: 'title', input: 'text', options: [] });
    const [, choices] = chat.showChoices.mock.calls.at(-1);
    await choices.find(([label]) => label === 'Usar «ABL»')[1]();
    expect(runner.enterSuggested).toHaveBeenCalledWith('title', 'ABL');
  });
});
