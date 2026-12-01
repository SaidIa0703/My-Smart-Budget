const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { db } = require('../db');
const authenticate = require('../middleware/authenticate');
const validate = require('../middleware/validate');
const schemas = require('../schemas');
const { asyncHandler, unauthorized, conflict } = require('../lib/errors');
const { setAuthCookies, clearAuthCookies, verifyRefreshToken } = require('../lib/tokens');
const { toProfileDto } = require('../lib/profile');

const router = express.Router();
const BCRYPT_ROUNDS = 10;

// Hash factice : quand l'email est inconnu, on compare quand même un mot de passe
// pour que le temps de réponse ne révèle pas l'existence du compte.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);
const INVALID_CREDENTIALS = 'Identifiant ou mot de passe incorrect';

const authLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.authMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Trop de tentatives, réessayez dans 15 minutes' },
});

const refreshLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Trop de tentatives, réessayez dans 15 minutes' },
});

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });

const findUserByEmail = (email) =>
  db.oneOrNone('SELECT id, email, name, password, role, token_version FROM users WHERE LOWER(email) = $1', [email]);

const isUniqueViolation = (err) => err?.code === '23505';

// REGISTER
router.post('/register', authLimiter, validate(schemas.register), asyncHandler(async (req, res) => {
  const { email, password, name } = req.body;

  // Risque d'énumération accepté et documenté : l'inscription doit pouvoir dire
  // que l'email est pris. Il est limité par authLimiter (20 essais / 15 min / IP).
  if (await findUserByEmail(email)) throw conflict('Email déjà utilisé');

  const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);
  let newUser;
  try {
    newUser = await db.one(
      'INSERT INTO users (email, password, name, created_at) VALUES ($1, $2, $3, NOW()) RETURNING id, email, name, role, token_version',
      [email, hashedPassword, name]
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Email déjà utilisé');
    throw err;
  }

  setAuthCookies(res, newUser);
  res.status(201).json({ message: 'Inscription réussie', user: publicUser(newUser) });
}));

// LOGIN — même réponse (401) que l'email soit inconnu ou le mot de passe faux.
router.post('/login', authLimiter, validate(schemas.login), asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const user = await findUserByEmail(email);
  const passwordMatch = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);
  if (!user || !passwordMatch) throw unauthorized(INVALID_CREDENTIALS);

  setAuthCookies(res, user);
  res.json({ message: 'Connexion réussie', user: publicUser(user) });
}));

// VERIFY TOKEN
router.get('/verify', authenticate, (req, res) => {
  res.json({ valid: true, user: req.user });
});

// REFRESH TOKEN — la signature ne suffit pas : on vérifie aussi le type du jeton,
// que le compte existe toujours et que le jeton n'a pas été révoqué.
router.post('/refresh', refreshLimiter, asyncHandler(async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (!token) throw unauthorized('Refresh token manquant');

  let payload;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    clearAuthCookies(res);
    throw unauthorized('Refresh token invalide');
  }

  const user = await db.oneOrNone('SELECT id, email, name, role, token_version FROM users WHERE id = $1', [payload.userId]);
  if (!user || user.token_version !== payload.tv) {
    clearAuthCookies(res);
    throw unauthorized('Refresh token invalide');
  }

  // Rotation : un nouveau couple de jetons, avec les mêmes claims qu'à la connexion.
  setAuthCookies(res, user);
  res.json({ message: 'Token renouvelé' });
}));

// LOGOUT — efface les deux cookies réellement utilisés et révoque les refresh tokens
// du compte (déconnexion de toutes les sessions). Le jeton d'accès reste valable
// jusqu'à son expiration (15 min max) : limite connue du modèle stateless.
router.post('/logout', asyncHandler(async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (token) {
    try {
      const payload = verifyRefreshToken(token);
      await db.none(
        'UPDATE users SET token_version = token_version + 1 WHERE id = $1 AND token_version = $2',
        [payload.userId, payload.tv]
      );
    } catch {
      // jeton déjà invalide : rien à révoquer
    }
  }
  clearAuthCookies(res);
  res.json({ message: 'Déconnecté' });
}));

const checkCurrentPassword = async (userId, currentPassword) => {
  const row = await db.oneOrNone('SELECT password FROM users WHERE id = $1', [userId]);
  if (!row) throw unauthorized('Compte introuvable');
  const ok = await bcrypt.compare(currentPassword || '', row.password);
  if (!ok) throw unauthorized('Mot de passe actuel incorrect');
};

