// Compatibilité avec les données écrites par les versions précédentes :
// rapports MongoDB à reprendre, profils au format tableau PostgreSQL.
const { fromExtendedJson, parseExport, toReportRow, importReports } = require('../lib/legacyReports');
const { parseList } = require('../lib/profile');

const OID_A = '65f1c0ffee0000000000000a';
const OID_B = '65f1c0ffee0000000000000b';
const OID_C = '65f1c0ffee0000000000000c';

const mongoDoc = (overrides = {}) => ({
  _id: { $oid: OID_A },
  userId: '1',
  title: 'Résumé Financier — mars 2026',
  description: 'Revenus: €10.00',
  type: 'monthly',
  data: { stats: { revenus: 10, depenses: 0, solde: 10 }, categories: [] },
  createdAt: { $date: '2026-03-31T10:00:00.000Z' },
  ...overrides,
});

describe('Extended JSON de mongoexport', () => {
  test('mode relaxed et canonical convertis en valeurs simples', () => {
    expect(fromExtendedJson({ _id: { $oid: OID_A }, d: { $date: '2026-01-02T03:04:05Z' } }))
      .toEqual({ _id: OID_A, d: '2026-01-02T03:04:05.000Z' });
    expect(fromExtendedJson({ d: { $date: { $numberLong: '0' } }, n: { $numberDouble: '1.5' }, i: { $numberInt: '3' } }))
      .toEqual({ d: '1970-01-01T00:00:00.000Z', n: 1.5, i: 3 });
    expect(fromExtendedJson({ list: [{ $numberLong: '7' }], plain: { a: 1, b: 2 } }))
      .toEqual({ list: [7], plain: { a: 1, b: 2 } });
  });

  test('tableau JSON (--jsonArray) et un document par ligne acceptés', () => {
    const doc = JSON.stringify(mongoDoc());
    expect(parseExport(`[${doc}]`)).toHaveLength(1);
    expect(parseExport(`${doc}\n${JSON.stringify(mongoDoc({ _id: { $oid: OID_B } }))}\n`)).toHaveLength(2);
    expect(parseExport('  ')).toEqual([]);
  });
});

describe('Conversion d\'un rapport Mongo en ligne PostgreSQL', () => {
  test('rapport valide : userId chaîne -> entier, date conservée', () => {
    const [doc] = parseExport(JSON.stringify([mongoDoc()]));
    expect(toReportRow(doc)).toEqual({
      ok: true,
      legacyId: OID_A,
      row: {
        legacy_mongo_id: OID_A,
        user_id: 1,
        title: 'Résumé Financier — mars 2026',
        description: 'Revenus: €10.00',
        type: 'monthly',
        data: { stats: { revenus: 10, depenses: 0, solde: 10 }, categories: [] },
        created_at: '2026-03-31T10:00:00.000Z',
      },
    });
  });

  test.each([
    [{ userId: 'undefined' }, 'userId non numérique'],
    [{ userId: '0' }, 'userId non numérique'],
    [{ userId: '1; DROP TABLE users' }, 'userId non numérique'],
    [{ title: '   ' }, 'titre absent ou trop long'],
    [{ title: 'x'.repeat(256) }, 'titre absent ou trop long'],
    [{ description: 42 }, 'description invalide'],
    [{ _id: 'pas-un-objectid' }, 'identifiant Mongo invalide'],
  ])('document rejeté %#', (overrides, reason) => {
    const [doc] = parseExport(JSON.stringify([mongoDoc(overrides)]));
    expect(toReportRow(doc)).toMatchObject({ ok: false, reason });
  });

  test('type inconnu ramené à monthly, date absente laissée à la base', () => {
    const [doc] = parseExport(JSON.stringify([mongoDoc({ type: 'weekly', createdAt: undefined })]));
    expect(toReportRow(doc).row).toMatchObject({ type: 'monthly', created_at: null });
  });
});

describe('Import (base simulée)', () => {
  const makeDb = ({ users = [1], imported = [] } = {}) => {
    const t = { result: jest.fn().mockResolvedValue({ rowCount: 1 }) };
    return {
      t,
      any: jest.fn(async (sql) => (sql.includes('FROM users')
        ? users.map((id) => ({ id }))
        : imported.map((legacy_mongo_id) => ({ legacy_mongo_id })))),
      tx: jest.fn(async (cb) => cb(t)),
    };
  };
  const docs = () => parseExport(JSON.stringify([
    mongoDoc(),
    mongoDoc({ _id: { $oid: OID_B }, userId: '2' }), // compte supprimé
    mongoDoc({ _id: { $oid: OID_C }, userId: 'abc' }),
  ]));

  test('simulation par défaut : aucune écriture, bilan exact', async () => {
    const db = makeDb();
    const summary = await importReports(db, docs());
    expect(db.tx).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ total: 3, importable: 1, toInsert: 1, inserted: 0 });
    expect(summary.skipped).toEqual([
      { legacyId: OID_C, reason: 'userId non numérique' },
      { legacyId: OID_B, reason: 'compte inexistant (supprimé) : non importé' },
    ]);
  });

  test('--apply : insertion paramétrée dans une transaction, ON CONFLICT pour rejouer sans doublon', async () => {
    const db = makeDb();
    const summary = await importReports(db, docs(), { apply: true });
    expect(summary.inserted).toBe(1);
    expect(db.t.result).toHaveBeenCalledTimes(1);
    const [sql, params] = db.t.result.mock.calls[0];
    expect(sql).toMatch(/ON CONFLICT \(legacy_mongo_id\) DO NOTHING/);
    expect(sql).toMatch(/\$5:json/);
    expect(params[0]).toBe(1);
    expect(params[6]).toBe(OID_A);
  });

  test('rapport déjà importé : ignoré au second passage', async () => {
    const db = makeDb({ imported: [OID_A] });
    const summary = await importReports(db, docs(), { apply: true });
    expect(summary).toMatchObject({ alreadyImported: 1, toInsert: 0, inserted: 0 });
    expect(db.tx).not.toHaveBeenCalled();
  });
});

describe('Profils enregistrés par les anciennes versions', () => {
  test.each([
    ['["vacances","voiture"]', ['vacances', 'voiture']],
    ['{alimentation}', ['alimentation']],
    ['{alimentation,"loisirs et sorties"}', ['alimentation', 'loisirs et sorties']],
    ['{}', []],
    ['vacances, voiture', ['vacances', 'voiture']],
    ['"vacances"', ['vacances']],
    [null, []],
    ['', []],
  ])('parseList(%p)', (stored, expected) => {
    expect(parseList(stored)).toEqual(expected);
  });
});
