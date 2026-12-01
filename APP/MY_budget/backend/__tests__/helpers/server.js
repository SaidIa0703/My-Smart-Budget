// Serveur HTTP de test lié explicitement à 127.0.0.1.
//
// Avec request(app), supertest écoute sur "::" (toutes interfaces, double pile) sur un
// port éphémère, puis se connecte à 127.0.0.1. Sur macOS, si un autre processus écoute
// déjà sur 127.0.0.1 au même port (PostgreSQL de test, éditeur, JVM...), la connexion
// lui est livrée : "Parse Error: Expected HTTP/" ou requête bloquée indéfiniment.
// Lier le serveur à 127.0.0.1 rend ce conflit impossible (le port serait refusé).
const http = require('node:http');

const listenLocal = (app) => new Promise((resolve, reject) => {
  const server = http.createServer(app);
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server));
});

const closeServer = (server) => new Promise((resolve) => server.close(() => resolve()));

// À appeler au niveau du fichier de test : le serveur écoute avant le premier test
// et se ferme après le dernier. Le résultat s'utilise comme app : request(server).
function startServer(app) {
  const server = http.createServer(app);
  beforeAll((done) => { server.listen(0, '127.0.0.1', done); });
  afterAll(() => closeServer(server));
  return server;
}

module.exports = { startServer, listenLocal, closeServer };
