// Point d'entrée : charge la configuration (échec immédiat si un secret manque),
// attend PostgreSQL, applique les migrations idempotentes, puis écoute.
// Le serveur n'écoute pas tant que la base n'est pas opérationnelle.

// En développement, lit backend/.env (voir .env.example). Sans effet en Docker :
// le fichier est exclu de l'image et les variables viennent de docker-compose.
// Ne remplace jamais une variable déjà définie dans l'environnement.
require('dotenv').config({ quiet: true });

let config;
try {
  config = require('./config');
} catch (err) {
  // Message explicite (nom de la variable), jamais sa valeur.
  console.error(`❌ ${err.message}`);
  process.exit(1);
}
const { waitForDatabase, runMigrations, close } = require('./db');
const app = require('./app');

process.on('unhandledRejection', (reason) => {
  console.error('Promesse rejetée non gérée :', reason instanceof Error ? reason.message : reason);
  process.exit(1);
});

async function start() {
  try {
    await waitForDatabase();
    await runMigrations();
    console.log('✅ PostgreSQL connecté, schéma à jour');
  } catch (err) {
    console.error('❌ Démarrage impossible : base indisponible ou migration en échec', err.code || err.message);
    process.exit(1);
  }

  const server = app.listen(config.port, () => {
    console.log(`🚀 Serveur lancé sur le port ${config.port}`);
  });
  server.on('error', (err) => {
    console.error('❌ Écoute impossible sur le port', config.port, err.code || err.message);
    process.exit(1);
  });

  const shutdown = (signal) => {
    console.log(`${signal} reçu, arrêt propre…`);
    server.close(() => {
      void Promise.resolve(close()).catch(() => {}).finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('❌ Erreur au démarrage', err.message);
  process.exit(1);
});
