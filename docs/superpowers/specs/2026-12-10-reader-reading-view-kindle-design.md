# Reader : vue lecture recomposée et envoi vers la Kindle

## Intention

L'auteur lit surtout des papiers dans le lecteur (`web/reader.html`), donc des PDF. La mise en page
d'un PDF est figée : lignes longues, deux colonnes, interligne serré. Il saute souvent une ligne au
retour à la ligne (*return sweep*), et aucun CSS ne corrige un PDF.

L'idée : préparer une fois, côté serveur, une version recomposable du papier, la garder en local,
et s'en servir pour deux choses :

1. **Une vue lecture**, vue principale du lecteur, avec notre typographie (lignes de 68 caractères
   au plus, interligne 1,65, thème de l'app). Le PDF reste en repli.
2. **Un EPUB envoyé à la Kindle** de l'auteur par e-mail, depuis un bouton du lecteur.

La source de la version recomposable est la page HTML d'arXiv (`arxiv.org/html/<id>`), produite
depuis le LaTeX : titres, paragraphes, figures, tableaux et formules MathML y sont déjà
structurés, alors qu'un PDF ne donne que des glyphes positionnés.

## Buts, non-buts, anti-buts

- **Buts**
  - Vue lecture par défaut quand arXiv a la version HTML ; PDF sinon, sans erreur visible.
  - Surlignages et citations de l'agent utilisables dans les deux vues.
  - Bouton « Envoyer à ma Kindle » qui construit l'EPUB et l'envoie par SMTP.
  - Interrupteur « Vue lecture / Vue PDF » dans le menu Réglages existant (`SettingsMenu`),
    mémorisé comme le thème.
- **Non-buts**
  - Une page de réglages utilisateur (police, taille, interligne réglables) : valeurs fixes.
  - Reconstruire la structure depuis le PDF (Marker, Docling, GROBID) ou depuis la source LaTeX
    pour les papiers sans HTML : piste de repli future, issue à part.
  - Changer ce que lit l'agent : il garde le texte du PDF et ses citations `[p.N "…"]`.
  - Les sources non arXiv (blogs, GitHub) : elles n'ont pas de PDF aujourd'hui non plus.
  - Les surlignages dans l'EPUB.
- **Anti-buts**
  - Exécuter ou afficher du HTML distant non nettoyé dans la page de l'app.
  - Une adresse e-mail (Kindle ou SMTP) dans git, une issue, un log ou une fixture : repo public.
  - Une ouverture de papier bloquée par le téléchargement du HTML.
  - Perdre ou déplacer en silence un surlignage existant.

## Contraintes

- Coût zéro, tout en local (le lecteur tourne sur 127.0.0.1, données dans `.local/reader/`).
- Le texte des papiers n'est jamais une instruction (règle de sécurité du repo).
- Les tests ne touchent pas le réseau ni le SMTP : petites pages HTML écrites à la main en
  fixtures, `Mailer` simulé.
- Chrome est le navigateur de l'auteur : MathML natif (Chrome 109+), donc pas de KaTeX ni de
  MathJax pour la vue lecture.

## Approches considérées

- **A. Nettoyer le HTML d'arXiv côté serveur, le stocker, l'afficher directement dans le DOM React
  (choisie).** Le serveur ne garde que l'article (titres, paragraphes, listes, figures, tableaux,
  MathML), retire scripts, styles, attributs d'événements et habillage arXiv, réécrit les images
  vers notre endpoint. Le front l'insère sous notre CSS. Surlignages et sauts de citation sont du
  travail DOM ordinaire (API `Range`). Le même article nettoyé produit l'EPUB. Coût : une
  dépendance de nettoyage HTML, frontière de confiance.
- **B. Afficher la page arXiv telle quelle dans le cadre isolé des rapports (`HtmlFrame`) avec
  notre CSS injecté.** Isolation la plus forte, démarrage rapide ; mais le CSS d'arXiv se bat avec
  le nôtre et surlignages et citations passent par des messages entre l'app et le cadre, fragile
  pour la vue principale.
- **C. Convertir l'article en blocs JSON rendus par nos composants.** Contrôle total, mais on
  réécrit ce que le HTML donne déjà.

Choix de l'auteur : A.

## Conception

### 1. Récupération et nettoyage (serveur, `veille_reader`)

