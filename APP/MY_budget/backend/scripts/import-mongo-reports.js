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
require('dotenv').config();
const fs = require('node:fs');
const { db, close } = require('../db');
const { parseExport, importReports } = require('../lib/legacyReports');

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const file = args.find((a) => a === '-' || !a.startsWith('-'));
  if (!file) {
    console.error('Usage : node scripts/import-mongo-reports.js <export.json | -> [--apply]');
    return 2;
  }

  const column = await db.oneOrNone(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'reports' AND column_name = 'legacy_mongo_id'"
  );
  if (!column) {
    console.error('Colonne reports.legacy_mongo_id absente : démarrer d\'abord la nouvelle version du backend (migrations).');
    return 1;
  }

  const docs = parseExport(fs.readFileSync(file === '-' ? 0 : file, 'utf8'));
  const summary = await importReports(db, docs, { apply });

  console.log(apply ? 'MODE IMPORT' : 'MODE SIMULATION (ajouter --apply pour écrire)');
  console.log(`Documents lus            : ${summary.total}`);
  console.log(`Importables              : ${summary.importable}`);
  console.log(`Déjà importés            : ${summary.alreadyImported}`);
  console.log(`À insérer                : ${summary.toInsert}`);
  console.log(`Insérés                  : ${summary.inserted}`);
  console.log(`Ignorés                  : ${summary.skipped.length}`);
  for (const s of summary.skipped) console.log(`  - ${s.legacyId ?? '(sans id)'} : ${s.reason}`);
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((err) => {
    console.error('Échec de l\'import :', err.code || err.message);
    process.exitCode = 1;
  })
  .finally(() => close());
