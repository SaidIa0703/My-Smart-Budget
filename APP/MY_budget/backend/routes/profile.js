const express = require('express');
const { db } = require('../db');
const authenticate = require('../middleware/authenticate');
const requireSelf = require('../middleware/requireSelf');
const validate = require('../middleware/validate');
const schemas = require('../schemas');
const { asyncHandler } = require('../lib/errors');
const { toProfileDto, toProfileRow } = require('../lib/profile');

const router = express.Router();
router.use(authenticate);

// Sauvegarder (ou mettre à jour) le profil issu du questionnaire.
router.post('/save', validate(schemas.profile), asyncHandler(async (req, res) => {
  const row = toProfileRow(req.body);
  const saved = await db.one(
    `INSERT INTO user_profiles
       (user_id, profile_type, situation_familiale, nb_enfants, revenus_tranche, dettes, objectifs_epargne, categories_prioritaires)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id) DO UPDATE SET
       profile_type = EXCLUDED.profile_type,
       situation_familiale = EXCLUDED.situation_familiale,
       nb_enfants = EXCLUDED.nb_enfants,
       revenus_tranche = EXCLUDED.revenus_tranche,
       dettes = EXCLUDED.dettes,
       objectifs_epargne = EXCLUDED.objectifs_epargne,
       categories_prioritaires = EXCLUDED.categories_prioritaires,
       updated_at = NOW()
     RETURNING *`,
    [req.user.userId, row.profile_type, row.situation_familiale, row.nb_enfants,
      row.revenus_tranche, row.dettes, row.objectifs_epargne, row.categories_prioritaires]
  );
  res.status(201).json(toProfileDto(saved));
}));

// Vérifier si le profil existe (format identique à celui du questionnaire).
router.get('/:userId', requireSelf, asyncHandler(async (req, res) => {
  const profile = await db.oneOrNone('SELECT * FROM user_profiles WHERE user_id = $1', [req.user.userId]);
  res.json({ exists: !!profile, profile: profile ? toProfileDto(profile) : null });
}));

module.exports = router;
