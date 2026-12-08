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
    Object.entries(MENUS).filter(([id]) => id !== 'root').forEach(([, menu]) => menu.flows.forEach(id => expect(byId[id]).toBeDefined()));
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

describe('Action assistant undo table', () => {
  const inverse = (method, url, result, body) => AssistantInverse.of({ method, url, result, body, done: true }, [{ method, url, result, body, done: true }], 'x');

  it('undoes the reversible writes', () => {
    expect(inverse('POST', '/obligations/o1/occurrences/c1/payments', { transaction: { id: 't1' } }).label).toMatch(/revertir/);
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
