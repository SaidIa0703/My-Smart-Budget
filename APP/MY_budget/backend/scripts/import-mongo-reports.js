#!/usr/bin/env node
// Reprise unique des rapports MongoDB vers PostgreSQL. Procédure complète : MIGRATION-MONGO.md
//
//   node scripts/import-mongo-reports.js <export.json>           simulation (aucune écriture)
//   node scripts/import-mongo-reports.js <export.json> --apply   import réel, rejouable
//   ... | node scripts/import-mongo-reports.js - [--apply]       export lu sur l'entrée standard
//                                                                (aucune copie dans le conteneur)
//
// N'affiche que des compteurs, des identifiants Mongo et des motifs de rejet :
// jamais le contenu des rapports.
const fs = require('node:fs');
const { parseExport, importReports } = require('../lib/legacyReports');

// Dépendances injectées (base, lecture, sortie) : testable sans base ni fichier
// réel (__tests__/importScript.test.js). Renvoie le code de sortie.
async function run(args, { db, readFile = (f) => fs.readFileSync(f, 'utf8'), log = console.log, error = console.error }) {
  const apply = args.includes('--apply');
  const file = args.find((a) => a === '-' || !a.startsWith('-'));
  if (!file) {
    error('Usage : node scripts/import-mongo-reports.js <export.json | -> [--apply]');
    return 2;
  }

  const column = await db.oneOrNone(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'reports' AND column_name = 'legacy_mongo_id'"
  );
  if (!column) {
    error('Colonne reports.legacy_mongo_id absente : démarrer d\'abord la nouvelle version du backend (migrations).');
    return 1;
  }

  const docs = parseExport(readFile(file === '-' ? 0 : file));
  const summary = await importReports(db, docs, { apply });

  log(apply ? 'MODE IMPORT' : 'MODE SIMULATION (ajouter --apply pour écrire)');
  log(`Documents lus            : ${summary.total}`);
  log(`Importables              : ${summary.importable}`);
  log(`Déjà importés            : ${summary.alreadyImported}`);
  log(`À insérer                : ${summary.toInsert}`);
  log(`Insérés                  : ${summary.inserted}`);
  log(`Ignorés                  : ${summary.skipped.length}`);
  for (const s of summary.skipped) log(`  - ${s.legacyId ?? '(sans id)'} : ${s.reason}`);
  return 0;
}

/* istanbul ignore next -- lancement en ligne de commande, exercé lors de la reprise */
if (require.main?.filename === __filename) {
  require('dotenv').config({ quiet: true });
  const { db, close } = require('../db');
  run(process.argv.slice(2), { db })
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error('Échec de l\'import :', err.code || err.message);
      process.exitCode = 1;
    })
    .finally(() => close());
}

module.exports = { run };
