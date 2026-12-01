const express = require('express');
const { db } = require('../db');
const authenticate = require('../middleware/authenticate');
const requireSelf = require('../middleware/requireSelf');
const ownerGuard = require('../middleware/ownerGuard');
const validate = require('../middleware/validate');
const schemas = require('../schemas');
const { asyncHandler, notFound, conflict } = require('../lib/errors');

const router = express.Router();
router.use(authenticate);

// Un seul budget par catégorie : sinon le calcul d'alerte serait ambigu.
const assertCategoryFree = async (userId, category, exceptId = null) => {
  const existing = await db.oneOrNone(
    'SELECT id FROM budgets WHERE user_id = $1 AND LOWER(category) = LOWER($2) AND ($3::int IS NULL OR id <> $3) LIMIT 1',
    [userId, category, exceptId]
  );
  if (existing) throw conflict('Un budget existe déjà pour cette catégorie');
};

// Budgets + montant dépensé ce mois-ci, en une seule requête.
// LEFT JOIN : une catégorie sans dépense apparaît quand même, avec 0.
router.get('/:userId', requireSelf, asyncHandler(async (req, res) => {
  const budgets = await db.any(
    `SELECT b.*, COALESCE(SUM(ABS(t.amount)), 0) AS spent
     FROM budgets b
     LEFT JOIN transactions t
       ON t.user_id = b.user_id
      AND t.category = b.category
      AND t.amount < 0
      AND t.date >= date_trunc('month', CURRENT_DATE)
     WHERE b.user_id = $1
     GROUP BY b.id
     ORDER BY b.created_at DESC`,
    [req.user.userId]
  );
  res.json(budgets);
}));

router.post('/', validate(schemas.budget), asyncHandler(async (req, res) => {
  const { category, limit } = req.body;
  await assertCategoryFree(req.user.userId, category);
  const budget = await db.one(
    'INSERT INTO budgets (user_id, category, "limit", created_at) VALUES ($1, $2, $3, NOW()) RETURNING *',
    [req.user.userId, category, limit]
  );
  res.status(201).json(budget);
}));

router.put('/:id', ownerGuard('budgets', 'Budget'), validate(schemas.budget), asyncHandler(async (req, res) => {
  const { category, limit } = req.body;
  await assertCategoryFree(req.user.userId, category, req.params.id);
  const budget = await db.oneOrNone(
    'UPDATE budgets SET category = $1, "limit" = $2, updated_at = NOW() WHERE id = $3 AND user_id = $4 RETURNING *',
    [category, limit, req.params.id, req.user.userId]
  );
  if (!budget) throw notFound('Budget introuvable');
  res.json(budget);
}));

router.delete('/:id', ownerGuard('budgets', 'Budget'), asyncHandler(async (req, res) => {
  const result = await db.result('DELETE FROM budgets WHERE id = $1 AND user_id = $2', [req.params.id, req.user.userId]);
  if (result.rowCount === 0) throw notFound('Budget introuvable');
  res.json({ message: 'Budget supprimé' });
}));

module.exports = router;
