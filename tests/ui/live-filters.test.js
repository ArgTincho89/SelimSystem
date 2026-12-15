const { FakeElement, loadBrowser } = require('../helpers/fake-dom');

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

const flush = async () => { for (let index = 0; index < 12; index += 1) await Promise.resolve(); };

describe('Live filters and dialog scroll', () => {
  test('filters the Home list as controls change and applies the last text edit when closing', () => {
    const Modal = { show: jest.fn() };
    const MoneyInput = {
      create: () => new FakeElement('input'), validate: () => true, value: () => null,
      setCurrency: () => {}, setValue: () => {}
    };
    const { HomePage } = loadBrowser(['js/pages/home.js'], ['HomePage'], { Modal, MoneyInput });
    const transactions = [
      { tipo: 'expense', titulo: 'Expensas' },
      { tipo: 'expense', titulo: 'Luz' },
      { tipo: 'income', titulo: 'Alquiler' }
    ];
    const draw = jest.fn(() => HomePage.applyFilters(transactions).map(item => item.titulo));
    const button = new FakeElement('button');
    HomePage.showFilterModal([], transactions, button, draw);
    const [, form, options] = Modal.show.mock.calls[0];
    const type = form.find(node => node.tagName === 'SELECT');
    type.value = 'expense';
    type.dispatch('change');
    expect(draw).toHaveLastReturnedWith(['Expensas', 'Luz']);
    const search = form.find(node => node.getAttribute('placeholder') === 'Texto a buscar...');
    search.value = 'exp';
    search.dispatch('input');
    options.onClose();
    expect(draw).toHaveLastReturnedWith(['Expensas']);
    expect(options.footer.textContent).toBe('Limpiar');
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  test('applies combined obligation filters, ignores stale results and reuses the criteria after saving', async () => {
    const first = deferred();
    const second = deferred();
    const obligation = title => [{ title, status: 'active' }];
    const list = jest.fn()
      .mockResolvedValueOnce(obligation('Initial'))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce(obligation('After payment'))
      .mockResolvedValueOnce(obligation('Unfiltered'));
    const empty = async () => [];
    const window = {
      scrollX: 0, scrollY: 500,
      scrollTo: jest.fn((x, y) => { window.scrollX = x; window.scrollY = y; })
    };
    const { ObligationsPage, context } = loadBrowser(['js/pages/obligations.js'], ['ObligationsPage'], {
      window, API: {
        obligations: { list, alerts: empty }, assets: { list: async () => [{ id: 'asset', name: 'Casa' }] },
        owners: { list: empty }, categories: { list: empty }, accounts: { list: empty }, finance: { paymentMethods: empty }
      }
    });
    const page = new FakeElement('main');
    const replaceChildren = page.replaceChildren.bind(page);
    page.replaceChildren = (...children) => { window.scrollY = 0; replaceChildren(...children); };
    page.querySelector = () => page.find(node => node.dataset.filterPage === 'obligations');
    Object.assign(context.document.registry, { '#page-content': page, '#navbar': new FakeElement('nav') });
    ObligationsPage.renderObligation = item => context.create('article', { textContent: item.title });
    const field = label => page.find(node => node.getAttribute('aria-label') === label);

    await ObligationsPage.render();
    const asset = field('Bien');
    asset.value = 'asset';
    asset.dispatch('change');
    const status = field('Estado');
    status.value = 'overdue';
    status.dispatch('change');
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ assetId: 'asset', status: 'overdue' }));
    second.resolve(obligation('Filtered'));
    await flush();
    first.resolve(obligation('Stale'));
    await flush();
    expect(page.textContent).toContain('Filtered');
    expect(page.textContent).not.toContain('Stale');
    expect(field('Bien')).toBe(asset);

    await ObligationsPage.refresh();
    expect(page.textContent).toContain('After payment');
    expect(window.scrollY).toBe(500);
    expect(field('Bien').value).toBe('asset');
    expect(field('Estado').value).toBe('overdue');
    page.find(node => node.tagName === 'BUTTON' && node.textContent === 'Limpiar').click();
    await flush();
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ assetId: '', status: '' }));
    expect(page.textContent).toContain('Unfiltered');
  });

  test('closing a nested dialog restores its parent scroll and closing the first restores the viewport', () => {
    const window = { scrollX: 0, scrollY: 360, scrollTo: (x, y) => { window.scrollY = y; } };
    const { Modal, context } = loadBrowser(['js/components/modal.js'], ['Modal'], { window });
    context.document.registry['#modal-root'] = new FakeElement('div');
    const body = new FakeElement('div');
    Modal.show('Parent', body);
    body.focus();
    body.scrollTop = 220;
    Modal.push('Child', new FakeElement('div'));
    body.scrollTop = 0;
    window.scrollY = 0;
    Modal.hide();
    expect(body.scrollTop).toBe(220);
    Modal.hide();
    expect(window.scrollY).toBe(360);
  });

  test('updates asset economics on period changes and restores the range on redraw', async () => {
    const economics = jest.fn(async () => ({}));
    const { AssetsPage } = loadBrowser(['js/utils/format.js', 'js/pages/assets.js'], ['AssetsPage'], { API: { assets: { economics } } });
    AssetsPage.renderEconomicResult = jest.fn();
    const state = {};
    const asset = { id: 'a1' };
    const root = new FakeElement('div');
    await AssetsPage.renderEconomicAnalysis(asset, root, state);
    const mode = root.find(element => element.getAttribute('aria-label') === 'Período del análisis económico');
    mode.value = 'custom';
    mode.dispatch('change');
    expect(economics).toHaveBeenCalledTimes(1);
    const from = root.find(element => element.getAttribute('aria-label') === 'Desde');
    from.value = '2025-01-01';
    from.dispatch('change');
    await flush();
    expect(economics).toHaveBeenLastCalledWith('a1', expect.objectContaining({ period: 'custom', from: '2025-01-01' }));
    await AssetsPage.renderEconomicAnalysis(asset, new FakeElement('div'), state);
    expect(economics).toHaveBeenCalledTimes(3);
    expect(economics.mock.calls[2]).toEqual(economics.mock.calls[1]);
  });
});
