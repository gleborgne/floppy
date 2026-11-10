# Connecter un serveur MCP avec OAuth

[Guides](README.md) · [English](mcp-oauth.en.md)

Floppy peut utiliser les outils d'un serveur MCP distant avec ton compte, via OAuth dans le navigateur. Il faut une adresse MCP HTTP streamable et un client OAuth **déjà inscrit auprès de son fournisseur**. Ce parcours ne crée pas d'application chez le fournisseur et ne donne pas accès à une API qui n'a pas de serveur MCP.

## Préparer et connecter

1. Dans les réglages du fournisseur, inscris ton client et autorise le retour `http://localhost:8751/oauth/callback`. Tu peux choisir un autre port libre ou `127.0.0.1` ; conserve le chemin `/oauth/callback`. L'adresse doit être identique dans Floppy et chez le fournisseur. Un fournisseur qui impose un retour HTTPS distant ne peut pas utiliser ce parcours local.
2. Dans **Réglages → Connecteurs → Ajouter un connecteur → Serveur MCP distant**, renseigne son nom et son adresse MCP. Choisis **OAuth (navigateur)**.
3. Saisis l'**Identifiant client OAuth**, son **Secret client OAuth** seulement si le fournisseur l'exige, puis les **Autorisations OAuth** (scopes) documentées pour les outils voulus. Une liste vide reprend les autorisations annoncées par le serveur. Le secret est rangé au coffre de mots de passe du système ; aucun secret ni jeton ne doit être collé dans `floppy.yml`, les en-têtes ou une note.
4. Enregistre. Le message « connexion nécessaire » est normal. Ouvre la page du connecteur et clique **Se connecter**. Termine le consentement dans le navigateur dans les cinq minutes ; reviens ensuite aux réglages pour vérifier « connecté » et choisir les outils donnés au cerveau.

Fermer l'onglet du navigateur ne termine pas immédiatement l'attente : **Se déconnecter** l'annule. Les boutons de connexion ne s'utilisent pas à la voix. Le bouton Tester du formulaire te demande d'enregistrer puis d'utiliser Se connecter.

## Exemple de configuration publique

Sous `config.servers` de l'entrée `tools` dans `floppy.yml` :

```yaml
contoso:
  label: Contoso
  url: https://mcp.contoso.example/mcp
  cloud: true
  auth:
    type: oauth
    clientId: registered-client-id
    redirectUrl: http://localhost:8751/oauth/callback
    scopes: [files.read]
```

`redirectUrl` et `scopes` sont facultatifs ; les valeurs ci-dessus illustrent le format, pas un fournisseur réel. Un secret client éventuel se renseigne ensuite dans le formulaire du connecteur. Sans `auth`, aucune authentification n'est ajoutée ; **Jeton** et **Azure CLI** conservent leur fonctionnement.

## Slack

L'adresse MCP officielle est `https://mcp.slack.com/mcp`. Utilise le client ID de ton application Slack autorisée pour MCP ; la documentation Slack décrit aussi ses restrictions d'application et d'approbation. Fournis le secret si ce type de client le demande. Pour un client de bureau public, Slack documente l'activation PKCE et les retours `localhost` ; vérifie ces conditions avant de modifier ton application. Choisis les scopes utilisateur nécessaires aux outils, par exemple `search:read.public` pour la recherche publique et `channels:history` pour lire les messages des canaux correspondants. Il n'y a pas de scopes de bot implicites.

Sources : [Serveur MCP Slack](https://docs.slack.dev/ai/slack-mcp-server/), [PKCE et retours locaux Slack](https://docs.slack.dev/authentication/using-pkce/). Les endpoints OAuth sont découverts par Floppy ; ne les saisis pas à la place de l'adresse MCP.

## Google

Pars de la documentation du **serveur MCP Google précis** que tu veux utiliser : son adresse, les scopes et les permissions IAM varient selon le service. Inscris un client OAuth adapté au retour local autorisé et configure son client ID et son secret éventuel dans Floppy. Ce parcours prend en charge les clients préenregistrés ; il ne dépend pas d'une inscription dynamique. Il ne crée aucun connecteur Gmail, Agenda ou Drive, et un consentement OAuth ne remplace pas les rôles IAM nécessaires au serveur.

Source : [Authentification des serveurs MCP Google et Google Cloud](https://docs.cloud.google.com/mcp/authenticate-mcp). Seuls les serveurs qui publient une découverte OAuth compatible avec le code d'autorisation et PKCE S256 peuvent utiliser ce mode ; si le service impose un autre mécanisme, suis sa documentation et utilise le mode Jeton quand c'est applicable.

## Reconnexion et dépannage

Les jetons restent au trousseau et se renouvellent automatiquement lorsque le serveur le permet. Un redémarrage réutilise la session sans ouvrir le navigateur. Un refus OAuth définitif (jeton révoqué, client invalide…), une expiration sans jeton de renouvellement ou une révocation demande un nouveau clic sur Se connecter. Un changement d'adresse, de client, de secret, de scopes ou de retour invalide l'ancienne session.

Une panne réseau, un délai dépassé, une limitation de débit ou une indisponibilité temporaire du fournisseur conserve la session. Réessaie ta demande : Floppy retente le renouvellement avec le même jeton, sans ouvrir le navigateur et avec un délai de 30 secondes par échange. Si cette panne a empêché la connexion MCP au démarrage, éteins puis rallume le connecteur pour réessayer avec la session conservée. Aucun renouvellement n'est répété en boucle sur un même appel.

**Se déconnecter** efface les jetons locaux, retire les outils et annule les échanges en cours. Il garde le client ID et son secret pour une prochaine connexion. Pour retirer l'autorisation chez le fournisseur, utilise aussi les réglages de ton compte ; supprimer le connecteur efface son secret local. Éteindre un connecteur annule l'attente et ferme les connexions en gardant une session déjà acquise.

Si le port local est occupé, choisis un autre port et mets à jour le retour chez le fournisseur. Si le retour est invalide, reprends la connexion depuis les réglages. Si les métadonnées sont absentes ou incompatibles, vérifie l'adresse MCP et les modes supportés par le fournisseur : Floppy ne devine pas ses endpoints. Le démarrage et les appels d'outils n'ouvrent jamais de navigateur.

Validation de cette fonctionnalité : fournisseurs et outils simulés, sans connexion à de vrais comptes Google ou Slack.
