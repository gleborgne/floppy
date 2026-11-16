# StackChan comme corps de Floppy

Recherche du 14 novembre 2026, à partir de documentation officielle, de sources amont et du code de Floppy. Aucun matériel testé, aucun firmware compilé ou flashé. Les propositions d'architecture sont des déductions, pas une intégration déjà réalisée.

## Avis

**Oui : le M5Stack StackChan K151 est un bon candidat pour un petit corps expressif de bureau.** Le premier résultat intéressant serait son visage et sa tête animés par Floppy, avec l'audio du PC. Utiliser ensuite son micro et son haut-parleur est plausible, mais demande un vrai travail de transport audio et des essais acoustiques. Le dialogue mains libres avec interruption de parole reste la partie à risque.

Le partage recommandé est simple : Floppy et ses modèles restent sur l'ordinateur ; StackChan devient un périphérique qui dessine, bouge, capte et restitue le son. Son microcontrôleur ne remplace pas l'environnement Node/Electron ni les modèles locaux du PC.

**Le logiciel d'usine n'est pas une contrainte imposée : on peut le remplacer entièrement par un firmware adapté à Floppy.** Le projet communautaire documente explicitement le flashage du K151 et le retour au firmware M5Stack. La voie proposée réutilise les pilotes et animations existants, puis ajoute notre client embarqué ; elle n'exige pas de conserver le cerveau XiaoZhi ni le cloud M5Stack. [Installation du firmware communautaire](https://github.com/stack-chan/stack-chan/blob/develop/README.md).

## Matériel visé

