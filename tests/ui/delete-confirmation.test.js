const { loadBrowser } = require('../helpers/fake-dom');

// Every "Eliminar" of the app asks first: the shared ConfirmDialog.confirmDelete names what is deleted, and
// nothing is sent to the server when the person cancels.
const flush = async () => { for (let index = 0; index < 30; index += 1) await Promise.resolve(); };
const confirmer = answer => ({ confirmDelete: jest.fn(async () => answer), open: jest.fn(async () => ({ confirmed: answer })) });

describe('ConfirmDialog.confirmDelete', () => {
  function load() {
    const layers = [];
    const Modal = {
      push: jest.fn((title, body, options) => layers.push({ title, body, options })),
      hide: jest.fn(() => layers.pop())
    };
    const { ConfirmDialog } = loadBrowser(['js/components/confirmDialog.js'], ['ConfirmDialog'], { Modal });
    return { ConfirmDialog, Modal, layers };
  }
  const button = (layer, predicate) => layer.options.footer.find(element => element.tagName === 'BUTTON' && predicate(element));

  it('shows the message with a red "Sí, eliminar" and resolves true on confirm', async () => {
    const { ConfirmDialog, Modal, layers } = load();
    const pending = ConfirmDialog.confirmDelete({ title: 'Eliminar inquilino', message: 'Vas a eliminar al inquilino «Lucía Fernández». Esta acción no se puede deshacer.' });
    expect(Modal.push.mock.calls[0][0]).toBe('Eliminar inquilino');
    expect(layers[0].body.textContent).toContain('«Lucía Fernández»');
    const confirm = button(layers[0], element => element.dataset.confirmAction === 'true');
    expect(confirm.textContent).toBe('Sí, eliminar');
    expect(confirm.className).toContain('btn-danger');
    confirm.click();
    await expect(pending).resolves.toBe(true);
  });

  it('"Cancelar" resolves false and closes only the confirmation (the window below stays)', async () => {
    const { ConfirmDialog, Modal, layers } = load();
    layers.push({ title: 'Transacción' });
    const pending = ConfirmDialog.confirmDelete({ title: 'Eliminar', message: 'x' });
    button(layers[1], element => element.textContent === 'Cancelar').click();
    await expect(pending).resolves.toBe(false);
    expect(Modal.hide).toHaveBeenCalledTimes(1);
    expect(layers.map(layer => layer.title)).toEqual(['Transacción']);
  });
});

describe('Owners / tenants / providers delete', () => {
  function load(answer) {
    const API = { owners: { delete: jest.fn(async () => ({ ok: true })) } };
    const ConfirmDialog = confirmer(answer);
    const { EntitiesPage, context } = loadBrowser(['js/pages/entities.js'], ['EntitiesPage'], { API, ConfirmDialog });
    context.showToast = jest.fn();
    EntitiesPage.renderPanel = jest.fn(async () => {});
    return { EntitiesPage, API, ConfirmDialog };
  }
  const lucia = { id: 'o1', name: 'Lucía Fernández', roles: ['tenant'] };

  it('asks naming the tenant and does not call the API on cancel', async () => {
    const { EntitiesPage, API, ConfirmDialog } = load(false);
    expect(await EntitiesPage.remove({}, 'tenant', lucia)).toBe(false);
    expect(ConfirmDialog.confirmDelete).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Eliminar inquilino',
      message: expect.stringContaining('Vas a eliminar al inquilino «Lucía Fernández». Esta acción no se puede deshacer.')
    }));
    expect(API.owners.delete).not.toHaveBeenCalled();
    expect(EntitiesPage.renderPanel).not.toHaveBeenCalled();
  });

  it('deletes only after "Sí, eliminar" and warns when the record has other roles', async () => {
    const { EntitiesPage, API, ConfirmDialog } = load(true);
    expect(await EntitiesPage.remove({}, 'owner', { id: 'o2', name: 'Martín', roles: ['owner', 'tenant'] })).toBe(true);
    const message = ConfirmDialog.confirmDelete.mock.calls[0][0].message;
    expect(message).toContain('Vas a eliminar al titular «Martín»');
    expect(message).toContain('También figura como inquilino');
    expect(API.owners.delete).toHaveBeenCalledWith('o2');
  });

  it('the list button carries the record id for the assistant', () => {
    const { EntitiesPage, API } = load(true);
    const { context } = loadBrowser([], [], {});
    EntitiesPage.entities = [lucia];
    EntitiesPage.categories = [];
    const panel = context.create('section');
    EntitiesPage.renderList(panel, 'tenant');
    expect(panel.find(element => element.dataset && element.dataset.entityDelete === 'o1')).toBeTruthy();
    expect(API.owners.delete).not.toHaveBeenCalled();
  });
});

