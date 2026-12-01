// Ligne de commande de reprise des rapports MongoDB (scripts/import-mongo-reports.js).
const { run } = require('../scripts/import-mongo-reports');

const EXPORT = JSON.stringify([
  { _id: { $oid: '65f1c0ffee0000000000000a' }, userId: '1', title: 'Titre confidentiel', data: { solde: 12 } },
  { _id: { $oid: '65f1c0ffee0000000000000b' }, userId: 'abc', title: 'x' },
]);

function setup({ column = { '?column?': 1 } } = {}) {
  const t = { result: jest.fn().mockResolvedValue({ rowCount: 1 }) };
  const db = {
    oneOrNone: jest.fn().mockResolvedValue(column),
    any: jest.fn(async (sql) => (sql.includes('FROM users') ? [{ id: 1 }] : [])),
    tx: jest.fn(async (cb) => cb(t)),
  };
  const out = [];
  const deps = {
    db,
    readFile: jest.fn(() => EXPORT),
    log: (line) => out.push(line),
    error: (line) => out.push(`ERR ${line}`),
  };
  return { db, t, out, deps };
}

test('sans fichier : usage affiché, code 2, aucune requête', async () => {
  const s = setup();
  expect(await run([], s.deps)).toBe(2);
  expect(s.out.join('\n')).toMatch(/Usage/);
  expect(s.db.oneOrNone).not.toHaveBeenCalled();
});

test('migrations non appliquées : code 1, rien n\'est lu ni écrit', async () => {
  const s = setup({ column: null });
  expect(await run(['export.json'], s.deps)).toBe(1);
  expect(s.out.join('\n')).toMatch(/legacy_mongo_id absente/);
  expect(s.deps.readFile).not.toHaveBeenCalled();
});

test('simulation par défaut : bilan, aucune écriture, aucun contenu de rapport affiché', async () => {
  const s = setup();
  expect(await run(['export.json'], s.deps)).toBe(0);
  expect(s.deps.readFile).toHaveBeenCalledWith('export.json');
  expect(s.db.tx).not.toHaveBeenCalled();
  const output = s.out.join('\n');
  expect(output).toMatch(/MODE SIMULATION/);
  expect(output).toMatch(/Documents lus\s+: 2/);
  expect(output).toMatch(/65f1c0ffee0000000000000b : userId non numérique/);
  expect(output).not.toMatch(/Titre confidentiel|solde/);
});

test('"-" : export lu sur l\'entrée standard ; --apply : insertion', async () => {
  const s = setup();
  expect(await run(['-', '--apply'], s.deps)).toBe(0);
  expect(s.deps.readFile).toHaveBeenCalledWith(0);
  expect(s.t.result).toHaveBeenCalledTimes(1);
  expect(s.out.join('\n')).toMatch(/MODE IMPORT[\s\S]*Insérés\s+: 1/);
});

test('lecture par défaut sur le disque', async () => {
  const s = setup();
  delete s.deps.readFile;
  await expect(run(['/chemin/inexistant/export.json'], s.deps)).rejects.toThrow(/ENOENT/);
});
