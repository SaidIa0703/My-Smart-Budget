const express = require('express');
const { db } = require('../db');
const authenticate = require('../middleware/authenticate');
const requireSelf = require('../middleware/requireSelf');
const ownerGuard = require('../middleware/ownerGuard');
const validate = require('../middleware/validate');
const schemas = require('../schemas');
const { asyncHandler, notFound } = require('../lib/errors');

const router = express.Router();

// Toutes les routes de ce routeur exigent un utilisateur authentifié.
router.use(authenticate);

// Alerte budgétaire : 70 / 90 / 100 % du plafond de la catégorie, une seule
// notification par seuil, par budget et par mois.
async function checkBudgetAlert(userId, category) {
  const budget = await db.oneOrNone(
    'SELECT id, "limit" FROM budgets WHERE user_id = $1 AND category = $2 ORDER BY id LIMIT 1',
    [userId, category]
  );
  if (!budget || !budget.limit || parseFloat(budget.limit) === 0) return null;

  const result = await db.one(
    `SELECT COALESCE(SUM(ABS(amount)), 0) AS total
     FROM transactions
     WHERE user_id = $1 AND category = $2
       AND amount < 0
       AND date >= date_trunc('month', CURRENT_DATE)`,
    [userId, category]
  );

  const spent = parseFloat(result.total);
  const limit = parseFloat(budget.limit);
  const percentage = (spent / limit) * 100;

  let threshold = null;
  if (percentage >= 100) threshold = '100';
  else if (percentage >= 90) threshold = '90';
  else if (percentage >= 70) threshold = '70';
  if (!threshold) return null;

  const existing = await db.oneOrNone(
    `SELECT id FROM notifications
     WHERE user_id = $1 AND budget_id = $2 AND type = $3
       AND created_at >= date_trunc('month', CURRENT_DATE)`,
    [userId, budget.id, threshold]
  );
  if (existing) return null;

  await db.none(
    'INSERT INTO notifications (user_id, budget_id, type, category, percentage) VALUES ($1, $2, $3, $4, $5)',
    [userId, budget.id, threshold, category, Math.min(percentage, 999.99).toFixed(2)]
  );

  return { threshold, percentage: Math.round(percentage), category, limit };
}

// Créer une transaction : le propriétaire vient du jeton, jamais du corps.
router.post('/add', validate(schemas.transaction), asyncHandler(async (req, res) => {
  const { userId } = req.user;
  const { name, category, amount, date } = req.body;

  const transaction = await db.one(
    `INSERT INTO transactions (user_id, name, category, amount, date, created_at)
     VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), NOW()) RETURNING *`,
    [userId, name, category, amount, date]
  );

  // La transaction est enregistrée : un échec du calcul d'alerte ne doit pas
  // transformer la réponse en erreur 500.
  let alert = null;
  if (amount < 0) {
    try {
      alert = await checkBudgetAlert(userId, category);
    } catch (err) {
      console.error(`[${req.id}] Calcul d'alerte impossible :`, err.code || err.message);
    }
  }

  res.status(201).json({ transaction, alert });
}));

// Routes spécifiques déclarées avant la route générique /:userId.
router.get('/stats/:userId', requireSelf, asyncHandler(async (req, res) => {
  const stats = await db.one(
    `SELECT
       COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS total_revenus,
       COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0) AS total_depenses,
       COUNT(*) AS total_transactions
     FROM transactions
     WHERE user_id = $1 AND date >= NOW() - INTERVAL '1 month'`,
    [req.user.userId]
  );
  res.json(stats);
}));

router.get('/notifications/:userId', requireSelf, asyncHandler(async (req, res) => {
  const notifications = await db.any(
    `SELECT n.id, n.type, n.percentage, n.created_at, n.budget_id, b.category, b."limit"
     FROM notifications n
     JOIN budgets b ON n.budget_id = b.id AND b.user_id = n.user_id
     WHERE n.user_id = $1
       AND n.created_at >= date_trunc('month', CURRENT_DATE)
     ORDER BY n.created_at DESC`,
    [req.user.userId]
  );
  res.json(notifications);
}));

// Transactions de l'utilisateur authentifié.
router.get('/:userId', requireSelf, asyncHandler(async (req, res) => {
  const transactions = await db.any(
    'SELECT * FROM transactions WHERE user_id = $1 ORDER BY date DESC, id DESC',
    [req.user.userId]
  );
  res.json(transactions);
}));

router.put('/:id', ownerGuard('transactions', 'Transaction'), validate(schemas.transaction), asyncHandler(async (req, res) => {
  const { name, category, amount, date } = req.body;
  const transaction = await db.oneOrNone(
    `UPDATE transactions SET name = $1, category = $2, amount = $3, date = COALESCE($4::date, date)
     WHERE id = $5 AND user_id = $6 RETURNING *`,
    [name, category, amount, date, req.params.id, req.user.userId]
  );
  if (!transaction) throw notFound('Transaction introuvable');
  res.json(transaction);
}));

router.delete('/:id', ownerGuard('transactions', 'Transaction'), asyncHandler(async (req, res) => {
  const result = await db.result('DELETE FROM transactions WHERE id = $1 AND user_id = $2', [req.params.id, req.user.userId]);
  if (result.rowCount === 0) throw notFound('Transaction introuvable');
  res.json({ message: 'Transaction supprimée' });
}));

module.exports = router;
