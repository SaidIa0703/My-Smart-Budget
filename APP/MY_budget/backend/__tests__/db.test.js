// Accès à PostgreSQL (db.js) : pg-promise est simulé, aucune connexion réelle.
const mockConnection = { one: jest.fn(), none: jest.fn() };
const mockPgp = Object.assign(jest.fn(() => mockConnection), {
  pg: { types: { setTypeParser: jest.fn() } },
  end: jest.fn(),
});
const mockPgPromise = jest.fn(() => mockPgp);
jest.mock('pg-promise', () => mockPgPromise);

const config = require('../config');
const { ping, runMigrations, waitForDatabase, close } = require('../db');

// Appels faits au chargement du module, capturés avant que clearMocks ne les efface.
const [[pgOptions]] = mockPgPromise.mock.calls;
const connectionArgs = mockPgp.mock.calls.map((c) => c[0]);
const typeParsers = mockPgp.pg.types.setTypeParser.mock.calls.map((c) => [...c]);

beforeEach(() => {
  mockConnection.one.mockReset();
  mockConnection.none.mockReset();
});

describe('initialisation', () => {
  test('connexion construite depuis la configuration centrale', () => {
    expect(connectionArgs).toEqual([config.db]);
  });

  test('colonnes DATE renvoyées telles quelles (AAAA-MM-JJ), sans conversion de fuseau', () => {
    const [oid, parser] = typeParsers[0];
    expect(oid).toBe(1082);
    expect(parser('2026-12-01')).toBe('2026-12-01');
  });

  test('journal : seules les erreurs de connexion sont tracées, sans paramètres de requête', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      pgOptions.error(Object.assign(new Error('password authentication failed'), { code: '28P01' }), { cn: { password: 'secret-db' } });
      pgOptions.error(new Error('syntax error'), { query: 'SELECT $1', params: ['donnée personnelle'] });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls.flat().join(' ')).not.toMatch(/secret-db|donnée personnelle/);
    } finally {
      spy.mockRestore();
    }
  });
});

test('ping : requête minimale', async () => {
  mockConnection.one.mockResolvedValue({ ok: 1 });
  await ping();
  expect(mockConnection.one).toHaveBeenCalledWith('SELECT 1 AS ok');
});

test('migrations : init.sql exécuté tel quel, sans instruction destructive', async () => {
  await runMigrations();
  const [sql] = mockConnection.none.mock.calls[0];
  expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS users/);
  expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
});

describe('attente de la base au démarrage', () => {
  let warn;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  test('base disponible : une seule tentative', async () => {
    mockConnection.one.mockResolvedValue({ ok: 1 });
    await waitForDatabase({ retries: 3, delayMs: 0 });
    expect(mockConnection.one).toHaveBeenCalledTimes(1);
  });

  test('base lente : nouvelles tentatives jusqu\'au succès', async () => {
    mockConnection.one
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue({ ok: 1 });
    await waitForDatabase({ retries: 5, delayMs: 0 });
    expect(mockConnection.one).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test('base absente : abandon après le nombre de tentatives prévu', async () => {
    mockConnection.one.mockRejectedValue(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    await expect(waitForDatabase({ retries: 3, delayMs: 0 })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(mockConnection.one).toHaveBeenCalledTimes(3);
  });
});

test('fermeture : libère le pool de connexions', async () => {
  await close();
  expect(mockPgp.end).toHaveBeenCalled();
});
