const { verifyAccessToken } = require('../lib/tokens');
const { unauthorized } = require('../lib/errors');

// Seul middleware d'authentification de l'API : l'identité (req.user.userId)
// provient exclusivement d'un jeton d'accès signé, vérifié (algorithme, émetteur,
// expiration, type). Les refus passent par le gestionnaire d'erreurs central
// (même format JSON que les autres erreurs, avec requestId).
module.exports = function authenticate(req, _res, next) {
  const token = req.cookies?.accessToken;
  if (!token) return next(unauthorized('Non authentifié'));
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return next(unauthorized('Token invalide'));
  }
  req.user = { userId: payload.userId, email: payload.email, role: payload.role };
  next();
};
