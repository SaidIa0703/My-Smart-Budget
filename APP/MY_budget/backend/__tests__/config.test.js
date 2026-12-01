// La configuration doit refuser de démarrer avec des secrets absents ou prévisibles.
const ORIGINAL_ENV = { ...process.env };

const loadConfig = (env) => {
  let config;
  process.env = { ...ORIGINAL_ENV, ...env };
  Object.keys(env).forEach((k) => env[k] === undefined && delete process.env[k]);
  jest.isolateModules(() => { config = require('../config'); });
  return config;
};

afterEach(() => { process.env = { ...ORIGINAL_ENV }; });

const STRONG_A = 'a'.repeat(40);
const STRONG_B = 'b'.repeat(40);

describe('config', () => {
  test('JWT_SECRET absent : erreur au chargement', () => {
    expect(() => loadConfig({ JWT_SECRET: undefined })).toThrow(/JWT_SECRET/);
  });

  test('REFRESH_SECRET absent : erreur au chargement', () => {
    expect(() => loadConfig({ REFRESH_SECRET: undefined })).toThrow(/REFRESH_SECRET/);
  });

  test.each([
    'your-secret-key-change-in-prod',
    'your-very-secret-key-change-this-in-production-12345',
    'short',
  ])('secret faible ou connu (%s) : refusé', (secret) => {
    expect(() => loadConfig({ JWT_SECRET: secret, REFRESH_SECRET: STRONG_B })).toThrow(/JWT_SECRET/);
  });

  test('secrets identiques : refusés', () => {
    expect(() => loadConfig({ JWT_SECRET: STRONG_A, REFRESH_SECRET: STRONG_A })).toThrow(/différents/);
  });

  test('production sans DB_PASSWORD : refusé', () => {
    expect(() => loadConfig({
      NODE_ENV: 'production', JWT_SECRET: STRONG_A, REFRESH_SECRET: STRONG_B,
      DB_HOST: 'h', DB_PORT: '5432', DB_NAME: 'n', DB_USER: 'u', DB_PASSWORD: undefined,
    }))
      .toThrow(/DB_PASSWORD/);
  });

  test('production : cookies Secure par défaut', () => {
    const c = loadConfig({
      NODE_ENV: 'production', JWT_SECRET: STRONG_A, REFRESH_SECRET: STRONG_B,
      DB_HOST: 'h', DB_PORT: '5432', DB_NAME: 'n', DB_USER: 'u', DB_PASSWORD: 'p', COOKIE_SECURE: undefined,
    });
    expect(c.cookies.secure).toBe(true);
  });

  test('FRONTEND_URL accepte plusieurs origines et TRUST_PROXY un nombre de sauts', () => {
    const c = loadConfig({ FRONTEND_URL: 'https://a.example, https://www.a.example/', TRUST_PROXY: '1' });
    expect(c.allowedOrigins).toEqual(['https://a.example', 'https://www.a.example']);
    expect(c.trustProxy).toBe(1);
  });
});