- Nouveau module `article.py`, sur le modèle de `pdf.py` :
  `ensure_article(store, item_id, url, fetch)` télécharge `https://arxiv.org/html/<id>` (même
  `Fetcher`, même extraction d'identifiant `arxiv_id`), nettoie, stocke, renvoie le chemin.
  Écriture atomique (fichier `.part` puis renommage) comme `ensure_pdf`, idempotent.
- Pas de HTML (404, ou page arXiv « HTML non disponible ») : on enregistre l'absence pour ne pas
  redemander à chaque ouverture, avec une date pour réessayer plus tard (arXiv convertit parfois
  après coup). Le délai de nouvel essai est au choix du builder (proposition : 7 jours).
- Nettoyage par liste blanche de balises et d'attributs : structure de texte, tableaux, figures,
  `img`, MathML. Tout le reste est retiré, y compris `style`, `script`, `on*`, `iframe`, liens
  `javascript:`. Les liens externes gardent `href` http(s) et reçoivent `rel="noopener noreferrer"`
  et `target="_blank"`. Dépendance proposée : `nh3` (binding Rust d'ammonia, léger, maintenu) ;
  vérifier qu'il accepte la liste blanche MathML, sinon `lxml` avec un nettoyeur maison.
- Les ancres internes utiles sont gardées : `id` des sections, figures (`Fx`), tableaux (`Tx`),
  équations, pour la navigation et les sauts de citation `[p.N figure 2]`.
- Images : téléchargées une fois et servies par notre serveur (le front ne contacte jamais
  arxiv.org). Réutiliser le stockage d'images existant (`store.image`, endpoint
  `/api/items/{item_id}/images/{image_id}`) si son modèle convient, sinon un équivalent.
- Version du nettoyeur stockée avec l'article : changer les règles reconstruit le cache.
- Endpoint `GET /api/items/{item_id}/article` : l'article nettoyé, ou 404 `{"reason": "no_html"}`.

### 2. Vue lecture (front, `web/src/reader/`)

- `ArticleView` affiche l'article nettoyé (`dangerouslySetInnerHTML` sur du HTML déjà nettoyé par
  le serveur ; un second passage DOMPurify côté client est au choix du builder, défense en
  profondeur).
- CSS dédié : `max-width: 68ch`, `line-height: 1.65`, taille 1,05rem, marges de paragraphe,
  figures et tableaux qui défilent horizontalement s'ils débordent, couleurs du thème.
- `ReaderPage` choisit la vue : préférence « lecture » + article disponible → `ArticleView` ;
  sinon `PdfViewer`. Pendant le chargement de l'article, rien ne bloque : on montre la vue PDF ou
  un état de chargement, au choix du builder, sans clignotement entre les deux.
- Plan (`OutlineMenu`) et recherche (`SearchBar`) doivent fonctionner dans la vue lecture, par les
  titres et le texte de l'article. Si c'est trop gros pour la première livraison, les masquer dans
  la vue lecture et le dire.

### 3. Surlignages

- Aujourd'hui : `page`, `rects` (normalisés sur la page PDF) et `text`.
- Ajout d'une ancre texte : `prefix` et `suffix` (une trentaine de caractères avant et après), à
  la manière d'un *TextQuoteSelector* W3C. Migration SQLite : colonnes nullable.
- Dans la vue lecture : un surlignage se crée par sélection, comme dans le PDF, et s'enregistre
  avec `text`, `prefix`, `suffix` ; `page` et `rects` restent nuls ou sont calculés si on retrouve
  le passage dans le PDF (`locateQuote`), au choix du builder.
- Affichage : chaque vue retrouve le passage par son texte (normalisé comme `citations.py` :
  espaces, casse, tirets, ligatures). Un surlignage introuvable n'est ni supprimé ni placé au
  hasard : il reste dans la liste (`HighlightsStrip`), marqué « introuvable dans cette vue ».
- Les surlignages existants (sans `prefix`/`suffix`) sont retrouvés par leur seul `text` ; en cas
  de plusieurs occurrences, on prend celle dont la position relative dans le document est la plus
  proche de leur page.

### 4. Citations de l'agent

- Inchangées côté agent et vérification (`citations.py`).
- Dans la vue lecture, cliquer `[p.N "citation"]` cherche la citation dans l'article et y fait
  défiler avec le même flash que le PDF ; `[p.N figure 2]` va à l'ancre de la figure ; sinon, la
  position relative de la page N dans l'article (repli grossier) avec un message discret.

### 5. EPUB

- Construit depuis l'article nettoyé, à la main : zip avec `mimetype` (non compressé, en premier),
  `META-INF/container.xml`, `content.opf`, `nav.xhtml`, un XHTML par section ou un seul, les images.
  Pas de pandoc ni de dépendance EPUB.
- Métadonnées : titre, auteurs, identifiant arXiv, langue.
- Formules : MathML gardé tel quel. **Risque** : le rendu MathML des Kindle est limité ; à
  vérifier sur la liseuse de l'auteur avec un papier très mathématique. Si c'est illisible, piste
  suivante (issue à part) : utiliser le texte LaTeX (`alttext`) ou des images des formules.
- Fichier mis en cache avec la version du nettoyeur.
- Papier sans HTML : pas d'EPUB ; le bouton est désactivé avec une explication (envoyer le PDF
  brut est possible mais illisible sur Kindle : non retenu).

### 6. Envoi vers la Kindle

