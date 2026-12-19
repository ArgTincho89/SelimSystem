const fs = require('fs');
const path = require('path');
const ledger = require('../../src/services/account-ledger');
const reads = require('../../src/services/secretary-reads');
const { setupRentFixture } = require('../helpers/rent-fixture');
const { cleanupTestDb, TEMP_DATA_DIR } = require('../helpers/setup');

const snapshot = dir => Object.fromEntries(fs.readdirSync(dir, { recursive: true })
  .map(file => path.join(dir, file)).filter(file => fs.statSync(file).isFile())
  .map(file => [file, fs.readFileSync(file, 'utf8')]));

describe('Secretary read-only lookups', () => {
  let fixture;
  beforeAll(async () => { fixture = await setupRentFixture('secretary-reads'); });
  afterAll(() => cleanupTestDb());

  it('returns short lines without ids and never writes, even for rents whose occurrences were never generated', async () => {
    const { db, userId, agent } = fixture;
    const month = ledger.localDateForUser(db, userId).slice(0, 7);
    const contract = await fixture.createContract({ startDate: `${month}-01`, endDate: `${Number(month.slice(0, 4)) + 1}-12-31` });
    db.replace('rentOccurrences', userId, db.findAll('rentOccurrences', userId).filter(item => item.contractId !== contract.id));
    await agent.post('/api/categories').send({ nombre: 'Impuestos', color: '#ff0000' });
    db.clearCache();
    const before = snapshot(TEMP_DATA_DIR);

    const all = Object.fromEntries(reads.KINDS.map(what => [what, reads.consult(db, userId, { what })]));
    expect(snapshot(TEMP_DATA_DIR)).toEqual(before);

    expect(all.bienes.rows).toEqual([expect.stringMatching(/^Casa Centro · inmueble/)]);
    expect(all.personas.rows).toContain('Tenant · inquilino');
    expect(all.cuentas.rows).toContain('Rent ARS · ARS');
    expect(all.alquileres_pendientes.rows).toEqual([expect.stringMatching(new RegExp(`^Casa Centro · locacion · mes ${month} · vence \\d{2}-\\d{2}-\\d{4} · pendiente ARS 100\\.000$`))]);
    expect(JSON.stringify(all)).not.toContain(contract.id);
    expect(JSON.stringify(all)).not.toContain(userId);

    expect(reads.consult(db, userId, { what: 'cuentas', text: 'rent' }).rows).toEqual(['Rent ARS · ARS']);
    expect(reads.consult(db, userId, { what: 'cuentas', text: 'inexistente' })).toEqual({ total: 0, rows: [] });
    expect(reads.consult(db, userId, { what: 'claves' }).error).toContain('Consulta desconocida');
  });
});
