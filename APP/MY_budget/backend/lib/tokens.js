const jwt = require('jsonwebtoken');
const config = require('../config');

const { jwt: jwtConf, cookies } = config;

// Le claim "typ" empêche d'utiliser un refresh token comme jeton d'accès
// (et inversement), en plus des secrets distincts.
function signAccessToken(user) {
  return jwt.sign(
    { userId: user.id, email: user.email, role: user.role || 'user', typ: 'access' },
    jwtConf.accessSecret,
    { algorithm: jwtConf.algorithm, issuer: jwtConf.issuer, expiresIn: jwtConf.accessTtlSeconds }
  );
}

// "tv" (token version) permet de révoquer tous les refresh tokens d'un compte
// en incrémentant users.token_version (déconnexion, changement de mot de passe).
function signRefreshToken(user) {
  return jwt.sign(
    { userId: user.id, tv: user.token_version || 0, typ: 'refresh' },
    jwtConf.refreshSecret,
    { algorithm: jwtConf.algorithm, issuer: jwtConf.issuer, expiresIn: jwtConf.refreshTtlSeconds }
  );
}

function verify(token, secret, expectedType) {
  const payload = jwt.verify(token, secret, {
    algorithms: [jwtConf.algorithm],
    issuer: jwtConf.issuer,
  });
  if (payload.typ !== expectedType || !Number.isInteger(payload.userId) || payload.userId <= 0) {
    throw new jwt.JsonWebTokenError('claims invalides');
  }
  return payload;
}

const verifyAccessToken = (token) => verify(token, jwtConf.accessSecret, 'access');

function verifyRefreshToken(token) {
  const payload = verify(token, jwtConf.refreshSecret, 'refresh');
  if (!Number.isInteger(payload.tv) || payload.tv < 0) {
    throw new jwt.JsonWebTokenError('claims invalides');
  }
  return payload;
}

// Options identiques à la création et à la suppression, sinon le navigateur
// ne supprime pas le cookie.
const COOKIE_OPTS = Object.freeze({
  httpOnly: true,
  secure: cookies.secure,
  sameSite: 'strict',
  path: '/',
});

function setAuthCookies(res, user) {
  res.cookie('accessToken', signAccessToken(user), { ...COOKIE_OPTS, maxAge: jwtConf.accessTtlSeconds * 1000 });
  res.cookie('refreshToken', signRefreshToken(user), { ...COOKIE_OPTS, maxAge: jwtConf.refreshTtlSeconds * 1000 });
}

function clearAuthCookies(res) {
  res.clearCookie('accessToken', COOKIE_OPTS);
  res.clearCookie('refreshToken', COOKIE_OPTS);
}

module.exports = {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  setAuthCookies,
  clearAuthCookies,
  COOKIE_OPTS,
};
