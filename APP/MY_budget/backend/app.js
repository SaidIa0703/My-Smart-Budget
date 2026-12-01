// Construction de l'application Express (sans démarrage du serveur),
// pour pouvoir la tester avec supertest.
// Ce fichier ne contient que la configuration : aucune logique métier, aucune route
// de ressource. Chaque ressource a un seul routeur, monté une seule fois.
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { ping } = require('./db');
const { HttpError } = require('./lib/errors');

const authRoutes = require('./routes/auth');
const profileRoutes = require('./routes/profile');
const transactionsRoutes = require('./routes/transactions');
const objectifsRoutes = require('./routes/objectifs');
const reportsRoutes = require('./routes/reports');
const budgetsRoutes = require('./routes/budgets');

const app = express();

// Derrière nginx, l'IP réelle du client est dans X-Forwarded-For.
// TRUST_PROXY=1 (un seul proxy) ; à n'activer que si le port de l'API
// n'est pas joignable directement depuis Internet.
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');
// L'API n'utilise pas de query strings complexes : le parseur natif de Node
// remplace "qs" (dépendance d'Express 4 avec des avis de sécurité ouverts).
app.set('query parser', 'simple');

// Identifiant de corrélation, renvoyé au client et présent dans les logs.
app.use((req, res, next) => {
  const incoming = req.get('X-Request-Id');
  req.id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.set('X-Request-Id', req.id);
  next();
});

app.use(helmet());

// CORS : seules les origines déclarées reçoivent les en-têtes autorisant les cookies.
app.use(cors({
  origin(origin, cb) {
    cb(null, !origin || config.allowedOrigins.includes(origin));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
}));

// Protection CSRF complémentaire à SameSite=Strict : une requête qui modifie des
// données et annonce une origine inconnue est refusée avant tout traitement.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('Origin');
  if (origin && !config.allowedOrigins.includes(origin.replace(/\/$/, ''))) {
    return res.status(403).json({ message: 'Origine non autorisée', requestId: req.id });
  }
  next();
});

// Santé : avant le rate limiting, pour ne pas bloquer les sondes.
// /health = le processus répond (liveness) ; /health/ready = la base répond aussi.
app.get('/health', (_req, res) => res.status(200).json({ status: 'OK' }));
app.get('/health/ready', async (_req, res) => {
  try {
    await ping();
    res.status(200).json({ status: 'OK' });
  } catch {
    res.status(503).json({ status: 'UNAVAILABLE' });
  }
});

app.use(rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.globalMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Trop de requêtes, réessayez dans 15 minutes' },
}));

app.use(cookieParser());
app.use(express.json({ limit: '10kb' }));

// Réponses de l'API = données personnelles et financières : jamais mises en cache
// (navigateur partagé, proxy). Ne s'applique pas aux sondes /health.
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/transactions', transactionsRoutes);
app.use('/api/budgets', budgetsRoutes);
app.use('/api/objectifs', objectifsRoutes);
app.use('/api/reports', reportsRoutes);

app.get('/', (_req, res) => {
  res.json({ message: 'Smart Budget API' });
});

// Route inconnue : JSON plutôt que la page HTML par défaut d'Express.
app.use((req, res) => {
  res.status(404).json({ message: 'Route introuvable', requestId: req.id });
});

// Gestionnaire d'erreurs unique : message générique côté client,
// détail technique (sans données de requête) uniquement dans les logs.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err instanceof HttpError) {
    const body = { message: err.message, requestId: req.id };
    if (err.details) body.errors = err.details;
    return res.status(err.status).json(body);
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Corps JSON invalide', requestId: req.id });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Requête trop volumineuse', requestId: req.id });
  }
  // Autres refus du parseur de corps (charset, encodage...) : 4xx générique.
  if (err.expose && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ message: 'Requête invalide', requestId: req.id });
  }
  // Clé étrangère violée : le seul identifiant de référence écrit par l'API est
  // user_id, issu du jeton. Cas d'un jeton d'accès encore valide (15 min max)
  // après la suppression du compte : la session n'est plus valable.
  if (err.code === '23503') {
    return res.status(401).json({ message: 'Session invalide', requestId: req.id });
  }
  // Une erreur = une ligne de log : les retours à la ligne issus de la requête
  // (chemin) ou du message d'erreur sont neutralisés (injection de fausses lignes).
  const logLine = `[${req.id}] ${req.method} ${req.path} → ${err.code || ''} ${err.message}`;
  console.error(logLine.replace(/\n|\r/g, '_'));
  res.status(500).json({ message: 'Erreur serveur', requestId: req.id });
});

module.exports = app;