Il faut distinguer le robot commercial **M5Stack StackChan K151/K151-R**, le firmware d'usine M5Stack, et le projet communautaire **Stack-chan**. Celui-ci couvre aussi des assemblages historiques, mais prend désormais explicitement le K151 préassemblé comme configuration standard ; la télécommande du kit est optionnelle. Son firmware remplace celui d'usine et reste un projet séparé. [Projet communautaire](https://github.com/stack-chan/stack-chan), [guide de son firmware](https://github.com/stack-chan/stack-chan/blob/develop/firmware/README.md).

| Élément du K151 | Caractéristique annoncée | Usage envisagé dans Floppy |
|---|---|---|
| Calcul | ESP32-S3, deux cœurs 240 MHz, 16 Mo Flash, 8 Mo PSRAM | Animation et transport ; modèles sur le PC |
| Visage | Écran tactile 2 pouces, 320 × 240 | Yeux, bouche, état et retour tactile |
| Tête | Deux servos avec retour de position | Regard, acquiescement, surprise |
| Audio | Deux micros, codec ES7210, haut-parleur 1 W et ampli AW88298 | Conversation à valider sur matériel |
| Vision | Caméra GC0308, 640 × 480 | Photos ponctuelles ; analyse côté PC |
| Connexion | Wi-Fi 2,4 GHz, BLE ; USB CDC/OTG | Liaison locale dédiée |
| Autres | IMU, proximité/lumière, toucher sur trois zones, 12 LED, NFC, infrarouge | Réveil tactile, présence et extensions |
| Alimentation | USB-C et batterie 550 mAh | Usage de bureau alimenté conseillé pour les essais |

Ces caractéristiques viennent de la [fiche commerciale officielle](https://shop.m5stack.com/products/stackchan-kawaii-co-created-open-source-ai-desktop-robot). Aucune autonomie réelle ni portée micro n'est déduite de ces chiffres. Le prix et le stock ne sont pas confirmés par le texte accessible de la boutique.

L'axe horizontal autorise une rotation continue ; cela ne signifie pas que toute API de position accepte n'importe quel angle. La documentation Arduino distingue `moveX` et `rotateX`. Les primitives `move`, `goHome`, `stop` et le retour d'angle permettent de limiter les mouvements dans le firmware. [API servo](https://docs.m5stack.com/en/arduino/stackchan/servo). Pour l'axe vertical, M5Stack recommande 5–85° pour éviter les butées ; cette marge doit primer sur les exemples qui vont jusqu'à 0 ou 90°. [Précautions du fabricant](https://shop.m5stack.com/products/stackchan-kawaii-co-created-open-source-ai-desktop-robot).

## Trois chemins logiciels

### 1. Firmware d'usine : possible à adapter, peu direct pour le local-first

L'expérience livrée utilise StackChan World, un compte M5Stack et XiaoZhi pour l'agent vocal. L'application permet visage, mouvements et caméra ; la documentation indique encore que l'appel vocal du mode Avatar n'est pas disponible. Elle décrit aussi le retour au firmware d'usine avec M5Burner et les précautions de changement d'écosystème XiaoZhi. Elle n'établit pas l'existence d'un réglage prêt à l'emploi « serveur Floppy sur le LAN ». [Documentation StackChan](https://docs.m5stack.com/en/StackChan).

Le backend publié utilise Go/MySQL. Son WebSocket `/stackChan/ws` transporte Opus, JPEG, contrôle du visage et des mouvements, avec une authentification fondée sur un jeton MAC chiffré RSA. Le protocole binaire ajoute un type sur un octet et une longueur sur quatre octets avant la charge utile. **Ce n'est pas le protocole de corps Floppy.** Les connexions d'application et les opérations XiaoZhi ont également leurs dépendances propres. Héberger ce serveur ne suffit donc pas à démontrer un parcours entièrement local et indépendant. [README serveur et protocole](https://github.com/m5stack/StackChan/blob/main/server/README.MD).

Le firmware est publié sous MIT et possède des méthodes d'application JSON aux mouvements et au visage : reprendre ces briques est envisageable. La compilation passe par ESP-IDF. Il faut auditer séparément les dépendances réellement embarquées avant distribution. [Licence firmware](https://github.com/m5stack/StackChan/blob/main/firmware/LICENSE), [interface StackChan](https://github.com/m5stack/StackChan/blob/main/firmware/main/stackchan/stackchan.h), [compilation](https://github.com/m5stack/StackChan/blob/main/firmware/README.md).

### 2. Firmware communautaire + MOD Floppy : premier candidat à essayer

Le projet communautaire est sous Apache-2.0 ; il propose des applications embarquées, les MODs, en JavaScript/TypeScript. Ce JavaScript est celui de Moddable, pas Node : on ne déploie pas directement les plugins Floppy dessus. Le guide recommande une version publiée pour un environnement stable, car `develop` peut changer les API. [Projet](https://github.com/stack-chan/stack-chan), [guide firmware](https://github.com/stack-chan/stack-chan/blob/develop/firmware/README.md).

Son API actuelle expose `context.face.setEmotion`, `context.motion.setPose`, `lookAt`, `setTorque`, l'audio, le toucher, les LED et la caméra. Ce sont de bonnes briques pour un petit MOD qui traduit les messages Floppy. `playAudio(buffer)` peut signaler une absence de prise en charge : la présence d'une méthode ne prouve pas qu'un streaming continu satisfait nos besoins. [API communautaire](https://github.com/stack-chan/stack-chan/blob/develop/firmware/docs/api.md).

La communication locale BLE Serial/ESP-NOW est documentée sans Internet. Elle limite les messages encodés à 2 Kio et fournit accusés de réception et reprise ; l'authentification HMAC BLE n'est pas un chiffrement. C'est une piste pour commandes et événements, pas une preuve de transport audio adapté. [Communication locale](https://github.com/stack-chan/stack-chan/blob/develop/firmware/docs/local-peer-communication.md).

La version 1.1.0 documente aussi Stackchan Dock, un protocole USB audio nécessitant un logiciel compatible côté ordinateur, ainsi qu'un client XiaoZhi avec Opus. **USB-C ne signifie donc pas automatiquement microphone/haut-parleur USB standard utilisable par Floppy.** Le Dock mérite un essai si une liaison câblée est souhaitée. [Notes v1.1.0](https://github.com/stack-chan/stack-chan/blob/develop/docs/release-notes/v1.1.0.md).

### 3. Petit firmware dédié Arduino/ESP-IDF : repli maîtrisable

Si les MODs ne permettent pas le transport et le contrôle audio nécessaires, un firmware Floppy dédié peut réutiliser les pilotes M5Stack et implémenter une liaison Wi-Fi simple. Cela donne la maîtrise de la reconnexion, des files audio et des animations, au prix de maintenir un firmware embarqué. L'exemple officiel ESPHome constitue une autre preuve d'accès aux périphériques, sans rendre Home Assistant nécessaire à Floppy. [Intégration ESPHome officielle](https://docs.m5stack.com/en/homeassistant/devices/stackchan).

## L'audio : vérifier le chemin exact

L'exemple Arduino officiel alterne explicitement microphone et haut-parleur avec `end()`/`begin()` et les présente comme non simultanés dans ce chemin. On ne peut pas conclure « full duplex » à partir de la présence de deux micros. [Exemple micro](https://docs.m5stack.com/en/arduino/stackchan/mic).

Inversement, le projet communautaire documente un backend natif duplex WebRTC sur CoreS3/StackChan. Son compte rendu décrit deux cycles avec audio réel et récupération des ressources, mais laisse non validées la qualité acoustique et la stabilité longue durée ; des sous-alimentations de la file audio ont été observées. Cela montre une voie technique, pas une garantie de conversation avec interruption naturelle ni d'annulation d'écho utilisable dans Floppy. [Compte rendu d'acceptation WebRTC](https://github.com/stack-chan/stack-chan/blob/develop/docs/operations/cores3-webrtc-acceptance.md).

**À mesurer** : latence, écho du haut-parleur, bruit des servos repris par les micros, perte de paquets, lecture/capture simultanées, arrêt immédiat après interruption, comportement après reconnexion. Commencer par du push-to-talk permet de vérifier la chaîne vocale sans faire dépendre le premier résultat d'une bonne annulation d'écho.

## Raccordement à Floppy

Le point d'entrée existe : `BodyHub.attach(BodyTransport)` dans [le contrat de corps](../../packages/contracts/src/body.ts). Le [protocole](../../packages/protocol/src/index.ts) décrit déjà états, émotions, humeur, petits gestes, événements tactiles assimilables au push-to-talk, interruption et statut de lecture. Le plugin StackChan devrait rester dans `plugins/body/stackchan`, avec ses déclarations et ses tests, sans introduire de dépendance matérielle dans le noyau.

Le transport actuel [body-ws](../../plugins/body/ws/src/index.ts) écoute sur `127.0.0.1` : un robot sur le Wi-Fi ne peut pas s'y connecter directement. Prévoir un adaptateur LAN authentifié, avec identité attachée par le transport, délai de perte de connexion et reconnexion. Le choix inverse, un client Floppy vers un serveur du robot, reste possible : `BodyTransport` ne l'impose pas.

L'audio entrant Floppy est du float32 mono à 16 kHz ; l'audio sortant contient une fréquence uint32 little-endian puis du PCM16 mono. Un firmware Opus nécessite une conversion dans l'adaptateur. Il faut aussi gérer `playback`, `interrupt`, `duck` et la profondeur de file, pas seulement acheminer des octets. [Protocole audio](../../packages/protocol/src/index.ts).

Le corps [Reachy](../../plugins/body/reachy/src/link.ts) est un précédent utile pour la traduction d'émotions et de mouvements. Son `AUDIO_BRIDGE=false` interdit de le présenter comme un pont audio déjà fonctionnel à réutiliser.

Attention au premier prototype : les états, émotions et petits signaux sont diffusés aux corps expressifs, mais `speech.gesture` et la synchronisation `nextAudio` visent le corps vocal d'origine doté de `speech_timing`. Un StackChan visuel à côté du PC n'obtient donc pas automatiquement une bouche synchronisée sur le son joué par le PC. Ce point demanderait un choix explicite de synchronisation, ou une animation de parole approximative au départ. [Protocole des événements](../../packages/protocol/src/index.ts).

## Proposition d'essai

1. **Présence expressive** : états et émotions, regard et hochement, toucher pour réveiller ; micro et haut-parleur du PC. Vérifier démarrage, perte du lien, limites des servos et rendu des émotions.
2. **Corps vocal en push-to-talk** : micro et haut-parleur du robot, conversion audio, coupure, fin de lecture, retour à l'écoute et reconnexion. D'abord alimenté en USB, sur un bon réseau local.
3. **Conversation mains libres** : annulation d'écho, détection de parole pendant la réponse, synchronisation fine de bouche et gestes. Ce palier dépend des mesures des précédents.
4. **Extensions éventuelles** : photo ponctuelle, réaction au toucher, capteur de proximité, NFC/IR. Le protocole de corps actuel n'a pas de canal image : la caméra demanderait une extension distincte. Les actions physiques exposées comme outils passent par les approbations Floppy ; les animations expressives restent du rendu du corps.

Critère de décision : réussir le premier palier justifie le robot comme avatar physique. Le second décide s'il peut remplacer l'audio du PC. Le troisième décide s'il peut devenir le point de conversation principal. Le coût logiciel est donc progressif, et l'intérêt du matériel ne dépend pas de la réussite immédiate du full duplex.

Cette recherche n'a modifié aucun comportement de Floppy. Les versions amont et leurs protocoles devront être figés lors du prototype ; les liens vers `main`/`develop` sont évolutifs.

## Vérification du dépôt

`npm run check` exécuté sur l'arbre de travail courant : typecheck réussi, 2 561 tests réussis, 15 en échec et 2 ignorés. Les échecs concernent notamment les accès Electron/coffre système, l'arrêt des processus et des délais dépassés ; ils n'ont pas été diagnostiqués dans cette recherche documentaire. `npm run licences` exécuté séparément : réussi. Aucun code ni test n'a été changé.
