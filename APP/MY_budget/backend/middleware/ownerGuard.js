const { db } = require('../db');

// Tables autorisées : le nom de table n'est jamais issu de la requête.
const ALLOWED_TABLES = new Set(['transactions', 'budgets', 'objectifs', 'reports']);

// Protection IDOR : à placer après authenticate sur les routes PUT/DELETE /:id.
// Vérifie en base que la ressource appartient à l'utilisateur du JWT.
// Les requêtes UPDATE/DELETE filtrent aussi par user_id (défense en profondeur).
module.exports = (table, label) => {
  if (!ALLOWED_TABLES.has(table)) throw new Error(`ownerGuard : table non autorisée (${table})`);

  return async (req, res, next) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id) || Number(id) > 2147483647) {
      return res.status(400).json({ message: 'Identifiant invalide' });
    }
    try {
      const existing = await db.oneOrNone('SELECT user_id FROM $1:name WHERE id = $2', [table, Number(id)]);
      if (!existing) return res.status(404).json({ message: `${label} introuvable` });
      if (existing.user_id !== req.user.userId) return res.status(403).json({ message: 'Accès interdit' });
      req.params.id = Number(id);
      next();
    } catch (err) {
      next(err);
    }
  };
};
