// Conversion entre le format du questionnaire (camelCase, listes) et la table
// user_profiles (snake_case, listes stockées en JSON dans des colonnes TEXT).

const splitList = (text) => text.split(',').map((s) => s.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);

const parseList = (value) => {
  if (!value) return [];
  const text = String(value).trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (Array.isArray(parsed)) return parsed;
  // Anciennes lignes écrites par la première version de la route : pg-promise
  // convertissait le tableau JS en littéral de tableau PostgreSQL, {a,"b c"}.
  if (text.startsWith('{') && text.endsWith('}')) return splitList(text.slice(1, -1));
  if (parsed !== undefined && parsed !== null && typeof parsed !== 'object') return [String(parsed)];
  // Anciennes lignes : texte libre éventuellement séparé par des virgules.
  return splitList(text);
};

const toProfileDto = (row) => ({
  profileType: row.profile_type ?? null,
  situationFamiliale: row.situation_familiale ?? null,
  nbEnfants: row.nb_enfants ?? 0,
  revenusMensuels: row.revenus_tranche ?? (row.revenus_mensuels != null ? String(row.revenus_mensuels) : null),
  dettes: parseList(row.dettes),
  objectifsEpargne: parseList(row.objectifs_epargne),
  categoriesPrioritaires: parseList(row.categories_prioritaires),
  createdAt: row.created_at ?? null,
});

const toProfileRow = (dto) => ({
  profile_type: dto.profileType ?? null,
  situation_familiale: dto.situationFamiliale ?? null,
  nb_enfants: dto.nbEnfants ?? null,
  revenus_tranche: dto.revenusMensuels ?? null,
  dettes: JSON.stringify(dto.dettes ?? []),
  objectifs_epargne: JSON.stringify(dto.objectifsEpargne ?? []),
  categories_prioritaires: JSON.stringify(dto.categoriesPrioritaires ?? []),
});

module.exports = { toProfileDto, toProfileRow, parseList };
