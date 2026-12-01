// Contrats d'entrée de l'API, validés par Zod.
// Les champs inconnus (userId, user_id, role, id...) sont retirés silencieusement :
// le propriétaire d'une ressource vient toujours du jeton, jamais du client.
const { z } = require('zod');

// DECIMAL(10,2) : 8 chiffres avant la virgule au maximum.
const MAX_AMOUNT = 99999999.99;

const trimmed = (max) => z.string().trim().min(1, 'Champ requis').max(max, `${max} caractères maximum`);
const optionalText = (max) => z.string().trim().max(max, `${max} caractères maximum`).optional().nullable();

// Accepte un nombre ou une chaîne numérique ("12.50"), refuse NaN, Infinity, "", null.
const numeric = z.union([
  z.number(),
  z.string().trim().regex(/^-?\d+(\.\d+)?$/, 'Nombre invalide').transform(Number),
]).pipe(z.number({ error: 'Nombre invalide' }).finite('Nombre invalide'));

const money = numeric
  .refine((n) => Math.abs(n) <= MAX_AMOUNT, 'Montant trop élevé')
  .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, 'Deux décimales maximum');

const positiveMoney = money.refine((n) => n > 0, 'Le montant doit être strictement positif');

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Date invalide');

// "" ou null => pas de date
const optionalDate = z.union([isoDate, z.literal(''), z.null()]).optional()
  .transform((v) => (v ? v : null));

// Politique de mot de passe unique (inscription ET modification).
const PASSWORD_MESSAGE = 'Le mot de passe doit contenir au moins 8 caractères, une majuscule, une minuscule et un chiffre';
const password = z.string({ error: 'Champs requis' })
  .max(128, '128 caractères maximum')
  .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/, PASSWORD_MESSAGE);

const email = z.string({ error: 'Champs requis' }).trim().toLowerCase()
  .max(255).email('Adresse email invalide');

const idParam = z.object({ id: z.coerce.number().int().positive() });

const register = z.object({
  email,
  password,
  name: trimmed(100),
});

const login = z.object({
  email: z.string().trim().toLowerCase().min(1).max(255),
  password: z.string().min(1).max(128),
});

const updateMe = z.object({
  name: trimmed(100).optional(),
  email: email.optional(),
  password: password.optional(),
  currentPassword: z.string().max(128).optional(),
}).refine((b) => b.name || b.email || b.password, { message: 'Aucune modification fournie' })
  .refine((b) => !(b.email || b.password) || b.currentPassword, {
    message: 'Mot de passe actuel requis pour modifier l\'email ou le mot de passe',
    path: ['currentPassword'],
  });

const deleteAccount = z.object({
  password: z.string({ error: 'Mot de passe requis' }).min(1, 'Mot de passe requis').max(128),
});

// Règle métier : un montant négatif est une dépense, positif un revenu.
// Une transaction à 0 € n'a pas de sens et est refusée explicitement.
const transaction = z.object({
  name: trimmed(255),
  category: trimmed(100),
  amount: money.refine((n) => n !== 0, 'Le montant ne peut pas être nul'),
  date: optionalDate,
});

const budget = z.object({
  category: trimmed(100),
  limit: positiveMoney,
});

const objectif = z.object({
  name: trimmed(255),
  icon: z.string().trim().max(10).optional().nullable(),
  target: positiveMoney,
  current_amount: money.refine((n) => n >= 0, 'Le montant doit être positif ou nul').optional().nullable(),
  deadline: optionalDate,
});

const report = z.object({
  title: trimmed(255),
  description: optionalText(2000),
  type: z.enum(['monthly', 'yearly', 'custom']).optional().default('monthly'),
  data: z.record(z.string(), z.unknown()).optional().nullable(),
});

const shortList = z.array(z.string().trim().min(1).max(50)).max(20).optional().default([]);

// Le questionnaire envoie historiquement "revensuMensuels" (faute de frappe) :
// on accepte les deux orthographes et on n'en garde qu'une.
const profile = z.object({
  profileType: z.string().trim().max(50).optional().nullable(),
  situationFamiliale: z.string().trim().max(100).optional().nullable(),
  nbEnfants: z.coerce.number().int().min(0).max(20).optional().nullable(),
  revenusMensuels: z.string().trim().max(20).optional().nullable(),
  revensuMensuels: z.string().trim().max(20).optional().nullable(),
  dettes: shortList,
  objectifsEpargne: shortList,
  categoriesPrioritaires: shortList,
}).transform(({ revensuMensuels, ...rest }) => ({
  ...rest,
  revenusMensuels: rest.revenusMensuels ?? revensuMensuels ?? null,
}));

module.exports = {
  idParam,
  register,
  login,
  updateMe,
  deleteAccount,
  transaction,
  budget,
  objectif,
  report,
  profile,
  PASSWORD_MESSAGE,
};