// RGPD — MODIFIER INFORMATIONS (art. 16)
// Changer l'email ou le mot de passe exige le mot de passe actuel (réauthentification).
router.put('/me', authenticate, validate(schemas.updateMe), asyncHandler(async (req, res) => {
  const { name, email, password, currentPassword } = req.body;
  const { userId } = req.user;

  if (email || password) await checkCurrentPassword(userId, currentPassword);

  const updates = [];
  const values = [];
  if (name) { values.push(name); updates.push(`name = $${values.length}`); }
  if (email) {
    const existing = await db.oneOrNone('SELECT id FROM users WHERE LOWER(email) = $1 AND id <> $2', [email, userId]);
    if (existing) throw conflict('Email déjà utilisé');
    values.push(email); updates.push(`email = $${values.length}`);
  }
  if (password) {
    values.push(await bcrypt.hash(password, BCRYPT_ROUNDS));
    // Révoque les autres sessions après un changement de mot de passe.
    updates.push(`password = $${values.length}`, 'token_version = token_version + 1');
  }
  updates.push('updated_at = NOW()');
  values.push(userId);

  let updated;
  try {
    updated = await db.one(
      `UPDATE users SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING id, email, name, role, token_version`,
      values
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Email déjà utilisé');
    throw err;
  }

  // Nouveaux jetons : l'email du jeton reste à jour et la session courante survit
  // à la révocation déclenchée par le changement de mot de passe.
  setAuthCookies(res, updated);
  res.json({ message: 'Informations mises à jour', user: publicUser(updated) });
}));

// RGPD — EXPORTER DONNÉES (art. 15 & 20) : uniquement les données du compte authentifié.
// Toutes les tables qui contiennent des données de l'utilisateur sont lues (les mêmes
// que celles purgées par DELETE /account). Tout ou rien : si une lecture échoue,
// l'export entier échoue (500) plutôt que de renvoyer un export incomplet.
router.get('/export', authenticate, asyncHandler(async (req, res) => {
  const { userId } = req.user;

  const [user, transactions, budgets, objectifs, profile, legacyProfile, reports, notifications] = await db.task((t) => Promise.all([
    t.oneOrNone('SELECT id, email, name, created_at, updated_at FROM users WHERE id = $1', [userId]),
    t.any('SELECT id, name, label, category, amount, date, created_at FROM transactions WHERE user_id = $1 ORDER BY date DESC', [userId]),
    t.any('SELECT id, category, "limit", created_at, updated_at FROM budgets WHERE user_id = $1', [userId]),
    t.any('SELECT id, name, icon, target, current_amount, deadline, created_at, updated_at FROM objectifs WHERE user_id = $1', [userId]),
    t.oneOrNone('SELECT * FROM user_profiles WHERE user_id = $1', [userId]),
    // Table "profiles" d'une version antérieure : plus alimentée, mais peut encore contenir des données.
    t.oneOrNone(
      `SELECT profil_type, revenu_mensuel, situation_familiale, objectifs_epargne, categories_prioritaires, dettes, created_at, updated_at
       FROM profiles WHERE user_id = $1`,
      [userId]
    ),
    t.any('SELECT id, title, description, type, data, created_at FROM reports WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
    t.any('SELECT id, type, category, percentage, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
  ]));

  if (!user) throw unauthorized('Compte introuvable');

  res.setHeader('Content-Disposition', `attachment; filename="mes-donnees-${new Date().toISOString().split('T')[0]}.json"`);
  res.json({
    exportDate: new Date().toISOString(),
    user,
    transactions,
    budgets,
    objectifs,
    profile: profile ? toProfileDto(profile) : null,
    legacyProfile,
    reports,
    notifications,
  });
}));

// RGPD — SUPPRIMER LE COMPTE (art. 17) : réauthentification par mot de passe.
// Toutes les données sont en PostgreSQL : une seule transaction, tout ou rien.
router.delete('/account', authenticate, validate(schemas.deleteAccount), asyncHandler(async (req, res) => {
  const { userId } = req.user;
  await checkCurrentPassword(userId, req.body.password);

  await db.tx(async (t) => {
    await t.none('DELETE FROM notifications WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM transactions WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM budgets WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM objectifs WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM user_profiles WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM profiles WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM reports WHERE user_id = $1', [userId]);
    await t.none('DELETE FROM users WHERE id = $1', [userId]);
  });

  clearAuthCookies(res);
  res.json({ message: 'Compte supprimé avec succès' });
}));

module.exports = router;
