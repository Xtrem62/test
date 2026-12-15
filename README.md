# Avatar assistant pour Home Assistant

Une carte Lovelace avec un **avatar animé** qui :

- **vous écoute** (touchez l'avatar ou le micro, ou écrivez) ;
- **répond à voix haute** et bouge les lèvres au rythme de sa voix ;
- **agit sur la maison** (lumières, volets, clim…) et affiche ce qu'il a fait (✓ Lampe colonne).

Elle s'appuie sur un **pipeline Assist** de Home Assistant : la reconnaissance vocale, l'agent
(OpenAI, Assist local…), les actions et la voix sont gérés par HA. Aucune clé d'API dans le navigateur.

```
micro ──► STT ──► agent de conversation ──► actions HA ──► TTS ──► avatar (lèvres synchronisées)
```

## Les états de l'avatar

| État | Couleur | Animation |
|------|---------|-----------|
| Repos | cyan | lévitation, respiration, clignement, les yeux suivent le pointeur |
| Écoute | vert | ondes autour de la tête, regard vers le haut |
| Réflexion | violet | halo qui tourne vite, yeux qui cherchent, points « … » |
| Parole | cyan | bouche synchronisée sur l'audio (ouverture et forme selon les fréquences) |
| Erreur | rouge | moue, message d'erreur, retour au repos après 4 s |

## Installation

1. Copiez `avatar-assistant-card.js` dans `/config/www/` (avec l'app *File editor* ou *Samba*).
2. **Paramètres → Tableaux de bord → ⋮ → Ressources → Ajouter** :
   URL `/local/avatar-assistant-card.js`, type **Module JavaScript**.
3. Rechargez la page (Ctrl+F5), puis ajoutez la carte à un tableau de bord :

```yaml
type: custom:avatar-assistant-card
name: EDITH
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
| `color` | `#31d0ff` | Couleur principale de l'avatar |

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
