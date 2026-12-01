const { badRequest } = require('../lib/errors');

// validate(schema) valide req.body ; validate(schema, 'params') valide req.params.
// En cas de succès, la valeur nettoyée (champs inconnus retirés) remplace l'originale.
module.exports = (schema, source = 'body') => (req, _res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) {
    const errors = result.error.issues.map((i) => ({ field: i.path.join('.') || null, message: i.message }));
    const message = source === 'params' ? 'Identifiant invalide' : errors[0].message;
    return next(badRequest(message, errors));
  }
  req[source] = result.data;
  next();
};
