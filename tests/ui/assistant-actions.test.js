const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const kit = require('../../public/js/assistant/assistantKit.js');
global.AssistantDrive = kit.AssistantDrive;
global.AssistantInverse = kit.AssistantInverse;
global.AssistantRecorder = kit.AssistantRecorder;
global.formatearMoneda = (amount, currency) => `${currency} ${amount}`;
global.formatDate = value => value.split('-').reverse().join('-');
const AssistantFlows = require('../../public/js/assistant/assistantFlows.js');
global.AssistantFlows = AssistantFlows;
const AssistantRunner = require('../../public/js/assistant/assistantRunner.js');

describe('Action assistant catalog', () => {
  it('reports the server balance after a tenant payment and after voiding one receipt', () => {
    const ctx = { labels: { amount: 'ARS 1', obligation: 'Municipal' } };
    const entries = tenantRemainingAmount => [{ result: { resolution: { id: 'r1' }, occurrence: { tenantRemainingAmount, currencyCode: 'ARS' } } }];
    const { byId } = AssistantFlows;
    expect(byId['obl.resolve'].success(ctx, entries(999))).toContain('le queda por pagar ARS 999');
    expect(byId['obl.resolve'].success(ctx, entries(0))).toContain('completó su parte');
    expect(byId['obl.void'].success(ctx, entries(1))).toContain('le queda por pagar ARS 1');
  });

  it('gives every flow an id, a title, a start and a step list, and every saving flow a summary and a commit', () => {
    const ids = new Set();
    AssistantFlows.FLOWS.forEach(flow => {
      expect(ids.has(flow.id)).toBe(false);
      ids.add(flow.id);
      expect(flow.title).toBeTruthy();
      expect(typeof flow.start).toBe('function');
      expect(typeof flow.steps).toBe('function');
      if (!flow.kind) {
        expect(typeof flow.summary).toBe('function');
        expect(typeof flow.commit).toBe('function');
        expect(typeof flow.success).toBe('function');
      }
      if (flow.final) expect(flow.finalNote || flow.kind).toBeTruthy();
    });
  });

  it('links every menu entry to an existing flow or menu', () => {
    const { MENUS, byId } = AssistantFlows;
    MENUS.root.options.forEach(option => {
      if (option.menu) expect(MENUS[option.menu]).toBeDefined();
      if (option.flow) expect(byId[option.flow]).toBeDefined();
    });
    Object.entries(MENUS).filter(([id]) => id !== 'root').forEach(([, menu]) => menu.flows.forEach(entry => {
      if (typeof entry === 'string') expect(byId[entry]).toBeDefined();
      else expect(MENUS[entry.menu]).toBeDefined();
    }));
  });

  it('reaches every visible flow from some menu', () => {
    const { MENUS, FLOWS } = AssistantFlows;
    const reachable = new Set([...MENUS.root.options.map(option => option.flow), ...Object.values(MENUS).flatMap(menu => menu.flows || [])]);
    FLOWS.filter(flow => !flow.hidden).forEach(flow => expect(reachable.has(flow.id)).toBe(true));
  });

  it('finds flows from everyday words, ignoring accents', () => {
    expect(AssistantFlows.search('quiero cobrar el alquiler').map(flow => flow.id)).toContain('rent.collect');
    expect(AssistantFlows.search('pagué las expensas').map(flow => flow.id)).toContain('obl.pay');
    expect(AssistantFlows.search('declarar un alquiler')[0].id).toBe('rent.declare');
    expect(AssistantFlows.search('ab')).toEqual([]);
  });
});

