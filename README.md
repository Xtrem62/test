# Avatar assistant pour Home Assistant

Une carte Lovelace avec une **orbe animée** qui :

- **vous écoute** (touchez l'orbe ou le micro, ou écrivez) ;
- **répond à voix haute** et pulse au rythme de sa voix ;
- **agit sur la maison** (lumières, volets, clim…) et affiche ce qu'il a fait (✓ Lampe colonne).

Elle s'appuie sur un **pipeline Assist** de Home Assistant : la reconnaissance vocale, l'agent
(OpenAI, Assist local…), les actions et la voix sont gérés par HA. Aucune clé d'API dans le navigateur.

```
micro ──► STT ──► agent de conversation ──► actions HA ──► TTS ──► orbe (pulse avec la voix)
```

## Les états de l'avatar

| État | Couleur | Animation |
|------|---------|-----------|
| Repos | bleu | l'orbe respire doucement, le reflet suit le doigt ou la souris |
| Écoute | turquoise | ondes qui s'éloignent, l'orbe grossit avec votre voix |
| Réflexion | violet | le plasma intérieur tourbillonne vite |
| Parole | orange | l'orbe pulse et ondule au rythme de la voix (analyse audio) |
| Erreur | rouge | message d'erreur, retour au repos après 4 s |

L'orbe est dessinée en WebGL, entourée de 4 000 particules qui suivent sa déformation.
Sans WebGL, une orbe simplifiée la remplace.
Les couleurs se changent avec `color` (repos) ou les variables CSS `--avatar-listen-color`,
`--avatar-think-color`, `--avatar-speak-color` et `--avatar-error-color` (par exemple avec card-mod).

## Installation

1. Copiez `avatar-assistant-card.js` dans `/config/www/` (avec l'app *File editor* ou *Samba*).
2. **Paramètres → Tableaux de bord → ⋮ → Ressources → Ajouter** :
   URL `/local/avatar-assistant-card.js`, type **Module JavaScript**.
3. Rechargez la page (Ctrl+F5), puis ajoutez la carte à un tableau de bord :

```yaml
type: custom:avatar-assistant-card
name: EDITH
```


### Assistant en plein écran

Créez un tableau de bord avec une vue de type **Panneau** (une seule carte, sur toute la page) :

```yaml
views:
  - title: EDITH
    path: edith
    type: panel
    cards:
      - type: custom:avatar-assistant-card
        name: EDITH
        fullscreen: true
        wake_word: true
```

## Options

| Option | Défaut | Rôle |
|--------|--------|------|
| `name` | `Assistant` | Titre affiché au-dessus de l'avatar |
| `pipeline_id` | pipeline préféré | ID du pipeline Assist à utiliser |
| `speaking_entity` | — | `input_boolean` allumé pendant que l'avatar parle (ex. `input_boolean.jarvis_speaking`) |
| `continue_conversation` | `true` | Ré-écoute automatiquement si l'agent pose une question |
| `show_text_input` | `true` | Affiche le champ de saisie |
| `greeting` | — | Phrase affichée au démarrage |
| `color` | `#4f8cff` | Couleur de l'orbe au repos |
| `fullscreen` | `false` | Occupe tout l'écran : à mettre dans une vue de type **Panneau** |
| `wake_word` | `false` | Veille : écoute en continu le mot d'activation du pipeline (ex. « Hey Jarvis »). Touchez l'orbe une fois pour l'activer |
| `wake_sound` | `true` | Petit bip quand le mot d'activation est entendu |
| `silence_seconds` | `1.4` | Après le mot d'activation : silence (en secondes) qui marque la fin de la phrase. Augmentez si la phrase est coupée |
| `keep_screen_on` | `false` | Tablette murale : demande au navigateur de ne pas éteindre l'écran (API Wake Lock, si elle est prise en charge) |
| `show_widgets` | `true` | Vignettes animées pendant les réponses : météo en direct, appareils allumés/éteints |
| `weather_entity` | auto | Entité météo de la vignette (sinon celle que l'assistant a consultée) |
| `weather_seconds` | `45` | Durée d'affichage de la météo |
| `device_seconds` | `15` | Durée d'affichage des appareils pilotés |
| `sensors_seconds` | `30` | Durée d'affichage des températures, ouvertures et de l'alarme |
| `school_seconds` | `45` | Durée d'affichage des devoirs, notes et emploi du temps (Pronote) |
| `idle_screen` | `true` | Plein écran : heure, date, météo et état de la maison à côté de l'orbe quand personne ne parle |
| `trash_day` | — | Jour de collecte des poubelles (`mon`, `tue`… `sun`) : rappel la veille au soir et le matin même |
| `ignore_entities` | `[]` | Capteurs d'ouverture à ne jamais montrer (capteur douteux) |
| `announce_entity` | `input_text.jarvis_annonce` | Texte que la carte dit à voix haute dès qu'il change (voir « Annonces ») |
| `alarm_alert` | `true` | Alarme déclenchée : orbe rouge qui palpite, ondes, message « ALARME DÉCLENCHÉE » |
| `alarm_siren` | `true` | … avec une sirène jouée par l'appareil ; toucher le message la coupe sur cet appareil |
| `text_seconds` | `60` | Le texte écrit (question et réponse) s'efface au bout de ce nombre de secondes. `0` = jamais |
| `text_with_cards` | `false` | Quand une carte s'affiche, la réponse écrite est masquée (elle reste dite à voix haute). `true` pour garder le texte |
| `calendars` | tous | Agendas pour les rendez-vous du jour (par défaut tous, sauf Pronote, numéros de semaine et recyclable) |
| `alarm_entity` | auto | Alarme à montrer (sinon celle d'Alarmo) |
| `size` | `260px` (`52vh` en plein écran) | Taille de l'orbe (toute longueur CSS) |

Exemple complet :

```yaml
type: custom:avatar-assistant-card
name: EDITH
pipeline_id: 01m0dmwjppw0esg1mb55zzbds7
speaking_entity: input_boolean.jarvis_speaking
greeting: Bonsoir ! Que puis-je faire pour vous ?
color: "#31d0ff"
```

## Pour qu'il agisse vraiment sur la maison

- L'agent de conversation du pipeline doit avoir le contrôle de la maison :
  **Paramètres → Appareils et services → OpenAI → OpenAI Conversation → Reconfigurer →
  Contrôler Home Assistant : Assist**.
- Les entités à piloter doivent être **exposées à Assist** : **Paramètres → Assistants vocaux → Exposer**.
- Option « Préférer les commandes locales » dans le pipeline : les ordres simples
  (« allume le salon ») sont exécutés tout de suite, sans passer par l'IA.

## Quand ça ne marche pas

- **⚠ « X : hors ligne »** : Home Assistant annonce l'action comme réussie, mais l'appareil
  est `unavailable` (débranché, hors de portée Zigbee/Wi-Fi). L'avatar le signale en rouge.
- **Pendant l'écoute, un disque lumineux suit votre voix.** S'il ne bouge pas, le micro ne capte
  rien : vérifiez l'autorisation du micro pour le navigateur ou l'app Home Assistant.
- Le détail de chaque échange se lit dans **Paramètres → Assistants vocaux → (pipeline) → ⋮ → Débogage**.

## Le micro

Les navigateurs n'autorisent le micro qu'en **HTTPS** (ou dans l'app mobile Home Assistant).
En `http://192.168.x.x:8123`, utilisez l'accès Nabu Casa / un certificat, ou l'app compagnon.
Le champ texte fonctionne partout.

## Tester sans Home Assistant

Ouvrez `demo.html` via un petit serveur local :

```sh
python3 -m http.server 8000
# puis http://localhost:8000/demo.html
```

Les réponses y sont simulées, avec une voix synthétique pour voir la synchronisation des lèvres.

## Mot d'activation (« Hey Jarvis »)

Avec `wake_word: true`, la carte envoie le micro en continu à Home Assistant (en 16 kHz, environ 32 Ko/s,
sur le réseau local) ; le moteur de mot d'activation du pipeline (openWakeWord) l'écoute sur la box. Rien ne
part vers la reconnaissance vocale avant le mot d'activation. Choisissez le mot dans les réglages du pipeline
Assist (Okay Nabu, Hey Jarvis, Hey Mycroft, Alexa, Hey Rhasspy). La veille s'arrête quand la page est cachée
(écran éteint, autre app) et reprend au retour ; si le navigateur exige un toucher, l'orbe le demande.

Après le mot d'activation, c'est la carte qui décide de la fin de la phrase (et non la détection de voix de
Home Assistant, qui coupe après 0,7 s de silence) : elle apprend le bruit de fond de la pièce pendant la
veille, attend que vous parliez (jusqu'à 7 s), puis s'arrête après `silence_seconds` de silence (20 s au plus).
Le son est filtré avant d'être ramené à 16 kHz, ce qui aide openWakeWord à reconnaître le mot.

## Tablette murale

La carte tient seule sur la durée : après une coupure Wi-Fi ou un redémarrage de Home Assistant, la veille
du mot d'activation repart dès que la connexion revient ; si le détecteur de mot d'activation est
indisponible, elle réessaie (10 s, 20 s, 40 s, puis chaque minute) au lieu de s'arrêter. Au repos, l'orbe
est dessinée à 30 images/s pour moins chauffer.

Dans l'app Home Assistant de la tablette : **Paramètres → Compagnon → Paramètres de l'app** → activer
« Garder l'écran allumé », et autoriser le micro et la lecture audio. La veille s'arrête quand l'écran
s'éteint et reprend quand il se rallume.

## Vignettes météo et appareils

Pendant la réponse, la carte lit les outils appelés par l'agent (allumer, éteindre, météo…) :
- **Appareil piloté** : une vignette avec une icône animée (ampoule qui s'allume dans la couleur réelle de la
  lampe, volet, cadenas, ventilateur…) et l'état réel, mis à jour en direct. En rouge si l'appareil est hors ligne.
- **Météo** : une carte en direct (icône animée, température, ressenti, humidité, vent, prochaines heures) qui
  reste `weather_seconds` secondes. Une barre fine montre le temps restant ; la croix la ferme.

- **Températures** (« il fait combien dans la cuisine ? ») : température et humidité par pièce, ou toute la maison
  avec la moyenne.
- **Ouvertures** (« les fenêtres sont fermées ? ») : les ouvertes en orange, les autres regroupées ; une seule si
  la question cite une pièce ou un nom (« la fenêtre des parents »).
- **Alarme** : bouclier qui pulse pendant l'armement, vert une fois armée, rouge si elle se déclenche.

Ces capteurs sont lus par l'agent sans renvoyer leurs identifiants : la carte les choisit d'après la question.

- **École** (intégration Pronote) : les capteurs `sensor.pronote_<élève>_…` sont trouvés tout seuls ; l'élève
  dont le prénom est cité est choisi, sinon le premier.
  - **Devoirs** (« Julian a des devoirs ? », « … pour demain ? ») : à faire en orange, faits en gris avec ✓.
  - **Notes** (« ses notes », « il a eu combien en français ? ») : moyenne générale (ou de la matière) et
    dernières notes, en vert, orange ou rouge, avec la moyenne de la classe.
  - **Emploi du temps** (« il a quoi comme cours demain ? ») : heures, salles, changements de salle,
    cours annulés barrés ; le cours en cours est surligné.

  Pour que l'agent sache répondre, exposez-lui des scripts qui renvoient ces données (par exemple
  `script.devoirs_julyan`, `script.notes_julyan`, `script.emploi_du_temps_julyan`).
  Avec plusieurs élèves, nommez les scripts `devoirs_<prénom>`, `notes_<prénom>` et
  `emploi_du_temps_<prénom>` (le prénom tel qu'il apparaît dans `sensor.pronote_…_<prénom>_homework`) :
  la carte montre alors l'élève du script appelé, même si le prénom a été mal entendu.

En plein écran sur une tablette à l'horizontale, les vignettes se rangent à droite de l'orbe.

## Écran de repos

En plein écran, quand personne ne parle : l'heure en grand, la date, la météo, l'état de l'alarme, les
portes et fenêtres ouvertes et le rappel des poubelles (`trash_day`). À l'horizontale il se place à gauche
de l'orbe, à la verticale au-dessus. Il s'estompe pendant une conversation.

Il affiche aussi les rendez-vous du jour encore à venir (« Rendez-vous à 18 h : … », « En cours : … »)
et les événements sur la journée entière (« Aujourd'hui : … »), lus dans les agendas de Home Assistant
toutes les 10 minutes. Les événements « poubelles » et « recyclable » sont ignorés (déjà rappelés).

## Annonces

JARVIS peut parler sans qu'on lui demande. Une automatisation écrit dans `input_text.jarvis_annonce` :

```yaml
action: input_text.set_value
target: { entity_id: input_text.jarvis_annonce }
data:
  value: "{{ now().timestamp() | int }}|Petit rappel : le portail est toujours ouvert."
```

L'horodatage devant le message permet de répéter deux fois la même annonce. La carte attend la fin d'une
conversation en cours, dit le message avec la voix du pipeline (petit bip avant), l'affiche dans la bulle,
montre la vignette qui va avec (ouvertures, alarme), puis reprend la veille. Une annonce de plus de 2 minutes
(tablette éteinte) n'est pas dite.

## Déploiement en ressource inline

Home Assistant limite une ressource inline à 128 000 octets. On y déploie la version produite par
`python3 tools/build.py > build.js` : la même carte, sans les lignes de commentaires.
