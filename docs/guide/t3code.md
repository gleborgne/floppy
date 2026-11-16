# T3 Code dans Floppy

Floppy suit les conversations T3 Code, annonce leurs attentes et fins de tour, et transmet tes consignes après accord. Orca et T3 Code peuvent rester activés ensemble dans la fenêtre Agents.

## Activer le connecteur

1. Ouvre T3 Code et ses projets.
2. Dans Floppy, ouvre **Réglages → Connecteurs**, ajoute **T3 Code** et active-le.
3. Indique le programme natif `t3` si celui-ci n'est pas trouvé automatiquement. Il doit proposer les commandes `thread` et `auth session issue`. Un lanceur de script ne convient pas.
4. Dans **Projets à suivre**, indique un dossier de projet par ligne (huit au plus). Vide, Floppy utilise son dossier de travail.
5. Laisse **Notifications immédiates** activé. Si nécessaire, règle l'adresse locale du serveur et son dossier de données dans les options avancées. Par défaut : `http://127.0.0.1:3773` et le dossier de données par défaut de `t3`. Les deux doivent désigner la même instance T3 Code.

Il n'y a rien à installer dans T3 Code : le connecteur Floppy s'abonne directement à son flux local avec un jeton temporaire limité à la lecture. Le jeton n'est ni affiché ni conservé dans la configuration.

Le connecteur indique **notifications immédiates** quand le flux est disponible. Sinon, il continue à vérifier périodiquement (quinze secondes par défaut) et tente de rétablir le flux. Si T3 Code est indisponible, les dernières observations restent affichées avec leur date. Cette intégration utilise le protocole de l'interface T3 Code ; une évolution de ce protocole peut nécessiter une mise à jour du connecteur. La validation avec une instance réelle reste à effectuer.

## Parler des agents

- « Liste mes agents T3 Code. »
- « Montre le détail de Migration dans T3 Code. »
- « Dis à Migration dans T3 Code de continuer les tests. »
- Après une liste : « Dis au deuxième de vérifier la documentation. »

Floppy demande l'accord avant transmission et revérifie la cible. Si l'agent travaille déjà, la consigne est mise en file. Une permission ou une question en attente se traite directement dans T3 Code. Un envoi dont la réception est incertaine n'est pas répété automatiquement.

## Choisir les annonces

Le réglage **Annonces des agents T3 Code** propose **Tout dire**, **Attentes et échecs** (défaut), ou **Rien**. Avec le choix par défaut, les autres fins apparaissent sans être lues. **Rien** laisse le suivi actif.

Une fin de tour ne prouve pas la réussite de la tâche : Floppy le précise. Les anciennes fins ne sont pas annoncées au démarrage. Le suivi porte sur les projets configurés et leurs conversations principales ; les sous-agents internes ne sont pas listés. L'historique de ce connecteur reste en mémoire, limité à 48 heures et 300 événements, et repart au redémarrage.