describe('Action assistant delete cases', () => {
  const DELETES = ['entity.tenant.delete', 'entity.owner.delete', 'entity.provider.delete', 'asset.delete', 'rent.delete', 'obl.delete',
    'account.delete', 'category.delete', 'tx.delete', 'transfer.delete', 'asset.noteDelete', 'asset.documentDelete'];

  it('has a final delete case for every object the screens can delete, confirmed with "Sí, eliminar"', () => {
    DELETES.forEach(id => {
      const flow = AssistantFlows.byId[id];
      expect(flow).toBeDefined();
      expect(flow.final).toBe(true);
      expect(flow.finalNote).toMatch(/no se puede (deshacer|recuperar)/);
      expect(flow.saveLabel).toBe('Sí, eliminar');
      expect(flow.deletes).toBe(true);
    });
  });

  it('lists them under "Corregir algo que salió mal" › "Eliminar algo" and in the menu of each object', () => {
    const { MENUS } = AssistantFlows;
    expect(MENUS.fix.flows).toContainEqual(expect.objectContaining({ menu: 'del', label: 'Eliminar algo' }));
    expect(MENUS.del.flows).toEqual(DELETES);
    expect(MENUS.setup.flows).toEqual(expect.arrayContaining(['entity.tenant.delete', 'entity.owner.delete', 'entity.provider.delete', 'account.delete', 'category.delete']));
    expect(MENUS.asset.flows).toEqual(expect.arrayContaining(['asset.delete', 'asset.noteDelete', 'asset.documentDelete']));
    expect(MENUS.obl.flows).toContain('obl.delete');
    expect(MENUS.rent.flows).toEqual(expect.arrayContaining(['rent.delete', 'entity.tenant.delete']));
    expect(MENUS.tx.flows).toEqual(expect.arrayContaining(['tx.delete', 'transfer.delete']));
  });

  it('finds the delete case first from everyday words (eliminar, borrar, quitar, dar de baja)', () => {
    const first = text => AssistantFlows.search(text)[0].id;
    expect(first('quiero eliminar un inquilino')).toBe('entity.tenant.delete');
    expect(first('borrar un bien')).toBe('asset.delete');
    expect(first('quitar una obligación')).toBe('obl.delete');
    expect(first('dar de baja una cuenta')).toBe('account.delete');
    expect(first('eliminar una categoría')).toBe('category.delete');
    expect(first('eliminar el titular')).toBe('entity.owner.delete');
    expect(first('dar de baja al proveedor')).toBe('entity.provider.delete');
    expect(first('borrar el alquiler')).toBe('rent.delete');
    expect(first('eliminar la nota')).toBe('asset.noteDelete');
    expect(first('borrar un gasto')).toBe('tx.delete');
    expect(first('borrar transferencia')).toBe('transfer.delete');
    // Without a delete word the usual cases still win.
    expect(first('agregar inquilino')).toBe('entity.tenant');
    expect(first('nueva categoria')).toBe('category.create');
    expect(first('borrar un pago')).toBe('obl.revert');
  });

  it('opens the "Eliminar algo" sub-menu from "Corregir algo que salió mal"', async () => {
    const messages = [];
    global.window = global.window || { location: { hash: '#/home' } };
    const runner = AssistantRunner.create({ emit: message => messages.push(message), busy: () => {}, refreshBar: () => {}, switchToManual: () => {} });
    runner.start();
    await runner.pick(runner.current().options.find(option => option.menu === 'fix'));
    const sub = runner.current().options.find(option => option.menu === 'del');
    expect(sub.label).toBe('Eliminar algo');
    await runner.pick(sub);
    expect(runner.current().id).toBe('del');
    expect(runner.current().options.map(option => option.flow)).toEqual(DELETES);
  });
});

