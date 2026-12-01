// Erreurs HTTP contrôlées : le message est public, le reste reste dans les logs.
class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const badRequest = (message, details) => new HttpError(400, message, details);
const unauthorized = (message = 'Non authentifié') => new HttpError(401, message);
const forbidden = (message = 'Accès interdit') => new HttpError(403, message);
const notFound = (message = 'Ressource introuvable') => new HttpError(404, message);
const conflict = (message) => new HttpError(409, message);

// Express 4 ne capture pas les promesses rejetées : on les transmet à next().
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict, asyncHandler };
