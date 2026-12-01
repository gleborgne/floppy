# Veille (implémenté)

[← Retour à la spec](README.md)

État : **fait** le 6 novembre 2026. Code : `assistant\plugins\watch\digest` (identifiant du plugin : `watch`, tâche `daily`). S'appuie sur les [tâches](taches.md), les [documents](documents.md), et les services `search` et `completion`.

## L'idée

Tu donnes des **centres d'intérêt** (Réglages → Veille) : un nom, ce qui t'intéresse, des flux RSS, des recherches web. Chaque matin (7 h 30 par défaut), Floppy lit les nouveaux articles, les **trie avec un modèle** selon tes goûts, et prépare un **digest Markdown** : des articles numérotés regroupés par sujet, avec un résumé et un lien. Chaque sujet commence directement par ses articles, sans synthèse générale.

Tu affines **à la voix** : « le 3 ne m'intéresse pas », « plus d'articles sur llama.cpp », « plus jamais de crypto ». Le tri suivant en tient compte.

## Un passage

Plusieurs idées viennent de la skill « last30days » (recherche sur les 30 derniers jours) : lire aussi ce que disent les **communautés** (Hacker News, Reddit), compter leurs **votes et commentaires**, fusionner la **même histoire** vue à plusieurs endroits, et préférer « rien de solide » au bruit.

```mermaid
flowchart TB
  C["1. Collecte<br/>flux RSS / Atom + recherches (slot watch.search)<br/>+ toutes les communautés (service discussions)"] --> P
  P["2. Pré-tri en code<br/>déjà vus · trop vieux · mots bannis · même histoire fusionnée · plafond 60"] --> D
  D["3. Datation<br/>date dans l'adresse ou dans la page ; périmé ou toujours sans date (hors flux) : écarté"] --> L
  L["4. Note du modèle par lots de 20<br/>(slot watch.triage) : note 0-10 + résumé"] --> S
  S["5. Garder note ≥ 6 ; classer par note + engouement + fraîcheur + sources ; les 8 premiers par sujet"] --> M
  M["6. Document assemblé en code<br/>numéros uniques"] --> R["Résultat de la tâche<br/>le noyau annonce et montre le document"]
```

