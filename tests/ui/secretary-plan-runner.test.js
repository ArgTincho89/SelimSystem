// AssistantRunner in "plan mode": the Secretary prefills a guided flow with the values Eduardo confirmed.
const kit = require('../../public/js/assistant/assistantKit.js');

global.window = global.window || { location: { hash: '#/home' } };
global.$$ = () => [];
global.AssistantDrive = kit.AssistantDrive;
global.AssistantInverse = kit.AssistantInverse;
global.AssistantRecorder = kit.AssistantRecorder;
global.formatearMoneda = (amount, currency) => `${currency} ${amount}`;
global.formatDate = value => value.split('-').reverse().join('-');
const AssistantFlows = require('../../public/js/assistant/assistantFlows.js');
global.AssistantFlows = AssistantFlows;
const AssistantRunner = require('../../public/js/assistant/assistantRunner.js');

const D = kit.AssistantDrive;
Object.assign(D, { go: async () => {}, closeAll: () => {}, clearFocus: () => {}, refresh: async () => {}, path: () => '/home', reduced: () => true });

const saves = [];
let failNext = false;
global.API = {
  async send(method, url, body) {
    if (failNext) { failNext = false; throw Object.assign(new Error('Ya hay un bien con ese nombre'), { status: 409 }); }
    saves.push({ method, url, body });
    return { id: `asset-${saves.length}`, name: body.title };
  }
};

const applied = [];
AssistantFlows.byId['test.create'] = {
  id: 'test.create', title: 'Agregar un bien de prueba', group: 'asset',
  start: async () => {},
  steps: () => [
    { key: 'owner', type: 'choose', ask: '¿Quién es el titular?', options: async () => [{ value: 'o1', label: 'Martin Miles' }, { value: 'o2', label: 'Ana Gómez' }], apply: async (c, v) => applied.push(['owner', v]) },
    { key: 'title', type: 'text', ask: '¿Cómo lo llamamos?', apply: async (c, v) => applied.push(['title', v]) },
    { key: 'amount', type: 'money', ask: '¿Cuánto vale?', apply: async (c, v) => applied.push(['amount', v]) },
    { key: 'since', type: 'date', ask: '¿Desde cuándo?', apply: async (c, v) => applied.push(['since', v]) }
  ],
  summary: ctx => ({ title: 'Voy a crear este bien', lines: [ctx.a.title] }),
  commit: async ctx => { await API.send('POST', '/assets', { title: ctx.a.title }); return {}; },
  success: ctx => `Listo: agregué «${ctx.a.title}».`
};

function setup() {
  const messages = [];
  const ends = [];
  const runner = AssistantRunner.create({
    planMode: true, emit: message => messages.push(message), busy: () => {}, refreshBar: () => {}, switchToManual: () => {},
    onFlowEnd: end => ends.push(end), onSave: entries => entries.map(entry => entry.result)
  });
  return { runner, messages, ends };
}

beforeEach(() => { saves.length = 0; applied.length = 0; });

describe('AssistantRunner plan mode', () => {
  it('fills every field from the plan by label and saves without asking again', async () => {
    const { runner, messages, ends } = setup();
    await runner.openFlow('test.create', { owner: 'martin MILES', title: 'casa Martin', amount: '500000', since: '2027-01-01' });
    expect(applied).toEqual([['owner', 'o1'], ['title', 'casa Martin'], ['amount', 500000], ['since', '2027-01-01']]);
    expect(messages.some(message => message.type === 'confirm')).toBe(false);
    expect(saves).toEqual([{ method: 'POST', url: '/assets', body: { title: 'casa Martin' } }]);
    expect(ends).toEqual([expect.objectContaining({ status: 'saved', flowId: 'test.create', text: 'Listo: agregué «casa Martin».' })]);
    expect(messages.some(message => message.type === 'menu')).toBe(false);
  }, 10000);

  it('asks what does not fit, then shows the summary because the person answered live', async () => {
    const { runner, messages, ends } = setup();
    await runner.openFlow('test.create', { owner: 'Juan', title: 'casa Martin', amount: '500.000', since: '31-02-2027' });
    const ask = messages.at(-1);
    expect(ask).toMatchObject({ type: 'ask', stepKey: 'owner', hint: 'No pude usar «Juan» para este dato.' });
    await runner.pick(ask.options.find(option => option.label === 'Ana Gómez'));
    expect(applied).toContainEqual(['amount', 500000]);
    expect(messages.at(-1)).toMatchObject({ type: 'ask', stepKey: 'since', hint: 'No pude usar «31-02-2027» para este dato.' });
    await runner.input('01-03-2027');
    expect(messages.at(-1)).toMatchObject({ type: 'confirm', title: 'Voy a crear este bien' });
    expect(saves).toEqual([]);
    await runner.pick(messages.at(-1).options[0]);
    expect(saves).toHaveLength(1);
    expect(ends.map(end => end.status)).toEqual(['saved']);
  }, 10000);

  it('reports a failed save and closes the case instead of offering the summary again', async () => {
    const { runner, messages, ends } = setup();
    failNext = true;
    await runner.openFlow('test.create', { owner: 'Martin Miles', title: 'casa Martin', amount: '1', since: '2027-01-01' });
    expect(ends).toEqual([expect.objectContaining({ status: 'failed', reason: 'Ya hay un bien con ese nombre' })]);
    expect(messages.some(message => message.type === 'confirm')).toBe(false);
    expect(runner.active()).toBe(false);
  }, 10000);

  it('reports a cancelled case', async () => {
    const { runner, ends } = setup();
    await runner.openFlow('test.create', { owner: 'Nadie' });
    await runner.cancel();
    expect(ends).toEqual([{ status: 'cancelled', flowId: 'test.create' }]);
  });
});
