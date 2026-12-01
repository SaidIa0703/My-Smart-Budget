const express = require('express');
const { db } = require('../db');
const authenticate = require('../middleware/authenticate');
const requireSelf = require('../middleware/requireSelf');
const ownerGuard = require('../middleware/ownerGuard');
const validate = require('../middleware/validate');
const schemas = require('../schemas');
const { asyncHandler, notFound } = require('../lib/errors');

// Bilans mensuels : table PostgreSQL "reports" (contenu en JSONB).
// L'ancien modèle Mongoose (models/Report.js) et MongoDB ont été retirés :
// une seule base, un seul propriétaire (user_id INT, clé étrangère vers users).
// Les rapports repris de MongoDB (scripts/import-mongo-reports.js) sont des lignes
// ordinaires de cette table : mêmes règles de propriété, même suppression RGPD.
const router = express.Router();
router.use(authenticate);

// Colonnes publiques : legacy_mongo_id est une métadonnée interne d'import.
const COLUMNS = 'id, user_id, title, description, type, data, created_at';

router.get('/:userId', requireSelf, asyncHandler(async (req, res) => {
  const reports = await db.any(
    `SELECT ${COLUMNS} FROM reports WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
    [req.user.userId]
  );
  res.json(reports);
}));

router.post('/', validate(schemas.report), asyncHandler(async (req, res) => {
  const { title, description, type, data } = req.body;
  const report = await db.one(
    `INSERT INTO reports (user_id, title, description, type, data) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [req.user.userId, title, description ?? null, type, data ?? null]
  );
  res.status(201).json(report);
}));

router.delete('/:id', ownerGuard('reports', 'Rapport'), asyncHandler(async (req, res) => {
  const result = await db.result('DELETE FROM reports WHERE id = $1 AND user_id = $2', [req.params.id, req.user.userId]);
  if (result.rowCount === 0) throw notFound('Rapport introuvable');
  res.json({ message: 'Rapport supprimé' });
}));

module.exports = router;
