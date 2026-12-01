// Configuration centralisée : un seul endroit lit process.env.
// Le module échoue au chargement si un secret indispensable manque,
// pour que le serveur ne démarre jamais avec une valeur prévisible.

const MIN_SECRET_LENGTH = 32;
const KNOWN_WEAK_SECRETS = new Set([
  'your-secret-key-change-in-prod',
  'your-refresh-secret-change-in-prod',
  'your-very-secret-key-change-this-in-production-12345',
  'secret',
  'changeme',
]);

const env = process.env;
const isProduction = env.NODE_ENV === 'production';

function requireSecret(name) {
  const value = env[name];
  if (!value) {
    throw new Error(`Configuration invalide : la variable ${name} est obligatoire`);
  }
  if (KNOWN_WEAK_SECRETS.has(value)) {
    throw new Error(`Configuration invalide : ${name} est une valeur par défaut publique, à régénérer (openssl rand -hex 32)`);
  }
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(`Configuration invalide : ${name} doit contenir au moins ${MIN_SECRET_LENGTH} caractères aléatoires`);
  }
  return value;
}

function dbSetting(name, devDefault) {
  const value = env[name];
  if (value) return value;
  if (isProduction) {
    throw new Error(`Configuration invalide : la variable ${name} est obligatoire en production`);
  }
  return devDefault;
}

function parseTrustProxy(value) {
  if (value === undefined || value === '') return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : value;
}

const jwtSecret = requireSecret('JWT_SECRET');
const refreshSecret = requireSecret('REFRESH_SECRET');
if (jwtSecret === refreshSecret) {
  throw new Error('Configuration invalide : JWT_SECRET et REFRESH_SECRET doivent être différents');
}

const allowedOrigins = (env.FRONTEND_URL || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

module.exports = Object.freeze({
  isProduction,
  port: Number(env.PORT) || 5001,
  allowedOrigins,
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  jwt: Object.freeze({
    accessSecret: jwtSecret,
    refreshSecret,
    algorithm: 'HS256',
    issuer: 'smart-budget-api',
    accessTtlSeconds: 15 * 60,
    refreshTtlSeconds: 7 * 24 * 60 * 60,
  }),
  cookies: Object.freeze({
    // Secure par défaut en production ; COOKIE_SECURE permet de forcer la valeur.
    secure: env.COOKIE_SECURE !== undefined ? env.COOKIE_SECURE === 'true' : isProduction,
  }),
  db: Object.freeze({
    host: dbSetting('DB_HOST', 'localhost'),
    port: Number(dbSetting('DB_PORT', '5432')),
    database: dbSetting('DB_NAME', 'smart_budget'),
    user: dbSetting('DB_USER', 'smart_user'),
    password: dbSetting('DB_PASSWORD', 'smart_password'),
  }),
  rateLimit: Object.freeze({
    windowMs: 15 * 60 * 1000,
    globalMax: Number(env.RATE_LIMIT_GLOBAL_MAX) || 300,
    authMax: Number(env.RATE_LIMIT_AUTH_MAX) || 20,
  }),
});
