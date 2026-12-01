// Point d'entrée : charge la configuration (échec immédiat si un secret manque),
// attend PostgreSQL, applique les migrations idempotentes, puis écoute.
// Le serveur n'écoute pas tant que la base n'est pas opérationnelle.

// En développement, lit backend/.env (voir .env.example). Sans effet en Docker :
// le fichier est exclu de l'image et les variables viennent de docker-compose.
// Ne remplace jamais une variable déjà définie dans l'environnement.
require('dotenv').config({ quiet: true });

// Charge la configuration ; en cas d'erreur : message explicite (nom de la variable,
// jamais sa valeur) puis arrêt.
function loadConfig(exit = process.exit) {
  try {
    return require('./config');
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return exit(1);
  }
}

// Dépendances injectées (base, application, sortie, signaux) : le démarrage est
// testable sans base de données ni signal réel (__tests__/index.test.js).
async function start({ config, db, app, exit = process.exit, onProcess = (event, fn) => process.on(event, fn) }) {
  onProcess('unhandledRejection', (reason) => {
    console.error('Promesse rejetée non gérée :', reason instanceof Error ? reason.message : reason);
    exit(1);
  });

  try {
    await db.waitForDatabase();
  } catch (err) {
    // Code seulement : le message d'une erreur de connexion contient l'adresse de la base.
    console.error('❌ Démarrage impossible : base indisponible', err.code || 'erreur de connexion');
    return exit(1);
  }
  try {
    await db.runMigrations();
    console.log('✅ PostgreSQL connecté, schéma à jour');
  } catch (err) {
    // Le message d'une erreur de schéma (ex. column "x" does not exist) ne contient
    // aucune donnée utilisateur et indique quoi corriger.
    console.error('❌ Démarrage impossible : migration en échec', err.code || '', String(err.message).replace(/[\r\n]/g, " "));
    return exit(1);
  }

  const server = app.listen(config.port, () => {
    console.log(`🚀 Serveur lancé sur le port ${config.port}`);
  });
  server.on('error', (err) => {
    console.error('❌ Écoute impossible sur le port', config.port, err.code || err.message);
    exit(1);
  });

  const shutdown = (signal) => {
    console.log(`${signal} reçu, arrêt propre…`);
    server.close(() => {
      void Promise.resolve(db.close()).catch(() => {}).finally(() => exit(0));
    });
    setTimeout(() => exit(1), 10000).unref();
  };
  onProcess('SIGTERM', () => shutdown('SIGTERM'));
  onProcess('SIGINT', () => shutdown('SIGINT'));
  return server;
}

/* istanbul ignore next -- lancement réel (node index.js), vérifié par le HEALTHCHECK Docker */
if (require.main?.filename === __filename) {
  const config = loadConfig();
  start({ config, db: require('./db'), app: require('./app') }).catch((err) => {
    console.error('❌ Erreur au démarrage', err.message);
    process.exit(1);
  });
}

module.exports = { loadConfig, start };