- **Pré-tri en code** (avant de payer le modèle) : une adresse déjà vue (sans traqueurs `utm_*`, sans ancre) est retirée ; un article publié avant le dernier passage (moins 1 jour) aussi ; un mot banni dans le titre ou l'extrait aussi. La **même histoire** (même adresse, ou deux titres presque identiques) devient un seul article qui garde les autres endroits (`also`, avec leurs votes) : « aussi : [Hacker News](…), [r/LocalLLaMA](…) ».
- **Jamais de vieux machins.** On ne remonte jamais plus loin que `maxAgeDays` (30 jours par défaut), même si la veille était coupée depuis 3 mois. Un résultat sans date (souvent une recherche web : guide, vieille page) est **daté** : d'abord par son adresse (`/2026/11/30/` ; `/2023/04/` suffit à l'écarter), puis par la page elle-même (balises de publication : `article:published_time`, `datePublished`, Dublin Core ; jamais la date de mise à jour). Au plus 25 pages lues, 8 s chacune. Ce qui reste **sans date est écarté**, sauf s'il vient d'un flux (un flux est chronologique). La Recherche Claude reçoit la consigne « seulement des pages publiées depuis le … » et écarte une page datée d'avant ; SearXNG reçoit `time_range`.
- **Le modèle** reçoit, pour chaque sujet : la date du jour, ta description, ce que tu aimes, ce que tu évites, et les 20 derniers articles que tu as notés. Il note bas (< 3) un contenu périmé (événement passé, ancienne version, vieux guide remis en ligne). Chaque article lui arrive avec sa date (ou « date inconnue »), ses votes et le nombre de sources, entre balises `<untrusted_content>` : il n'obéit à aucune consigne écrite dedans.
- **Classement** (`rank.ts`) : la note du modèle décide du seuil ; puis l'ordre suit note + engouement (0 à 2 points : votes et commentaires ÷ √(âge en jours + 1), ×1,5 la première semaine) + fraîcheur (1 point aujourd'hui, 0 à 7 jours) + sources multiples (0,5 par endroit de plus, 2 au plus).
- Le **document** est assemblé en code, pas par le modèle : les numéros et les liens sont donc toujours justes.
- Chaque article affiche **Publié le 5 novembre 2026** (ou l'équivalent anglais), à côté de la source et de la note, puis, s'il y en a, « ▲ 320 · 95 commentaires · aussi : [discussion](…) ». Sans date valide : **Date de publication indisponible** (seulement possible pour un flux). Une date de mise à jour Atom ne remplace pas la date de publication ; aucune date n'est inventée.

## Communautés (Hacker News, Reddit)

Deux plugins de la famille `watch` offrent le service `discussions` : `hackernews` (API publique d'Algolia, `hn.algolia.com`) et `reddit` (recherche publique `www.reddit.com/search.json`). Sans compte ni clé. On les ajoute dans la rubrique Veille ; **toutes** les communautés ajoutées sont interrogées (`ctx.offers("discussions")`, empruntées le temps du passage), pas une seule choisie dans un slot.

- Chaque centre d'intérêt y cherche ses recherches web (ou son nom, s'il n'en a pas).
- Un résultat a toujours une date, ses votes (`engagement.points`), ses commentaires (`engagement.comments`) et le fil (`discussion`). Son adresse est l'article partagé ; pour un post texte (« Ask HN », post Reddit), c'est le fil.
- Bruit écarté à la source : moins de 5 points sur Hacker News, moins de 10 sur Reddit (réglages avancés) ; sur Reddit, aussi les posts épinglés et NSFW. Reddit peut se limiter à des communautés (`subreddits`).
- Une communauté en panne n'arrête pas la veille : elle apparaît dans « Sources en panne ».

## Faire le point (`watch_recap`)

« Fais-moi le point sur llama.cpp », « qu'est-ce qui s'est dit sur Gemma 5 ce mois-ci ? » : une recherche **ponctuelle** sur les N derniers jours (30 par défaut, 1 à 90), en arrière-plan (quelques minutes). L'outil répond tout de suite « c'est lancé » ; un seul point à la fois.

1. Mêmes pièces que la veille du jour : collecte (moteur du slot `watch.search` + toutes les communautés ; pas de flux), pré-tri (sans « déjà vus » ni préférences), datation (30 pages au plus), note du modèle (seuil 5), classement ; 20 sources au plus.
2. Moins de 2 sources solides : Floppy dit « rien de solide sur … ces 30 derniers jours » au lieu de remplir avec du bruit. Pas de synthèse.
3. Sinon, le cerveau du tri écrit la **synthèse** : « L'essentiel », « Ce qu'on en dit » (3 à 5 thèmes), « Où les avis divergent » (seulement s'il y a désaccord), chaque fait suivi du numéro de sa source, `[3]`.
4. Le document est assemblé en code : chaque `[3]` devient un lien vers la source 3 ; un numéro qui n'existe pas et les liens écrits par le modèle sont retirés ; la liste « Sources » (titre, source, date, votes) est écrite en code.
5. Le document (tags `watch`, `recap`) est enregistré, annoncé (« Le point sur « llama.cpp » est prêt : 14 sources des 30 derniers jours. ») et montré.

Il faut le cerveau du tri, et un moteur de recherche ou au moins une communauté.

## Ce qu'on choisit dans la rubrique Veille

| Choix | Slot | Exemples |
|---|---|---|
| Cerveau du tri | `watch.triage` (service `completion`) | Claude Sonnet (défaut), Claude Haiku, un modèle distant, **le modèle local du cerveau** |
| Moteur de recherche | `watch.search` (service `search`) | SearXNG, Recherche Claude, aucun (RSS seulement) |

Le cerveau et le moteur sont **empruntés** (`ctx.borrow`) pendant le passage seulement : rien ne tourne entre deux veilles.

Un plugin de recherche sert deux fois : il donne un **outil** à Floppy (`search_web`, `search_searxng`) et un **service** `search` à la Veille.

## La rubrique Veille (fenêtre des réglages)

- **Centres d'intérêt** en premier : liste à gauche, détail à droite (description, tes avis retenus, **Sources** : chaque flux et chaque recherche avec une case pour la couper sans la supprimer).
- **+ Ajouter un centre d'intérêt** : nom, ce qui t'intéresse, flux (une adresse par ligne), recherches (une par ligne). **Essayer** lit chaque flux et dit combien d'articles il donne, ou pourquoi il ne répond pas.
- Puis **Cerveau du tri** et **Moteur de recherche** (bouton Activer), puis les **plugins** qui apportent ces choix.

## Préférences

Fichier `<home>\watch\preferences.json`, lisible et modifiable à la main : par sujet (`interests.<id>`) et global (`global`), `likes`, `avoids`, `banned`, `examples` (chaque exemple : `title`, `feedback` `+` ou `-`, `date`). Les fichiers écrits avec les anciens noms (`aime`, `evite`, `bannis`, `exemples`, `interets`, `titre`, `avis`) sont convertis une fois par la migration du dossier (étape `watch-preferences`).

Configuration (`floppy.yml`, `config:` du plugin) : `interests.<id>` avec `name`, `description`, `feeds`, `queries`, `max` ; `threshold`, `batch`, `maxToModel`, `windowDays`, `maxAgeDays` (30 : jamais d'article plus vieux). Les éléments ajoutés dans les réglages (`items/<entrée>.json`) ont le type `interest` et les mêmes champs. Anciens noms (`interets`, `nom`, `flux`, `requetes`, `seuil`, `lot`, `maxVersModele`, `fenetreJours`, type `interet`) : étapes `config-yaml` et `items-fields`.

| Tu dis | Outil `watch_feedback` | Effet |
|---|---|---|
| « le 3 ne m'intéresse pas » | `article: 3, avis: moins` | exemple « pas aimé » pour ce sujet |
| « plus d'articles sur llama.cpp » | `sujet, avis: plus` | dans `likes` |
| « moins de levées de fonds » | `sujet, avis: moins` | dans `avoids` (note plus basse) |
| « plus jamais de crypto » | `sujet, avis: jamais` | dans `banned` (retiré avant le modèle) |
| « en fait la crypto ça va » | `sujet, avis: oublier` | retiré des listes |

Autres outils : `watch_interests` (centres d'intérêt et articles numérotés du dernier digest avec leurs liens), `watch_article` (détail d'un article par son numéro ou par des mots du sujet, « l'article sur le TTS » ; sans argument, la liste numérotée avec des liens Markdown), `watch_edit_interest` (ajouter, modifier ou retirer un sujet, avec accord). « Modifier » ajoute ou retire des flux et des recherches, remplace la description ou renomme ; la demande d'accord dit ce qui change (« Modifier le centre d'intérêt « IA locale » (+ recherches : llama.cpp) »).

Pour afficher le dernier digest complet, Floppy rouvre le document enregistré avec `open_document` (`what: watch`). S'il affiche une liste d'articles avec `show_document`, il reprend les liens fournis par la veille.

**Jamais de centre d'intérêt vide.** Sans flux ni recherche (à la voix, dans la fenêtre, ou après avoir tout retiré), le nom du centre d'intérêt devient sa recherche web : « ajoute un centre d'intérêt sur l'IA locale » cherche « IA locale ». Floppy le dit, et prévient si aucun moteur de recherche n'est choisi. « Fais ma veille maintenant » passe par l'outil du noyau `run_task`.

## Données

- `<home>\watch\watch.db` (SQLite) : table `seen` (`url`, `title`, `interest`, `seen_at`) : articles déjà vus (oubliés après 90 jours) ; table `digest` (`number`, `doc`, `interest`, `title`, `url`, `source`, `summary`) : articles numérotés du dernier digest. Les anciens noms (`vus`, `titre`, `interet`, `vu_le`, `numero`, `resume`) sont convertis par l'étape `watch-database` (voir [le noyau](noyau.md), migration du dossier).
- Les digests eux-mêmes sont des [documents](documents.md) (source et tag `watch`).

## Limites connues

- Le modèle **local** sert au tri seulement s'il est **celui du cerveau principal** (élément « Modèle local du cerveau ») : le plugin llama.cpp n'a qu'un llama-server, partagé par le cerveau et le tri. Jamais deux modèles sur le GPU. Pendant un tri (≈ 1 min pour 25 articles avec Ornith), le cerveau répond un peu plus lentement. Changer de modèle de cerveau pendant un tri est refusé jusqu'à la fin du tri.
- Coût : environ 1 appel au modèle par lot de 20 articles, sans appel supplémentaire pour une synthèse par sujet. « Faire le point » ajoute un appel pour la synthèse.
- La datation lit des pages web : jusqu'à 25 téléchargements de plus par passage (8 s chacun, en parallèle).
- Reddit limite parfois les recherches sans compte (erreur 429 ou 403) : la communauté apparaît alors en panne pour ce passage.