- Réutiliser `SmtpConfig`, `config_from_env` et `Mailer` de `veille_llm.newsletter.smtp` (les
  déplacer vers un module partagé si l'import croisé gêne).
- Configuration dans le `.env` local du lecteur : les clés SMTP existantes de la newsletter et
  `KINDLE_TO` (adresse `@kindle.com`). Les ajouter à `ALLOWED_KEYS` de `veille_reader/env.py`.
  Jamais de valeur réelle dans le repo ; `setup/README.md` ou le README du lecteur documente les
  noms des clés seulement.
- L'expéditeur SMTP doit être dans la liste des adresses approuvées du compte Amazon (réglage
  côté Amazon, documenté, pas automatisé). Amazon peut envoyer un e-mail « Vérifiez votre document
  Kindle » à confirmer : le dire dans l'interface après l'envoi.
- `POST /api/items/{item_id}/kindle` : construit (ou reprend) l'EPUB et l'envoie ; réponses :
  envoyé, configuration manquante (liste des clés absentes, sans valeurs), pas d'article, échec
  SMTP. Aucune adresse dans les logs ni dans les réponses.
- Front : bouton « Envoyer à ma Kindle » dans la barre du lecteur, état en cours, confirmation ou
  erreur lisible. Pas d'envoi en double si on clique deux fois (bouton désactivé pendant l'envoi).

### 7. Interrupteur (feature flag)

- Dans `SettingsMenu`, un choix « Vue lecture / Vue PDF », stocké comme le thème (`storage`),
  « Vue lecture » par défaut. Il ne fait que choisir la vue préférée ; le repli PDF s'applique
  toujours quand l'article manque.

## Découpage proposé (une PR ou un commit par étape)

1. Serveur : `article.py` (téléchargement, nettoyage, stockage, absence), endpoint, tests.
2. Front : `ArticleView`, CSS, choix de la vue, interrupteur dans `SettingsMenu`.
3. Citations dans la vue lecture.
4. Surlignages : migration, ancre texte, création et affichage dans les deux vues.
5. Plan et recherche dans la vue lecture.
6. EPUB : construction, tests de structure (zip valide, `mimetype` en premier, OPF cohérent).
7. Envoi Kindle : clés d'environnement, endpoint, bouton ; vérification manuelle sur la liseuse.

## Précisions (relecture du design, choix de Claude à valider)

1. **Moment du téléchargement.** `GET /article` télécharge à la demande, sous verrou par item comme
   `ensure_pdf` (pas de double téléchargement), avec un délai court. Réponses : 200 article ;
   404 `no_html` (absence connue ou item non arXiv) ; 502 `fetch_failed` (échec réseau, non mémorisé,
   on réessaie à la prochaine ouverture). Le front demande l'article dès l'ouverture, affiche un
   état de chargement, et passe au PDF sur 404/502. Une fois en cache, l'ouverture est immédiate.
2. **Surlignages dans la vue PDF.** La vue PDF garde ses `rects` pour tout surlignage qui en a (aucun
   déplacement des anciens) ; la recherche par texte ne sert qu'aux surlignages sans `rects` (créés
   dans la vue lecture) et à la vue lecture. Rendre `page`/`rects` nullable impose de reconstruire
   la table SQLite (créer la nouvelle, copier, renommer) dans une migration testée.
3. **Ordre de livraison.** Les étapes 2 à 4 (vue, citations, surlignages) partent dans la même
   release : la vue lecture ne devient pas la vue par défaut sur `main` sans les surlignages.
4. **Expéditeur Kindle.** L'e-mail part de `SMTP_USER` (Gmail impose que l'expéditeur soit le compte
   SMTP). Cette adresse doit figurer dans les expéditeurs approuvés d'Amazon. Seule clé nouvelle :
   `KINDLE_TO`.
5. **Figures SVG.** Acceptées, servies uniquement comme `<img>` (un SVG chargé par `<img>`
   n'exécute pas de script) avec `Content-Security-Policy: default-src 'none'; style-src
   'unsafe-inline'` et `nosniff` sur la réponse. Le stockage d'images est étendu à
   `image/svg+xml` pour les seuls articles. Dans l'EPUB, SVG inclus tel quel ; à vérifier sur la
   liseuse.
6. **Version arXiv.** Le HTML est demandé à la même version que le PDF en cache (`<id>vN`) quand
   elle est connue, sinon la dernière, et la version est enregistrée avec l'article. Si le PDF est
   retéléchargé dans une autre version, l'article est reconstruit.
7. **Contenu de l'article.** Titre, auteurs, résumé, corps, notes, annexes et bibliographie : le
   même périmètre que le PDF. Retirés : barre et pied de page arXiv, bannières, boutons de
   signalement.

## Laissé au builder

- Délai de nouvel essai quand le HTML manque (proposition : 7 jours) ; second nettoyage côté
  client ou non.
- Calcul ou non des `rects` PDF pour un surlignage créé dans la vue lecture.
- État affiché pendant le chargement de l'article.
- Un ou plusieurs XHTML dans l'EPUB.

## Non vérifié

- Que `nh3` accepte MathML dans sa liste blanche.
- Le rendu MathML sur la Kindle de l'auteur.
- La proportion de papiers récents du catalogue qui ont une version HTML sur arXiv.
