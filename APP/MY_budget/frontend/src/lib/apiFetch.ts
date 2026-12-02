// Requêtes vers l'API avec les cookies de session.
//
// Sur un 401, une seule tentative de renouvellement (POST /auth/refresh) est faite,
// partagée entre les requêtes simultanées, puis la requête est rejouée.
// - Renouvellement réussi : la session est valide. Un 401 rejoué est une vraie
//   réponse métier (ex. « mot de passe actuel incorrect ») et est renvoyé tel quel.
// - Renouvellement refusé : la session a expiré ou a été révoquée (déconnexion,
//   changement de mot de passe, secret changé côté serveur). onSessionExpired est
//   appelé pour renvoyer vers la connexion, au lieu d'afficher des listes vides.
export function createApiFetch(
  api: string | undefined,
  onSessionExpired: () => void,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
) {
  let refreshing: Promise<boolean> | null = null;

  return async (url: string, init: RequestInit = {}): Promise<Response> => {
    const opts: RequestInit = { ...init, credentials: 'include' };
    const res = await fetchImpl(url, opts);
    if (res.status !== 401) return res;

    refreshing ??= fetchImpl(`${api}/auth/refresh`, { method: 'POST', credentials: 'include' })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => { refreshing = null; });

    if (await refreshing) return fetchImpl(url, opts);
    onSessionExpired();
    return res;
  };
}