describe('Accounts, transfers and categories delete', () => {
  it('accounts: cancel sends nothing; confirm deletes', async () => {
    const API = { accounts: { delete: jest.fn(async () => ({ ok: true })) } };
    let ConfirmDialog = confirmer(false);
    let loaded = loadBrowser(['js/utils/format.js', 'js/pages/settings.js'], ['SettingsPage'], { API, ConfirmDialog });
    loaded.SettingsPage.render = jest.fn();
    expect(await loaded.SettingsPage.deleteAccount({ id: 'a1', nombre: 'Banco Nación' })).toBe(false);
    expect(ConfirmDialog.confirmDelete.mock.calls[0][0].message).toContain('Vas a eliminar la cuenta «Banco Nación»');
    expect(API.accounts.delete).not.toHaveBeenCalled();

    ConfirmDialog = confirmer(true);
    loaded = loadBrowser(['js/utils/format.js', 'js/pages/settings.js'], ['SettingsPage'], { API, ConfirmDialog });
    loaded.SettingsPage.render = jest.fn();
    loaded.context.showToast = jest.fn();
    expect(await loaded.SettingsPage.deleteAccount({ id: 'a1', nombre: 'Banco Nación' })).toBe(true);
    expect(API.accounts.delete).toHaveBeenCalledWith('a1');
  });

  it('transfers: names the route and amount, and cancel sends nothing', async () => {
    const API = { transfers: { delete: jest.fn() } };
    const ConfirmDialog = confirmer(false);
    const { SettingsPage } = loadBrowser(['js/utils/format.js', 'js/pages/settings.js'], ['SettingsPage'], { API, ConfirmDialog });
    expect(await SettingsPage.deleteTransfer({ id: 't1', fecha: '2026-03-01' }, 'Banco → Efectivo', '$ 1.000,00')).toBe(false);
    expect(ConfirmDialog.confirmDelete.mock.calls[0][0].message).toContain('«Banco → Efectivo»');
    expect(API.transfers.delete).not.toHaveBeenCalled();
  });

  it('categories: uses the shared confirmation naming the category', async () => {
    const API = { categories: { delete: jest.fn(async () => ({ ok: true })) } };
    const ConfirmDialog = confirmer(false);
    const { CategoriesPage, context } = loadBrowser(['js/pages/categories.js'], ['CategoriesPage'], { API, ConfirmDialog });
    context.showToast = jest.fn();
    CategoriesPage.reload = jest.fn();
    expect(await CategoriesPage.deleteCategory({}, { id: 'c1', nombre: 'Seguros' })).toBe(false);
    expect(ConfirmDialog.confirmDelete.mock.calls[0][0].message).toContain('Vas a eliminar la categoría «Seguros»');
    expect(API.categories.delete).not.toHaveBeenCalled();
    ConfirmDialog.confirmDelete.mockResolvedValueOnce(true);
    expect(await CategoriesPage.deleteCategory({}, { id: 'c1', nombre: 'Seguros' })).toBe(true);
    expect(API.categories.delete).toHaveBeenCalledWith('c1');
  });
});

describe('Movement delete (Inicio)', () => {
  function open(tx, answer) {
    const API = { transactions: { delete: jest.fn(async () => ({})), skipOccurrence: jest.fn(async () => ({})) }, documents: { listBy: jest.fn(async () => []) } };
    let shown = null;
    const Modal = { show: (title, body, options) => { shown = { title, body, options }; }, hide: jest.fn(), push: jest.fn() };
    const ConfirmDialog = confirmer(answer);
    const { HomePage, context } = loadBrowser(['js/utils/format.js', 'js/pages/home.js'], ['HomePage'], { API, Modal, ConfirmDialog, localStorage: { getItem: () => null, setItem: () => {} } });
    context.showToast = jest.fn();
    HomePage.render = jest.fn();
    HomePage.showTransactionOptions(tx, {});
    const button = shown.options.footer.find(element => element.dataset && element.dataset.transactionDelete === tx.id);
    return { API, Modal, ConfirmDialog, button };
  }
  const tx = { id: 't1', tipo: 'expense', titulo: 'Plomero', monto: 1500, fecha: '2026-03-02', currencyCode: 'ARS' };

  it('"Eliminar" asks first and cancel keeps the window open without calling the API', async () => {
    const { API, Modal, ConfirmDialog, button } = open(tx, false);
    button.click();
    await flush();
    expect(ConfirmDialog.confirmDelete.mock.calls[0][0].message).toContain('Vas a eliminar el movimiento «Plomero»');
    expect(API.transactions.delete).not.toHaveBeenCalled();
    expect(Modal.hide).not.toHaveBeenCalled();
  });

  it('deletes after "Sí, eliminar"', async () => {
    const { API, button } = open(tx, true);
    button.click();
    await flush();
    expect(API.transactions.delete).toHaveBeenCalledWith('t1');
  });

  it('a rent collection asks "Deshacer cobro" in one confirmation (no double tap)', async () => {
    const { API, ConfirmDialog, button } = open({ ...tx, tipo: 'income', rentCollectionId: 'rc1' }, true);
    expect(button.textContent).toBe('Deshacer cobro');
    button.click();
    await flush();
    expect(ConfirmDialog.confirmDelete.mock.calls[0][0]).toEqual(expect.objectContaining({ title: 'Deshacer cobro', message: expect.stringContaining('pendiente de cobro') }));
    expect(API.transactions.delete).toHaveBeenCalledWith('t1');
  });
});
