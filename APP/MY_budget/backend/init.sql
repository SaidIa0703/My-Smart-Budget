CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255),
  email VARCHAR(255) UNIQUE,
  password VARCHAR(255),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS password VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(50) DEFAULT 'user';
-- Version des refresh tokens : incrémentée à la déconnexion et au changement de mot de passe.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS profiles (
  id SERIAL PRIMARY KEY,
  user_id INT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  profil_type VARCHAR(50),
  revenu_mensuel DECIMAL(10,2),
  situation_familiale VARCHAR(100),
  objectifs_epargne TEXT,
  categories_prioritaires TEXT,
  dettes TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS profil_type VARCHAR(50);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS revenu_mensuel DECIMAL(10,2);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS situation_familiale VARCHAR(100);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS objectifs_epargne TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS categories_prioritaires TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS dettes TEXT;

-- Table user_profiles pour compatibilité avec l'ancienne route /api/profile
CREATE TABLE IF NOT EXISTS user_profiles (
  id SERIAL PRIMARY KEY,
  user_id INT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  profile_type VARCHAR(50),
  revenus_mensuels DECIMAL(10,2),
  situation_familiale VARCHAR(100),
  objectifs_epargne TEXT,
  categories_prioritaires TEXT,
  created_at TIMESTAMP DEFAULT NOW()
);
-- Le questionnaire envoie une tranche ("500-1500") et des listes :
-- revenus_mensuels (DECIMAL) ne pouvait pas les stocker. Colonnes ajoutées sans
-- toucher aux existantes ; les listes sont stockées en JSON dans des colonnes TEXT.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS revenus_tranche VARCHAR(20);
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS nb_enfants INT;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS dettes TEXT;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();

CREATE TABLE IF NOT EXISTS budgets (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  category VARCHAR(255) NOT NULL,
  "limit" DECIMAL(10,2) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE budgets ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();

CREATE TABLE IF NOT EXISTS transactions (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  budget_id INT REFERENCES budgets(id) ON DELETE SET NULL,
  name VARCHAR(255),
  label VARCHAR(255),
  category VARCHAR(255),
  amount DECIMAL(10,2) NOT NULL,
  date DATE DEFAULT CURRENT_DATE,
  created_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS name VARCHAR(255);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS category VARCHAR(255);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS date DATE DEFAULT CURRENT_DATE;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS budget_id INT REFERENCES budgets(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS objectifs (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  icon VARCHAR(10) DEFAULT '🎯',
  target DECIMAL(10,2) NOT NULL,
  current_amount DECIMAL(10,2) DEFAULT 0,
  deadline DATE,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS icon VARCHAR(10) DEFAULT '🎯';

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  budget_id INT REFERENCES budgets(id) ON DELETE CASCADE,
  type VARCHAR(10) NOT NULL CHECK (type IN ('70', '90', '100')),
  category VARCHAR(255),
  percentage DECIMAL(5,2),
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  type VARCHAR(20) NOT NULL DEFAULT 'monthly' CHECK (type IN ('monthly', 'yearly', 'custom')),
  data JSONB,
  created_at TIMESTAMP DEFAULT NOW()
);
-- Identifiant d'origine des rapports repris de MongoDB (scripts/import-mongo-reports.js) :
-- rend l'import rejouable sans doublon. NULL pour les rapports créés ici.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS legacy_mongo_id VARCHAR(24);
CREATE UNIQUE INDEX IF NOT EXISTS reports_legacy_mongo_id_key ON reports(legacy_mongo_id);

-- ─── Garantie des colonnes utilisées par le code ──────────────────────────────
-- La base de production a été créée par des versions successives de ce schéma :
-- certaines colonnes peuvent manquer (constaté au déploiement : erreur 42703).
-- Chaque colonne lue ou écrite par l'API est ajoutée si elle est absente.
-- Colonnes ajoutées sans NOT NULL : aucune ligne existante ne peut faire échouer
-- la migration. Rien n'est supprimé ni converti.
ALTER TABLE users ADD COLUMN IF NOT EXISTS name VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();

ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS profile_type VARCHAR(50);
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS revenus_mensuels DECIMAL(10,2);
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS situation_familiale VARCHAR(100);
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS objectifs_epargne TEXT;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS categories_prioritaires TEXT;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

ALTER TABLE budgets ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE budgets ADD COLUMN IF NOT EXISTS category VARCHAR(255);
ALTER TABLE budgets ADD COLUMN IF NOT EXISTS "limit" DECIMAL(10,2);
ALTER TABLE budgets ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS label VARCHAR(255);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS amount DECIMAL(10,2);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS name VARCHAR(255);
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS target DECIMAL(10,2);
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS current_amount DECIMAL(10,2) DEFAULT 0;
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS deadline DATE;
ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS budget_id INT REFERENCES budgets(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS type VARCHAR(10);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS category VARCHAR(255);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS percentage DECIMAL(5,2);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

ALTER TABLE reports ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS title VARCHAR(255);
ALTER TABLE reports ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS type VARCHAR(20) DEFAULT 'monthly';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS data JSONB;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

-- Contrat unique : le libellé d'une transaction est "name". L'ancienne route
-- POST /api/transactions écrivait "label" : on recopie ces libellés dans "name"
-- (non destructif, "label" est conservé ; sans effet une fois fait).
UPDATE transactions SET name = label WHERE name IS NULL AND label IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
-- Index composite : la plupart des requêtes filtrent par utilisateur puis par période.
CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON transactions(user_id, date);
CREATE INDEX IF NOT EXISTS idx_budgets_user_id ON budgets(user_id);
CREATE INDEX IF NOT EXISTS idx_objectifs_user_id ON objectifs(user_id);
CREATE INDEX IF NOT EXISTS idx_profiles_user_id ON profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_reports_user_id ON reports(user_id);
