const fs = require('node:fs');
const path = require('node:path');
const pgPromise = require('pg-promise');
const config = require('./config');

const pgp = pgPromise({
  // Ne journalise que le code et le message : jamais les paramètres (données utilisateur).
  error(err, e) {
    if (e.cn) console.error('❌ PostgreSQL : connexion impossible', err.code || err.message);
  },
});

// Les DECIMAL sont renvoyés en chaîne par pg : on conserve ce comportement
// (le frontend fait déjà parseFloat), pour ne pas introduire d'arrondi flottant.
//
// Les colonnes DATE (OID 1082) sont renvoyées telles quelles ("AAAA-MM-JJ").
// Par défaut, pg les convertit en Date JavaScript à minuit dans le fuseau du
// serveur : hors UTC, la sérialisation JSON recule d'un jour
// ("2026-12-01" devient "2026-11-30T23:00:00.000Z").
const DATE_OID = 1082;
pgp.pg.types.setTypeParser(DATE_OID, (value) => value);

const db = pgp(config.db);

// Vérifie la connexion ; rejette si la base est indisponible.
const ping = () => db.one('SELECT 1 AS ok');

// Migrations idempotentes : init.sql ne contient que des CREATE ... IF NOT EXISTS
// et des ALTER ... ADD COLUMN IF NOT EXISTS. Aucune suppression ni réinitialisation.
// Indispensable car le script d'initialisation de l'image postgres ne s'exécute
// que sur un volume vide : une base existante ne recevrait jamais les nouvelles colonnes.
const runMigrations = async () => {
  const sql = fs.readFileSync(path.join(__dirname, 'init.sql'), 'utf8');
  await db.none(sql);
};

// Attend la base au démarrage (le conteneur postgres peut être plus lent).
const waitForDatabase = async ({ retries = 10, delayMs = 3000 } = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await ping();
      return;
    } catch (err) {
      if (attempt >= retries) throw err;
      console.warn(`PostgreSQL indisponible (tentative ${attempt}/${retries}), nouvel essai dans ${delayMs} ms`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
};

const close = () => pgp.end();

module.exports = { db, ping, runMigrations, waitForDatabase, close };
