// Base simulée : chaque test décide des réponses de PostgreSQL.
const db = {
  one: jest.fn(),
  oneOrNone: jest.fn(),
  any: jest.fn(),
  none: jest.fn(),
  result: jest.fn(),
  tx: jest.fn(),
  task: jest.fn(),
};

const ping = jest.fn();

function resetDb() {
  Object.values(db).forEach((fn) => fn.mockReset());
  ping.mockReset();
  db.tx.mockImplementation(async (cb) => cb(db));
  db.task.mockImplementation(async (cb) => cb(db));
  db.none.mockResolvedValue(undefined);
  db.result.mockResolvedValue({ rowCount: 1 });
  ping.mockResolvedValue({ ok: 1 });
}

resetDb();

module.exports = { db, ping, resetDb, runMigrations: jest.fn(), waitForDatabase: jest.fn(), close: jest.fn() };