describe('Action assistant input parsing', () => {
  it('reads es-AR amounts', () => {
    expect(AssistantRunner.parseMoney('450.000')).toBe(450000);
    expect(AssistantRunner.parseMoney('$ 1.234,56')).toBe(1234.56);
    expect(AssistantRunner.parseMoney('25000')).toBe(25000);
    expect(AssistantRunner.parseMoney('12,5')).toBe(12.5);
    expect(AssistantRunner.parseMoney('nada')).toBeNull();
  });

  it('reads dd-mm-aaaa dates and rejects impossible ones', () => {
    expect(AssistantRunner.parseDate('05-12-2026')).toBe('2026-12-05');
    expect(AssistantRunner.parseDate('5/1/27')).toBe('2027-01-05');
    expect(AssistantRunner.parseDate('2026-02-28')).toBe('2026-02-28');
    expect(AssistantRunner.parseDate('31-02-2026')).toBeNull();
    expect(AssistantRunner.parseDate('mañana')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Action assistant rent collection', () => {
  it('offers a single monthly option listing the balance and due date of each open modality', async () => {
    global.formatMonthLabel = period => period;
    try {
      const ctx = { a: { asset: 'a1' }, cache: { 'months:a1': [{
        key: 'd1|2025-01', period: '2025-01', date: '2025-01-01',
        parts: [
          { modality: 'locacion', date: '2025-01-01', remainingAmount: 0, currencyCode: 'ARS' },
          { modality: 'mutuo', date: '2025-01-10', remainingAmount: 90000, currencyCode: 'ARS' },
          { modality: 'comodato', date: '2025-01-31', remainingAmount: 500, currencyCode: 'USD' }
        ]
      }] } };
      const month = AssistantFlows.byId['rent.collect'].steps(ctx).find(step => step.key === 'month');
      const options = await month.options();
      expect(options).toEqual([expect.objectContaining({ value: 'd1|2025-01', label: '2025-01' })]);
      expect(options[0].hint).toContain('Mutuo ARS 90000 (vence el 10-01-2025)');
      expect(options[0].hint).toContain('Comodato USD 500 (vence el 31-01-2025)');
      expect(options[0].hint).not.toContain('01-01-2025');
    } finally {
      delete global.formatMonthLabel;
    }
  });
});

describe('Action assistant undo table', () => {
  const inverse = (method, url, result, body) => AssistantInverse.of({ method, url, result, body, done: true }, [{ method, url, result, body, done: true }], 'x');

  it('undoes the reversible writes', () => {
    expect(inverse('POST', '/obligations/o1/occurrences/c1/payments', { transaction: { id: 't1' } }).label).toMatch(/revertir/);
    expect(inverse('POST', '/obligations/o1/occurrences/c1/resolution', { resolution: { id: 'r1' } }).label).toMatch(/anular/);
    expect(inverse('POST', '/obligations/o1/occurrences/c1/resolution', {})).toBeNull();
    expect(inverse('POST', '/rentals/collections/month', { id: 'g1' }).label).toMatch(/cobro/);
    expect(inverse('POST', '/rentals/declarations', { id: 'd1' }).label).toMatch(/declaración/);
    expect(inverse('POST', '/transactions', { id: 't2' }).label).toBe('borrar el movimiento');
    expect(inverse('POST', '/transactions', { id: 't3', paidOccurrence: { obligationId: 'o', id: 'c' } }).label).toMatch(/revertir/);
    expect(inverse('POST', '/assets/form', { id: 'a1' }).label).toMatch(/bien/);
    expect(inverse('POST', '/asset-kinds', {}).benign).toBe(true);
  });

  it('marks the writes without a safe way back as final', () => {
    expect(inverse('DELETE', '/transactions/t1', {})).toBeNull();
    expect(inverse('POST', '/rentals/declarations/d1/end', {})).toBeNull();
    const plan = AssistantInverse.plan([
      { method: 'POST', url: '/transactions', result: { id: 't' }, done: true },
      { method: 'DELETE', url: '/transactions/x', result: {}, done: true }
    ], 'x');
    expect(plan.final).toBe(true);
    expect(plan.steps).toHaveLength(1);
  });
});

describe('Action assistant wiring', () => {
  it('loads the assistant scripts before the help window and caches them offline', () => {
    const index = read('public/index.html');
    const sw = read('public/sw.js');
    ['/js/assistant/assistantKit.js', '/js/assistant/assistantFlows.js', '/js/assistant/assistantRunner.js'].forEach(script => {
      expect(index).toContain(`<script src="${script}"></script>`);
      expect(index.indexOf(script)).toBeLessThan(index.indexOf('/js/components/helpAssistant.js'));
      expect(sw).toContain(`'${script}'`);
    });
  });

  it('keeps a plain-text version of assistant messages for the saved history', () => {
    expect(read('public/js/help/helpHistory.js')).toContain('message.plain');
  });
});

describe('Action assistant edit cases', () => {
  const EDITS = ['asset.edit', 'entity.tenant.edit', 'entity.owner.edit', 'entity.provider.edit', 'rent.edit', 'obl.edit', 'occ.edit', 'tx.edit',
    'transfer.edit', 'account.edit', 'account.reconcile', 'category.edit', 'alerts.edit', 'profile.view'];

  it('has an edit case for every object of the app, final and warning that previous values are not kept', () => {
    EDITS.forEach(id => {
      const flow = AssistantFlows.byId[id];
      expect(flow).toBeDefined();
      expect(flow.group).toBe('edit');
      if (flow.kind === 'show') return;
      expect(flow.edits).toBe(true);
      expect(flow.final).toBe(true);
      expect(flow.finalNote).toMatch(/no guarda una copia/);
    });
  });

  it('opens "Editar un objeto" from the main menu with every type of object', async () => {
    const { MENUS } = AssistantFlows;
    expect(MENUS.root.options).toContainEqual(expect.objectContaining({ label: 'Editar un objeto', menu: 'edit' }));
    expect(MENUS.edit.flows).toEqual(EDITS);
    expect(MENUS.fix.flows).toContainEqual(expect.objectContaining({ menu: 'edit' }));
    const messages = [];
    global.window = global.window || { location: { hash: '#/home' } };
    const runner = AssistantRunner.create({ emit: message => messages.push(message), busy: () => {}, refreshBar: () => {}, switchToManual: () => {} });
    runner.start();
    await runner.pick(runner.current().options.find(option => option.menu === 'edit'));
    expect(runner.current().id).toBe('edit');
    expect(runner.current().options.map(option => option.flow)).toEqual(EDITS);
  });

  it('asks the asset before the obligation, so the list only shows the obligations of that asset', () => {
    const ctx = { a: {}, cache: {}, labels: {} };
    ['obl.edit', 'occ.edit'].forEach(id => {
      const keys = AssistantFlows.byId[id].steps(ctx).map(step => step.key);
      expect(keys.slice(0, 2)).toEqual(['asset', 'obligation']);
    });
  });

  it('finds the edit case first from everyday words (editar, modificar, corregir, cambiar)', () => {
    const first = text => AssistantFlows.search(text)[0].id;
    expect(first('editar un inquilino')).toBe('entity.tenant.edit');
    expect(first('modificar un bien')).toBe('asset.edit');
    expect(first('editar el alquiler')).toBe('rent.edit');
    expect(first('modificar una obligacion')).toBe('obl.edit');
    expect(first('editar un vencimiento')).toBe('occ.edit');
    expect(first('editar una transferencia')).toBe('transfer.edit');
    expect(first('editar una categoria')).toBe('category.edit');
    expect(first('editar los avisos')).toBe('alerts.edit');
    expect(first('conciliar saldo')).toBe('account.reconcile');
    expect(first('agregar inquilino')).toBe('entity.tenant');
    expect(first('eliminar una categoría')).toBe('category.delete');
  });
});
