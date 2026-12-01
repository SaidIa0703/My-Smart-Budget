const express = require('express');
const { db } = require('../db');
const authenticate = require('../middleware/authenticate');
const requireSelf = require('../middleware/requireSelf');
const ownerGuard = require('../middleware/ownerGuard');
const validate = require('../middleware/validate');
const schemas = require('../schemas');
const { asyncHandler, notFound } = require('../lib/errors');

const router = express.Router();
router.use(authenticate);

router.get('/:userId', requireSelf, asyncHandler(async (req, res) => {
  const objectifs = await db.any('SELECT * FROM objectifs WHERE user_id = $1 ORDER BY created_at DESC', [req.user.userId]);
  res.json(objectifs);
}));

router.post('/', validate(schemas.objectif), asyncHandler(async (req, res) => {
  const { name, icon, target, current_amount, deadline } = req.body;
  const obj = await db.one(
    'INSERT INTO objectifs (user_id, name, icon, target, current_amount, deadline) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [req.user.userId, name, icon || '🎯', target, current_amount ?? 0, deadline]
  );
  res.status(201).json(obj);
}));

router.put('/:id', ownerGuard('objectifs', 'Objectif'), validate(schemas.objectif), asyncHandler(async (req, res) => {
  const { name, icon, target, current_amount, deadline } = req.body;
  const obj = await db.oneOrNone(
    `UPDATE objectifs SET name = $1, icon = $2, target = $3, current_amount = $4, deadline = $5, updated_at = NOW()
     WHERE id = $6 AND user_id = $7 RETURNING *`,
    [name, icon || '🎯', target, current_amount ?? 0, deadline, req.params.id, req.user.userId]
  );
  if (!obj) throw notFound('Objectif introuvable');
  res.json(obj);
}));

router.delete('/:id', ownerGuard('objectifs', 'Objectif'), asyncHandler(async (req, res) => {
  const result = await db.result('DELETE FROM objectifs WHERE id = $1 AND user_id = $2', [req.params.id, req.user.userId]);
  if (result.rowCount === 0) throw notFound('Objectif introuvable');
  res.json({ message: 'Objectif supprimé' });
}));

module.exports = router;
