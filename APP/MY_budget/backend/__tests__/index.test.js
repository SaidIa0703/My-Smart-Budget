// Démarrage du serveur (index.js) : configuration, attente de la base, migrations,
// écoute, arrêt propre. Base, application, signaux et sortie sont simulés.
jest.mock('dotenv', () => ({ config: jest.fn() }));

const { EventEmitter } = require('node:events');
const { loadConfig, start } = require('../index');

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

function setup({ waitForDatabase, runMigrations } = {}) {
  const calls = [];
  const handlers = {};
  const server = Object.assign(new EventEmitter(), { close: jest.fn((cb) => cb()) });
  const db = {
    waitForDatabase: waitForDatabase || jest.fn(async () => { calls.push('wait'); }),
    runMigrations: runMigrations || jest.fn(async () => { calls.push('migrate'); }),
    close: jest.fn(async () => { calls.push('db.close'); }),
  };
  const app = { listen: jest.fn((port, cb) => { calls.push(`listen:${port}`); cb(); return server; }) };
  const exit = jest.fn();
  const onProcess = (event, fn) => { handlers[event] = fn; };
  return { calls, handlers, server, db, app, exit, onProcess, config: { port: 5555 } };
}

let errorSpy;
let logSpy;
beforeEach(() => {
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
  logSpy.mockRestore();
  jest.useRealTimers();
});

describe('loadConfig', () => {
  test('configuration valide : renvoyée, pas d\'arrêt', () => {
    const exit = jest.fn();
    expect(loadConfig(exit)).toHaveProperty('jwt');
    expect(exit).not.toHaveBeenCalled();
  });

  test('secret invalide : arrêt (code 1), message avec le nom de la variable mais jamais sa valeur', () => {
    const saved = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'trop-court-valeur-secrete';
    const exit = jest.fn();
    try {
      jest.isolateModules(() => {
        require('../index').loadConfig(exit);
      });
    } finally {
      process.env.JWT_SECRET = saved;
    }
    expect(exit).toHaveBeenCalledWith(1);
    const output = errorSpy.mock.calls.flat().join(' ');
    expect(output).toMatch(/JWT_SECRET/);
    expect(output).not.toMatch(/trop-court-valeur-secrete/);
  });
});

describe('start', () => {
  test('ordre : attente de la base, migrations, puis écoute ; gestionnaires installés', async () => {
    const s = setup();
    const server = await start(s);
    expect(server).toBe(s.server);
    expect(s.calls).toEqual(['wait', 'migrate', 'listen:5555']);
    expect(Object.keys(s.handlers).sort()).toEqual(['SIGINT', 'SIGTERM', 'unhandledRejection']);
    expect(s.exit).not.toHaveBeenCalled();
  });

  test('base indisponible : aucune écoute, arrêt (code 1), aucun détail de connexion', async () => {
    const s = setup({ waitForDatabase: jest.fn().mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' })) });
    await start(s);
    expect(s.app.listen).not.toHaveBeenCalled();
    expect(s.exit).toHaveBeenCalledWith(1);
    expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/10\.0\.0\.5/);
  });

  test('migration en échec : aucune écoute, arrêt (code 1), colonne en cause journalisée sur une ligne', async () => {
    const err = Object.assign(new Error('column "label" does not exist\nLINE 1: ...'), { code: '42703' });
    const s = setup({ runMigrations: jest.fn().mockRejectedValue(err) });
    await start(s);
    expect(s.app.listen).not.toHaveBeenCalled();
    expect(s.exit).toHaveBeenCalledWith(1);
    const [line] = errorSpy.mock.calls.map((c) => c.join(' '));
    expect(line).toMatch(/42703 column "label" does not exist/);
    expect(line).not.toMatch(/[\r\n]/);
  });

  test('erreurs sans code : message générique (connexion) ou message seul (migration)', async () => {
    const conn = setup({ waitForDatabase: jest.fn().mockRejectedValue(new Error('getaddrinfo db.interne')) });
    await start(conn);
    expect(conn.exit).toHaveBeenCalledWith(1);
    expect(errorSpy.mock.calls.flat().join(' ')).toMatch(/erreur de connexion/);
    expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/db\.interne/);

    errorSpy.mockClear();
    const mig = setup({ runMigrations: jest.fn().mockRejectedValue(new Error('relation "x" does not exist')) });
    await start(mig);
    expect(mig.exit).toHaveBeenCalledWith(1);
    expect(errorSpy.mock.calls.flat().join(' ')).toMatch(/relation "x" does not exist/);
  });

  test('port indisponible : arrêt (code 1)', async () => {
    const s = setup();
    await start(s);
    s.server.emit('error', Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }));
    expect(s.exit).toHaveBeenCalledWith(1);
  });

  test('promesse rejetée non gérée : arrêt (code 1)', async () => {
    const s = setup();
    await start(s);
    s.handlers.unhandledRejection(new Error('oubli de catch'));
    expect(s.exit).toHaveBeenCalledWith(1);
  });

  test.each(['SIGTERM', 'SIGINT'])('%s : fermeture du serveur puis de la base, sortie 0', async (signal) => {
    jest.useFakeTimers();
    const s = setup();
    await start(s);
    s.handlers[signal]();
    await flush();
    expect(s.server.close).toHaveBeenCalled();
    expect(s.calls.slice(-1)).toEqual(['db.close']);
    expect(s.exit).toHaveBeenCalledWith(0);
  });

  test('arrêt bloqué (connexions ouvertes) : sortie forcée (code 1) après 10 s', async () => {
    jest.useFakeTimers();
    const s = setup();
    await start(s);
    s.server.close.mockImplementation(() => {}); // ne rappelle jamais
    s.handlers.SIGTERM();
    jest.advanceTimersByTime(9999);
    expect(s.exit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(s.exit).toHaveBeenCalledWith(1);
  });

  test('échec de fermeture de la base : sortie quand même', async () => {
    jest.useFakeTimers();
    const s = setup();
    s.db.close.mockRejectedValue(new Error('déjà fermée'));
    await start(s);
    s.handlers.SIGTERM();
    await flush();
    expect(s.exit).toHaveBeenCalledWith(0);
  });
});
