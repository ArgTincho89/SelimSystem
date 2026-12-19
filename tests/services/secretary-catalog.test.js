const catalog = require('../../src/services/secretary-catalog');
const flows = require('../../public/js/assistant/assistantFlows');

describe('Secretary catalog generated from the guided flows', () => {
  it('lists every visible guided flow with its fields, plus the monthly rent batch', async () => {
    const { actions, text } = await catalog.catalog();
    const visible = flows.FLOWS.filter(flow => !flow.hidden).map(flow => flow.id);
    expect(actions.map(action => action.id)).toEqual([...visible, 'rent.collectMonth']);
    expect(actions.filter(action => action.screenOnly)).toEqual([]);
    expect(text).toMatch(/^asset\.create \| Agregar un bien \| kind\*:elegir\(Una propiedad \(inmueble\)\|Un vehículo \(mueble\)\)/m);
    expect(text).toMatch(/^asset\.delete \| .*\[no se deshace automáticamente\]/m);
    expect(text).toContain('rent.collectMonth | Registrar como cobrados');
  });

  it('expands dynamic fields from the values already given', async () => {
    const keys = async values => (await catalog.stepsFor('rent.declare', values)).map(step => step.key);
    expect(await keys({})).toEqual(['asset', 'tenants', 'modalities']);
    expect(await keys({ modalities: ['locacion', 'mutuo'] })).toEqual(expect.arrayContaining(['locacion.start', 'locacion.iva', 'mutuo.amount', 'notes']));
    expect(await keys({ modalities: ['mutuo'] })).not.toContain('mutuo.iva');
  });

  it('normalizes option labels, validates field keys, types and relevance', async () => {
    const plan = await catalog.validatePlan([
      { action: 'asset.create', data: [{ key: 'kind', value: 'una propiedad (INMUEBLE)' }, { key: 'owner', value: 'Martin Miles' }, { key: 'title', value: 'casa Martin' }] },
      { action: 'rent.declare', data: [
        { key: 'asset', value: 'casa Martin' }, { key: 'tenants', value: 'Juan Pérez; Ana Gómez' }, { key: 'modalities', value: 'Contrato de locación; Comodato' },
        { key: 'locacion.start', value: '2027-01-01' }, { key: 'locacion.amount', value: '500000' }, { key: 'comodato.currency', value: 'Dólares (USD)' }
      ] }
    ]);
    expect(plan.steps[0].data).toEqual({ kind: 'immovable', owner: 'Martin Miles', title: 'casa Martin' });
    expect(plan.steps[1].data).toMatchObject({ modalities: ['locacion', 'comodato'], 'comodato.currency': 'USD', tenants: 'Juan Pérez; Ana Gómez' });
    const lines = await catalog.summarize(plan.steps);
    expect(lines[1]).toContain('Contrato de locación: desde qué fecha empieza: 01-01-2027');
    expect(lines[1]).toContain('cuánto se cobra por mes: 500.000,00');

    const invalid = await catalog.validatePlan([
      { action: 'asset.create', data: [{ key: 'kind', value: 'Un barco' }, { key: 'brand', value: 'X' }] },
      { action: 'rent.declare', data: [{ key: 'modalities', value: 'Comodato' }, { key: 'comodato.start', value: '01/01/2027' }, { key: 'comodato.amount', value: '500.000' }] },
      { action: 'nope', data: [] }
    ]);
    expect(invalid.error.split('\n')).toEqual([
      expect.stringContaining('«Un barco» no es una opción de kind. Opciones: Una propiedad (inmueble), Un vehículo (mueble)'),
      expect.stringContaining('el campo «brand» no corresponde'),
      expect.stringContaining('comodato.start debe ser una fecha AAAA-MM-DD'),
      expect.stringContaining('comodato.amount debe ser un número'),
      expect.stringContaining('la acción «nope» no existe')
    ]);
    expect((await catalog.validatePlan([])).error).toBe('El plan no tiene pasos.');
    expect((await catalog.validatePlan(Array(9).fill({ action: 'logs.view', data: [] }))).error).toContain('hasta 8 pasos');
  });
});
