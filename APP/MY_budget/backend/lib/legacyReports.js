// Reprise des rapports de l'ancienne collection MongoDB "reports" vers la table
// PostgreSQL "reports". Entrée : fichier produit par mongoexport (tableau JSON avec
// --jsonArray, ou un document JSON par ligne). Aucune connexion à MongoDB.
//
// Règles :
// - le propriétaire Mongo (userId, chaîne) devient user_id (entier) ;
// - un rapport dont le compte n'existe plus n'est PAS importé (donnée orpheline
//   d'un compte supprimé : elle disparaîtra avec le volume MongoDB) ;
// - legacy_mongo_id (index unique) rend l'import rejouable sans doublon.

const TYPES = new Set(['monthly', 'yearly', 'custom']);
const MAX_INT = 2147483647;
const NUMBER_KEYS = new Set(['$numberLong', '$numberInt', '$numberDouble', '$numberDecimal']);

// MongoDB Extended JSON (mode relaxed ou canonical) -> valeurs JavaScript simples.
function fromExtendedJson(value) {
  if (Array.isArray(value)) return value.map(fromExtendedJson);
  if (value === null || typeof value !== 'object') return value;

  const keys = Object.keys(value);
  if (keys.length === 1) {
    const [key] = keys;
    const inner = value[key];
    if (key === '$oid') return String(inner);
    if (NUMBER_KEYS.has(key)) return Number(inner);
    if (key === '$date') {
      const raw = inner !== null && typeof inner === 'object' ? Number(inner.$numberLong) : inner;
      return new Date(raw).toISOString(); // RangeError si la date est invalide
    }
  }
  return Object.fromEntries(keys.map((k) => [k, fromExtendedJson(value[k])]));
}

function parseExport(text) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const raw = trimmed.startsWith('[')
    ? JSON.parse(trimmed)
    : trimmed.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  return raw.map(fromExtendedJson);
}

// Document Mongo -> ligne PostgreSQL, ou motif de rejet (sans donnée personnelle).
function toReportRow(doc) {
  const legacyId = typeof doc._id === 'string' ? doc._id : '';
  if (!/^[a-f0-9]{24}$/i.test(legacyId)) return { ok: false, legacyId: null, reason: 'identifiant Mongo invalide' };

  const owner = String(doc.userId ?? '').trim();
  if (!/^\d+$/.test(owner) || Number(owner) < 1 || Number(owner) > MAX_INT) {
    return { ok: false, legacyId, reason: 'userId non numérique' };
  }

  const title = typeof doc.title === 'string' ? doc.title.trim() : '';
  if (!title || title.length > 255) return { ok: false, legacyId, reason: 'titre absent ou trop long' };

  if (doc.description != null && (typeof doc.description !== 'string' || doc.description.length > 2000)) {
    return { ok: false, legacyId, reason: 'description invalide' };
  }

  const created = doc.createdAt ? new Date(doc.createdAt) : null;

  return {
    ok: true,
    legacyId,
    row: {
      legacy_mongo_id: legacyId.toLowerCase(),
      user_id: Number(owner),
      title,
      description: doc.description ?? null,
      type: TYPES.has(doc.type) ? doc.type : 'monthly',
      data: doc.data === undefined ? null : doc.data,
      created_at: created && !Number.isNaN(created.getTime()) ? created.toISOString() : null,
    },
  };
}

async function importReports(db, docs, { apply = false } = {}) {
  const skipped = [];
  const candidates = [];
  for (const doc of docs) {
    const result = toReportRow(doc);
    if (result.ok) candidates.push(result.row);
    else skipped.push({ legacyId: result.legacyId, reason: result.reason });
  }

  const userIds = [...new Set(candidates.map((r) => r.user_id))];
  const existingUsers = new Set(userIds.length
    ? (await db.any('SELECT id FROM users WHERE id IN ($1:csv)', [userIds])).map((u) => u.id)
    : []);

  const rows = [];
  for (const row of candidates) {
    if (existingUsers.has(row.user_id)) rows.push(row);
    else skipped.push({ legacyId: row.legacy_mongo_id, reason: 'compte inexistant (supprimé) : non importé' });
  }

  const ids = rows.map((r) => r.legacy_mongo_id);
  const already = new Set(ids.length
    ? (await db.any('SELECT legacy_mongo_id FROM reports WHERE legacy_mongo_id IN ($1:csv)', [ids])).map((r) => r.legacy_mongo_id)
    : []);
  const toInsert = rows.filter((r) => !already.has(r.legacy_mongo_id));

  let inserted = 0;
  if (apply && toInsert.length) {
    await db.tx(async (t) => {
      for (const r of toInsert) {
        const res = await t.result(
          `INSERT INTO reports (user_id, title, description, type, data, created_at, legacy_mongo_id)
           VALUES ($1, $2, $3, $4, $5:json, COALESCE($6::timestamp, NOW()), $7)
           ON CONFLICT (legacy_mongo_id) DO NOTHING`,
          [r.user_id, r.title, r.description, r.type, r.data, r.created_at, r.legacy_mongo_id]
        );
        inserted += res.rowCount;
      }
    });
  }

  return {
    total: docs.length,
    importable: rows.length,
    alreadyImported: already.size,
    toInsert: toInsert.length,
    inserted,
    skipped,
  };
}

module.exports = { fromExtendedJson, parseExport, toReportRow, importReports };
