#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
valider-fiche.py : contrôle un brouillon de « fiche d'analyse » du Daily Brief, puis, avec --deposer, la dépose.

Script autonome, Python 3.8+, bibliothèque standard seulement. Aucun accès réseau, sauf avec --deposer ou
--bilan (un appel HTTPS au projet Supabase du Daily Brief).

Usage :
    python3 valider-fiche.py brouillon.txt            # objet sur la 1re ligne (« Objet: [DB-article] … »), puis le corps
    python3 valider-fiche.py message.eml              # e-mail enregistré (partie texte brut)
    python3 valider-fiche.py exemple-fiche.md         # premier bloc ```text … ``` du fichier
    cat brouillon.txt | python3 valider-fiche.py -    # entrée standard
Options :
    --date AAAA-MM-JJ    date du brief attendue dans l'objet (le lendemain matin)
    --entete-seulement   ne contrôle que l'objet et l'en-tête (pas la structure de la fiche)
    --dump-medias        affiche en JSON la table des médias embarquée (synchronisation avec le dépôt)
    --deposer            après un contrôle sans erreur, dépose la fiche (RPC deposer_fiche) ; --date obligatoire
    --bilan              n'importe aucun fichier : affiche le bilan des dépôts du jour (RPC bilan_fiches) ; --date obligatoire

Dépôt (--deposer, --bilan) : variables d'environnement DEPOT_FICHES_TOKEN (jeton de dépôt) et
SUPABASE_PUBLISHABLE_KEY (clé publique sb_publishable_…, jamais une clé secrète), données par Naïm ;
DEPOT_FICHES_URL remplace l'URL du projet (essais seulement). Le jeton part dans l'en-tête HTTP
X-Depot-Token, jamais dans le corps JSON. La réponse JSON est affichée telle quelle.
    python3 valider-fiche.py brouillon.txt --date AAAA-MM-JJ --deposer
    python3 valider-fiche.py --bilan --date AAAA-MM-JJ

Sortie : « OK … » (code 0) ou la liste des erreurs (code 1) ; « attention : … » n'empêche pas le dépôt.
Code 2 : entrée illisible. Avec --deposer : code 0 si le dépôt est accepté (« ok »: true), 1 si la fiche ou le
dépôt est refusé, 2 si l'appel échoue (réseau, clé, variable absente).

Les contrôles de l'objet et de l'en-tête reproduisent exactement pipeline/articles/parse.ts et
pipeline/articles/run-articles.ts (dépôt daily-brief) ; un test du dépôt vérifie qu'ils restent d'accord.
"""
import email
import email.policy
import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timedelta
from urllib.parse import urlsplit
import urllib.error
import urllib.request

# --- Constantes du dépôt (pipeline/articles/parse.ts, config.ts, pipeline/config/articles.json) ---------------

HEADER_KEYS = ["Source", "Titre", "Auteur", "Date", "Langue", "URL", "Rubrique", "Complet"]
RUBRIQUES = ["politique", "international", "économie", "entreprise", "droit", "tech", "environnement", "culture", "sport"]
# Canaux sans URL d'origine (CHANNELS de parse.ts) : nom affiché et hôtes des liens de session.
CHANNELS = {
    "europresse": ("Europresse", ["europresse.com"]),
    "e-sidoc": ("e-sidoc", ["esidoc.fr"]),
    "cafeyn": ("Cafeyn", ["cafeyn.co", "cafeyn.com"]),
}
MAX_TEXT_CHARS = 60000  # maxTextChars de articles.json : au-delà, la fiche est ignorée (jamais tronquée)
MAX_MESSAGE_BYTES = 1024 * 1024
WRAP_MIN, WRAP_MAX = 50, 80  # unwrapMailLines (parse.ts)

# Structure de la fiche (docs/agent-abonnes/PROMPT-agent-abonnes.md, § Format)
SECTIONS = [
    "Lecture",
    "Résumé",
    "Faits clés",
    "Chiffres clés",
    "Citations",
    "Acteurs et positions",
    "Contexte",
    "Nouveau par rapport à la veille",
    "Divergences et points contestés",
    "Angle prépa ECT",
    "Limites de la fiche",
]
MAX_QUOTES = 3
MAX_QUOTE_WORDS = 30
QUOTE_SHARE = 0.10  # part maximale de l'article citée mot pour mot
SOFT_FICHE_CHARS = 12000

# Médias acceptés : copie de pipeline/config/whitelist.json (domaine, nom affiché, sameAs) et des
# outletAliases de pipeline/config/articles.json. Un test du dépôt vérifie que la copie est à jour.
DOMAINS = [
    ('euronews.com', 'Euronews', None),
    ('aljazeera.com', 'Al Jazeera', None),
    ('sudradio.fr', 'Sud Radio', None),
    ('cbsnews.com', 'CBS News', None),
    ('pbs.org', 'PBS NewsHour', None),
    ('eldiario.es', 'elDiario.es', None),
    ('elsaltodiario.com', 'El Salto', None),
    ('alicanteplaza.es', 'Alicante Plaza', None),
    ('democrata.es', 'Demócrata', None),
    ('infobae.com', 'Infobae', None),
    ('huffingtonpost.fr', 'Le HuffPost', None),
    ('francetvinfo.fr', None, 'franceinfo.fr'),
    ('npr.org', 'NPR', None),
    ('20minutes.fr', '20 Minutes', None),
    ('franceinfo.fr', 'franceinfo', None),
    ('bbc.co.uk', 'BBC News', None),
    ('bbc.com', None, 'bbc.co.uk'),
    ('theguardian.com', 'The Guardian', None),
    ('europapress.es', 'Europa Press', None),
    ('20minutos.es', '20minutos', None),
    ('elconfidencial.com', 'El Confidencial', None),
    ('theconversation.com', 'The Conversation', None),
    ('rfi.fr', 'RFI', None),
    ('france24.com', 'France 24', None),
    ('publicsenat.fr', 'Public Sénat', None),
    ('tf1info.fr', 'TF1info', None),
    ('basta.media', 'Basta!', None),
    ('lavanguardia.com', 'La Vanguardia', None),
    ('newtral.es', 'Newtral', None),
    ('cadenaser.com', 'Cadena SER', None),
    ('bbci.co.uk', None, 'bbc.co.uk'),
    ('thehill.com', 'The Hill', None),
    ('news.sky.com', 'Sky News', None),
    ('lemonde.fr', 'Le Monde', None),
    ('lefigaro.fr', 'Le Figaro', None),
    ('lesechos.fr', 'Les Échos', None),
    ('liberation.fr', 'Libération', None),
    ('lepoint.fr', 'Le Point', None),
    ('latribune.fr', 'La Tribune', None),
    ('ouest-france.fr', 'Ouest-France', None),
    ('la-croix.com', 'La Croix', None),
    ('courrierinternational.com', 'Courrier international', None),
    ('independent.co.uk', 'The Independent', None),
    ('inews.co.uk', 'The i Paper', None),
    ('standard.co.uk', 'Evening Standard', None),
    ('metro.co.uk', 'Metro', None),
    ('apnews.com', 'AP News', None),
    ('politico.eu', 'Politico Europe', None),
    ('elpais.com', 'El País', None),
    ('elmundo.es', 'El Mundo', None),
    ('rtve.es', 'RTVE', None),
    ('dw.com', 'DW', None),
    ('news.google.com', 'Google News', None),
    ('xataka.com', 'Xataka', None),
    ('vozpopuli.com', 'Vozpópuli', None),
    ('articulo14.es', 'Artículo14', None),
    ('rtvc.es', 'RTVC', None),
    ('yorkshireeveningpost.co.uk', 'Yorkshire Evening Post', None),
    ('axios.com', 'Axios', None),
    ('kloshletter.com', 'Kloshletter', None),
    ('hugodecrypte.com', 'HugoDécrypte', None),
    ('leparisien.fr', 'Le Parisien', None),
    ('humanite.fr', "L'Humanité", None),
    ('bfmtv.com', 'BFMTV', None),
    ('reporterre.net', 'Reporterre', None),
    ('abc.es', 'ABC', None),
    ('infolibre.es', 'infoLibre', None),
    ('elperiodico.com', 'El Periódico', None),
    ('publico.es', 'Público', None),
    ('sudouest.fr', 'Sud Ouest', None),
    ('lexpress.fr', "L'Express", None),
    ('lequipe.fr', "L'Équipe", None),
    ('midilibre.fr', 'Midi Libre', None),
    ('nicematin.com', 'Nice-Matin', None),
    ('lanouvellerepublique.fr', 'La Nouvelle République', None),
    ('capital.fr', 'Capital', None),
    ('challenges.fr', 'Challenges', None),
    ('nouvelobs.com', "L'Obs", None),
    ('marianne.net', 'Marianne', None),
    ('slate.fr', 'Slate.fr', None),
    ('nytimes.com', 'The New York Times', None),
    ('wsj.com', 'The Wall Street Journal', None),
    ('washingtonpost.com', 'The Washington Post', None),
    ('cnn.com', 'CNN', None),
    ('nbcnews.com', 'NBC News', None),
    ('bloomberg.com', 'Bloomberg', None),
    ('reuters.com', 'Reuters', None),
    ('afp.com', 'AFP', None),
    ('telegraph.co.uk', 'The Telegraph', None),
    ('ft.com', 'Financial Times', None),
    ('economist.com', 'The Economist', None),
    ('as.com', 'AS', None),
    ('larazon.es', 'La Razón', None),
    ('libertaddigital.com', 'Libertad Digital', None),
    ('ondacero.es', 'Onda Cero', None),
    ('lasexta.com', 'laSexta', None),
    ('mundodeportivo.com', 'Mundo Deportivo', None),
    ('eleconomista.es', 'elEconomista', None),
    ('expansion.com', 'Expansión', None),
    ('elespanol.com', 'El Español', None),
    ('cope.es', 'COPE', None),
    ('heraldo.es', 'Heraldo de Aragón', None),
    ('lne.es', 'La Nueva España', None),
    ('lopinion.fr', "L'Opinion", None),
    ('mediapart.fr', 'Mediapart', None),
    ('telerama.fr', 'Télérama', None),
    ('parismatch.com', 'Paris Match', None),
    ('valeursactuelles.com', 'Valeurs actuelles', None),
    ('lejdd.fr', 'Le JDD', None),
    ('monde-diplomatique.fr', 'Le Monde diplomatique', None),
    ('alternatives-economiques.fr', 'Alternatives Économiques', None),
    ('politis.fr', 'Politis', None),
    ('lesinrocks.com', 'Les Inrockuptibles', None),
    ('lecanardenchaine.fr', 'Le Canard enchaîné', None),
    ('le1hebdo.fr', 'Le 1', None),
    ('lavoixdunord.fr', 'La Voix du Nord', None),
    ('leprogres.fr', 'Le Progrès', None),
    ('ledauphine.com', 'Le Dauphiné libéré', None),
    ('letelegramme.fr', 'Le Télégramme', None),
    ('ladepeche.fr', 'La Dépêche du Midi', None),
    ('dna.fr', "Dernières Nouvelles d'Alsace", None),
    ('estrepublicain.fr', "L'Est Républicain", None),
    ('republicain-lorrain.fr', 'Le Républicain lorrain', None),
    ('laprovence.com', 'La Provence', None),
    ('lalsace.fr', "L'Alsace", None),
    ('lamontagne.fr', 'La Montagne', None),
    ('courrier-picard.fr', 'Courrier picard', None),
    ('usinenouvelle.com', "L'Usine Nouvelle", None),
    ('lenouveleconomiste.fr', 'Le Nouvel Économiste', None),
    ('lagazettedescommunes.com', 'La Gazette des communes', None),
    ('acteurspublics.fr', 'Acteurs publics', None),
    ('contexte.com', 'Contexte', None),
    ('mieuxvivre-votreargent.fr', 'Mieux Vivre Votre Argent', None),
    ('sciencesetavenir.fr', 'Sciences et Avenir', None),
    ('science-et-vie.com', 'Science & Vie', None),
    ('pourlascience.fr', 'Pour la Science', None),
    ('numerama.com', 'Numerama', None),
    ('01net.com', '01net', None),
    ('lesnumeriques.com', 'Les Numériques', None),
    ('usbeketrica.com', 'Usbek & Rica', None),
    ('philomag.com', 'Philosophie Magazine', None),
    ('lhistoire.fr', "L'Histoire", None),
    ('geo.fr', 'GEO', None),
    ('elle.fr', 'Elle', None),
    ('lejournaldesarts.fr', 'Le Journal des Arts', None),
    ('beauxarts.com', 'Beaux Arts Magazine', None),
    ('premiere.fr', 'Première', None),
    ('sofoot.com', 'So Foot', None),
    ('francefootball.fr', 'France Football', None),
    ('jeuneafrique.com', 'Jeune Afrique', None),
    ('europe1.fr', 'Europe 1', None),
    ('rtl.fr', 'RTL', None),
    ('lci.fr', 'LCI', None),
    ('cnews.fr', 'CNews', None),
    ('arte.tv', 'ARTE', None),
    ('lesoir.be', 'Le Soir', None),
    ('letemps.ch', 'Le Temps', None),
    ('ledevoir.com', 'Le Devoir', None),
    ('latimes.com', 'Los Angeles Times', None),
    ('usatoday.com', 'USA Today', None),
    ('theatlantic.com', 'The Atlantic', None),
    ('newyorker.com', 'The New Yorker', None),
    ('time.com', 'TIME', None),
    ('newsweek.com', 'Newsweek', None),
    ('foreignaffairs.com', 'Foreign Affairs', None),
    ('foreignpolicy.com', 'Foreign Policy', None),
    ('politico.com', 'Politico', None),
    ('bostonglobe.com', 'The Boston Globe', None),
    ('chicagotribune.com', 'Chicago Tribune', None),
    ('forbes.com', 'Forbes', None),
    ('fortune.com', 'Fortune', None),
    ('businessinsider.com', 'Business Insider', None),
    ('cnbc.com', 'CNBC', None),
    ('barrons.com', "Barron's", None),
    ('abcnews.go.com', 'ABC News', None),
    ('foxnews.com', 'Fox News', None),
    ('vox.com', 'Vox', None),
    ('wired.com', 'WIRED', None),
    ('technologyreview.com', 'MIT Technology Review', None),
    ('scientificamerican.com', 'Scientific American', None),
    ('theverge.com', 'The Verge', None),
    ('propublica.org', 'ProPublica', None),
    ('thenation.com', 'The Nation', None),
    ('nationalreview.com', 'National Review', None),
    ('harpers.org', "Harper's Magazine", None),
    ('nybooks.com', 'The New York Review of Books', None),
    ('thetimes.com', 'The Times', None),
    ('dailymail.co.uk', 'Daily Mail', None),
    ('mirror.co.uk', 'Daily Mirror', None),
    ('express.co.uk', 'Daily Express', None),
    ('thesun.co.uk', 'The Sun', None),
    ('spectator.co.uk', 'The Spectator', None),
    ('newstatesman.com', 'New Statesman', None),
    ('prospectmagazine.co.uk', 'Prospect', None),
    ('lrb.co.uk', 'London Review of Books', None),
    ('newscientist.com', 'New Scientist', None),
    ('nature.com', 'Nature', None),
    ('scotsman.com', 'The Scotsman', None),
    ('heraldscotland.com', 'The Herald', None),
    ('cityam.com', 'City A.M.', None),
    ('itv.com', 'ITV News', None),
    ('cincodias.elpais.com', 'Cinco Días', None),
    ('marca.com', 'Marca', None),
    ('sport.es', 'Sport', None),
    ('elcorreo.com', 'El Correo', None),
    ('diariovasco.com', 'Diario Vasco', None),
    ('lavozdegalicia.es', 'La Voz de Galicia', None),
    ('lasprovincias.es', 'Las Provincias', None),
    ('levante-emv.com', 'Levante-EMV', None),
    ('diariodesevilla.es', 'Diario de Sevilla', None),
    ('diariodecadiz.es', 'Diario de Cádiz', None),
    ('ideal.es', 'Ideal', None),
    ('diariosur.es', 'Diario Sur', None),
    ('elnortedecastilla.es', 'El Norte de Castilla', None),
    ('diariodenavarra.es', 'Diario de Navarra', None),
    ('diariodemallorca.es', 'Diario de Mallorca', None),
    ('farodevigo.es', 'Faro de Vigo', None),
    ('eldiariomontanes.es', 'El Diario Montañés', None),
    ('diariodeleon.es', 'Diario de León', None),
    ('hoy.es', 'Hoy', None),
    ('canarias7.es', 'Canarias7', None),
    ('laprovincia.es', 'La Provincia', None),
    ('eldia.es', 'El Día', None),
    ('informacion.es', 'Información', None),
    ('ara.cat', 'Ara', None),
    ('elnacional.cat', 'El Nacional', None),
    ('elplural.com', 'El Plural', None),
    ('theobjective.com', 'The Objective', None),
    ('elconfidencialdigital.com', 'El Confidencial Digital', None),
    ('eldebate.com', 'El Debate', None),
    ('elindependiente.com', 'El Independiente', None),
    ('lainformacion.com', 'La Información', None),
    ('economiadigital.es', 'Economía Digital', None),
    ('huffingtonpost.es', 'El HuffPost', None),
    ('ctxt.es', 'CTXT', None),
    ('elcultural.com', 'El Cultural', None),
    ('jotdown.es', 'Jot Down', None),
    ('antena3.com', 'Antena 3 Noticias', None),
    ('telecinco.es', 'Telecinco', None),
    ('cuatro.com', 'Cuatro', None),
    ('project-syndicate.org', 'Project Syndicate', None),
]
ALIASES = {
    'Le Monde.fr': 'lemonde.fr',
    'Le Figaro.fr': 'lefigaro.fr',
    'Les Echos.fr': 'lesechos.fr',
    'Libération.fr': 'liberation.fr',
    "Aujourd'hui en France": 'leparisien.fr',
    'Le Nouvel Obs': 'nouvelobs.com',
    'Le Nouvel Observateur': 'nouvelobs.com',
    'New York Times': 'nytimes.com',
    'Wall Street Journal': 'wsj.com',
    'Washington Post': 'washingtonpost.com',
    'Agence France-Presse': 'afp.com',
    'Ouest France': 'ouest-france.fr',
    'Le Journal du Dimanche': 'lejdd.fr',
    'Les Inrocks': 'lesinrocks.com',
    'DNA': 'dna.fr',
    'Le Dauphiné': 'ledauphine.com',
    'La Dépêche': 'ladepeche.fr',
    'Le Figaro Magazine': 'lefigaro.fr',
    'M le magazine du Monde': 'lemonde.fr',
    'Les Echos Week-End': 'lesechos.fr',
    'La Tribune Dimanche': 'latribune.fr',
    'The Sunday Times': 'thetimes.com',
    'The Daily Telegraph': 'telegraph.co.uk',
    'The Sunday Telegraph': 'telegraph.co.uk',
    'The Mirror': 'mirror.co.uk',
    'The Mail on Sunday': 'dailymail.co.uk',
    'El Huffington Post': 'huffingtonpost.es',
}

# --- Équivalents JavaScript ------------------------------------------------------------------------------------

# String.prototype.trim() de JavaScript retire aussi U+FEFF (BOM) et les espaces Unicode.
_JS_WS = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def js_trim(s):
    return s.strip(_JS_WS)


def js_len(s):
    """Longueur JavaScript (unités UTF-16)."""
    return len(s.encode("utf-16-le")) // 2


def is_iso_date(s):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return False
    try:
        datetime.strptime(s, "%Y-%m-%d")
        return True
    except ValueError:
        return False


def fold(s):
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if not unicodedata.category(c).startswith("M"))
    s = re.sub(r"[’‘ʼ`´]", "'", s)
    s = re.sub(r"\s+", " ", s)
    return js_trim(s).lower()


# --- Objet (parseSubject) ---------------------------------------------------------------------------------------


def parse_subject(subject):
    m = re.fullmatch(r"\[DB-article\] (\d{4}-\d{2}-\d{2}) · (.+)", js_trim(subject), re.S)
    if not m or not is_iso_date(m.group(1)):
        return None
    rest = m.group(2)
    if js_trim(rest).lower() == "bilan":
        return {"date": m.group(1), "bilan": True}
    parts = rest.split(" · ")
    if len(parts) < 2 or any(js_trim(p) == "" for p in parts):
        return None
    return {"date": m.group(1), "bilan": False}


# --- En-tête (parseArticleText) ---------------------------------------------------------------------------------

_KV = re.compile(r"^([A-Za-z\u00c0-\u00ff]+):[ \t]*(.*?)\s*$")


def url_ok(url):
    if not re.match(r"^https://", url, re.I):
        return False
    try:
        u = urlsplit(url)
    except ValueError:
        return False
    return bool(u.hostname) and not re.search(r"\s", url)


def parse_article_text(raw):
    """Renvoie (header, body) ou lève ValueError(raison), comme parseArticleText."""
    lines = re.sub(r"\r\n?", "\n", raw).split("\n")
    i = 0
    while i < len(lines) and js_trim(lines[i]) == "":
        i += 1
    values = {}
    while i < len(lines):
        line = lines[i]
        if js_trim(line) == "---":
            break
        kv = _KV.match(line)
        if not kv:
            raise ValueError("ligne d’en-tête illisible : « %s »" % line[:60])
        key = kv.group(1)
        if key not in HEADER_KEYS:
            raise ValueError("clé inconnue : %s" % key)
        if key in values:
            raise ValueError("clé en double : %s" % key)
        values[key] = kv.group(2)
        i += 1
    if i >= len(lines):
        raise ValueError("séparateur --- absent")
    missing = [k for k in HEADER_KEYS if not values.get(k)]
    if missing:
        raise ValueError("clé absente ou vide : %s" % ", ".join(missing))
    v = values
    if not is_iso_date(v["Date"]):
        raise ValueError("Date « %s » (AAAA-MM-JJ attendu)" % v["Date"])
    lang = v["Langue"].lower()
    if lang not in ("fr", "en", "es"):
        raise ValueError("Langue « %s » (fr, en ou es)" % v["Langue"])
    rubric = v["Rubrique"].lower()
    if rubric not in RUBRIQUES:
        raise ValueError("Rubrique « %s » hors liste" % v["Rubrique"])
    complete = v["Complet"].lower()
    if complete not in ("oui", "non"):
        raise ValueError("Complet « %s » (oui ou non)" % v["Complet"])
    url = v["URL"]
    url_channel = channel_word(url)
    if not url_channel and not url_ok(url):
        raise ValueError("URL « %s » (https://…, europresse, e-sidoc ou cafeyn)" % url[:80])
    body_lines = lines[i + 1:]
    while body_lines and js_trim(body_lines[0]) == "":
        body_lines.pop(0)
    while body_lines and js_trim(body_lines[-1]) == "":
        body_lines.pop()
    if not body_lines:
        raise ValueError("texte vide")
    header = {
        "source": v["Source"],
        "title": v["Titre"],
        "author": v["Auteur"],
        "date": v["Date"],
        "lang": lang,
        "url": url_channel or url,
        "rubric": rubric,
        "complete": complete == "oui",
    }
    return header, "\n".join(body_lines)


_BLOCK_START = re.compile(r"^(?:[-*•>#]|\d+[.)]\s)")


def unwrap_mail_lines(text):
    """unwrapMailLines (parse.ts) : recolle les lignes repliées par un client mail."""
    out = []
    wrapping = False
    for line in text.split("\n"):
        if wrapping and out and js_trim(line) != "" and not _BLOCK_START.match(js_trim(line)):
            out[-1] = out[-1].rstrip(_JS_WS) + " " + js_trim(line)
        else:
            out.append(line)
        n = js_len(line.rstrip(_JS_WS))
        wrapping = js_trim(line) != "" and WRAP_MIN <= n <= WRAP_MAX
    return "\n".join(out)


# --- Médias (resolveOutlet, lookupDomain, outletOf) -------------------------------------------------------------


def lookup_domain(host):
    host = host.lower()
    if host.startswith("www."):
        host = host[4:]
    found = [d for d in DOMAINS if host == d[0] or host.endswith("." + d[0])]
    found.sort(key=lambda d: -len(d[0]))
    return found[0] if found else None


def registrable(host):
    """Domaine enregistrable (outletKey de pipeline/lib/url.ts) : utilisé seulement pour les messages."""
    if host.startswith("www."):
        host = host[4:]
    parts = host.split(".")
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in ("co", "com", "gob", "gouv", "gov", "org", "ac", "net"):
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def outlet_key(entry):
    domain, _outlet, same_as = entry
    if same_as:
        for d in DOMAINS:
            if d[0] == same_as:
                return d[0]
    return domain


def channel_word(s):
    w = js_trim(s).lower()
    if w == "europresse":
        return "europresse"
    if w in ("e-sidoc", "esidoc"):
        return "e-sidoc"
    if w == "cafeyn":
        return "cafeyn"
    return None


_VIA = re.compile(r"\s*\(\s*via\s+([^()]+?)\s*\)\s*$", re.I)


def channel_of(source):
    m = _VIA.search(source)
    return channel_word(m.group(1)) if m else None


def outlet_name_of(source):
    s = _VIA.sub("", source) if channel_of(source) else source
    return js_trim(re.sub(r"\s+", " ", s))


def slug_of(name):
    """slugOf (pipeline/lib/portal.ts)."""
    s = unicodedata.normalize("NFD", name)
    s = "".join(c for c in s if not unicodedata.category(c).startswith("M")).lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s[:60].rstrip("-")


def channel_of_host(host):
    for c, (_name, hosts) in CHANNELS.items():
        if any(host == h or host.endswith("." + h) for h in hosts):
            return c
    return None


def resolve_outlet(source):
    name = fold(outlet_name_of(source))
    if not name:
        return None
    entry = next((d for d in DOMAINS if (d[1] is not None and fold(d[1]) == name) or d[0] == name), None)
    alias = next((v for k, v in ALIASES.items() if fold(k) == name), None)
    domain = entry[0] if entry else alias
    if not domain:
        return None
    e = lookup_domain(domain)
    return outlet_key(e) if e else None


# --- Lecture de l'entrée ----------------------------------------------------------------------------------------


def read_input(path):
    """Renvoie (objet, corps, notes)."""
    notes = []
    if path == "-":
        raw = sys.stdin.buffer.read()
        kind = "txt"
    else:
        with open(path, "rb") as f:
            raw = f.read()
        kind = "eml" if path.lower().endswith(".eml") else ("md" if path.lower().endswith(".md") else "txt")
    if kind == "eml":
        msg = email.message_from_bytes(raw, policy=email.policy.default)
        subject = str(msg.get("subject", ""))
        part = msg.get_body(preferencelist=("plain",))
        if part is None:
            raise ValueError("e-mail sans partie texte brut")
        return subject, part.get_content(), notes, len(raw)
    text = raw.decode("utf-8")
    if kind == "md":
        m = re.search(r"^```text[ \t]*\n(.*?)^```[ \t]*$", text, re.S | re.M)
        if not m:
            raise ValueError("aucun bloc ```text … ``` dans le fichier .md")
        text = m.group(1)
    lines = re.sub(r"\r\n?", "\n", text).split("\n")
    i = 0
    while i < len(lines) and js_trim(lines[i]) == "":
        i += 1
    if i >= len(lines):
        raise ValueError("entrée vide")
    first = js_trim(lines[i])
    m = re.match(r"^(?:Objet|Subject)\s*:\s*(.*)$", first)
    if m:
        subject = m.group(1)
    elif first.startswith("[DB-article]"):
        subject = first
    else:
        raise ValueError("objet absent : la première ligne doit être « Objet: [DB-article] AAAA-MM-JJ · Source · Titre »")
    body = "\n".join(lines[i + 1:])
    return subject, body, notes, len(raw)


# --- Structure de la fiche --------------------------------------------------------------------------------------

_SPAN_PATTERNS = [
    re.compile(r"«([^«»\n]+)»"),
    re.compile(r"“([^“”\n]+)”"),
    re.compile(r'(?<![^\W_])"([^"\n]+)"(?![^\W_])'),  # comme quotes.ts : ni lettre ni chiffre autour
    re.compile(r"„([^„“”\n]+)[“”]"),
]
_QUOTE_CHARS = re.compile(r"[«»“”„‟\"‹›]")
_MONTHS = (
    "janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre|"
    "january|february|march|april|may|june|july|august|september|october|november|december|"
    "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre"
)
_NUMBER = re.compile(r"\d+(?:[  \u202f.,']\d+)*")


def spans(line):
    out = []
    odd_straight = line.count('"') % 2 == 1
    for i, pat in enumerate(_SPAN_PATTERNS):
        if i == 2 and odd_straight:
            continue
        for m in pat.finditer(line):
            out.append(m)
    return out


def words(s):
    return [w for w in re.split(r"[^\w']+", s) if w]


def split_sections(body):
    """Renvoie (sections dans l'ordre [(titre, lignes)], lignes avant la première section)."""
    sections = []
    before = []
    cur = None
    for line in body.split("\n"):
        m = re.match(r"^##\s+(.+?)\s*$", line)
        if m:
            cur = (m.group(1), [])
            sections.append(cur)
        elif cur is None:
            before.append(line)
        else:
            cur[1].append(line)
    return sections, before


def number_tokens(text, ignore_dates=True):
    """Nombres d'un texte (chiffres seulement, séparateurs retirés), hors années, jours de date et ordinaux."""
    out = []
    for m in _NUMBER.finditer(text):
        tok = m.group(0)
        digits = re.sub(r"\D", "", tok)
        after = text[m.end():m.end() + 14]
        before = text[max(0, m.start() - 14):m.start()]
        if ignore_dates:
            if re.fullmatch(r"(19|20)\d\d", tok):
                continue
            if re.match(r"^\s*(?:er|ère|re|e|ème|st|nd|rd|th|º|ª)\b", after, re.I) or re.match(r"^(?:er|ère|e|ème)\b", after):
                continue
            if re.match(r"^\s+(?:%s)\b" % _MONTHS, after, re.I) or re.search(r"\b(?:%s)\s+$" % _MONTHS, before, re.I):
                continue
            if re.match(r"^\s?[hH]\d{0,2}\b", after) or re.search(r"\d\s?[hH]$", before):
                continue  # heure : 14 h, 14h30
        out.append(digits)
    return out


# Verbe d'attribution d'une citation : il suit la langue de la fiche (« Langue: »), jamais le français par défaut.
ATTRIBUTION_VERB = {"fr": "a déclaré", "en": "said", "es": "dijo"}
ATTRIBUTION_WORDS = {
    "fr": ["a déclaré", "a dit", "a affirmé", "a ajouté", "a expliqué", "a estimé", "a assuré", "a prévenu", "selon"],
    "en": ["said", "says", "told", "added", "according to"],
    "es": ["dijo", "declaró", "afirmó", "añadió", "explicó", "aseguró", "según"],
}


def attribution_in_other_language(text, lang):
    """Premier verbe d'attribution d'une autre langue que celle de la fiche, ou None."""
    for other, verbs in ATTRIBUTION_WORDS.items():
        if other == lang:
            continue
        for v in verbs:
            if re.search(r"(?<![^\W_])" + re.escape(v) + r"(?![^\W_])", text, re.I):
                return v
    return None


def check_fiche(header, body, errors, warnings):
    sections, before = split_sections(body)
    if any(js_trim(l) for l in before):
        warnings.append("texte avant la première section « ## Lecture » (ignoré par le contrôle)")
    titles = [t for t, _ in sections]
    for t in titles:
        if t not in SECTIONS:
            warnings.append("section inconnue : « ## %s »" % t)
    for t in SECTIONS:
        n = titles.count(t)
        if n == 0:
            errors.append("section manquante : « ## %s »" % t)
        elif n > 1:
            errors.append("section en double : « ## %s »" % t)
    known = [t for t in titles if t in SECTIONS]
    if not errors and known != SECTIONS:
        errors.append("sections dans le désordre (ordre attendu : %s)" % ", ".join(SECTIONS))
    content = {t: "\n".join(lines).strip() for t, lines in sections if t in SECTIONS}
    for t, c in content.items():
        if not c:
            errors.append("section vide : « ## %s » (écrire « Aucun. » ou « Rien de nouveau. » plutôt que rien)" % t)

    if re.search(r"<[^<>\n]{1,80}>", body):
        errors.append("gabarit non rempli : il reste un champ <…> à remplir")
    for k in ("source", "title", "author"):
        if re.search(r"<[^<>\n]{1,80}>", header[k]):
            errors.append("gabarit non rempli : en-tête %s" % k)

    # Guillemets : réservés aux citations exactes de la section Citations.
    for t, lines in sections:
        if t == "Citations":
            continue
        for line in lines:
            if _QUOTE_CHARS.search(line):
                errors.append("guillemets hors de « ## Citations » (section « %s ») : « %s » ; les guillemets sont réservés aux citations exactes" % (t, js_trim(line)[:70]))

    # Lecture : longueur de l'article.
    lecture = content.get("Lecture", "")
    article_words = None
    m = re.search(r"environ\s+(\d[\d  \u202f.]*)\s+mots", lecture)
    if m:
        article_words = int(re.sub(r"\D", "", m.group(1)))
    elif "Lecture" in content:
        warnings.append("longueur de l'article non indiquée (« Longueur : environ N mots » dans « ## Lecture ») : la part citée n'est pas contrôlée")

    # Citations.
    quotes = []
    cit_lines = [l for t, ls in sections if t == "Citations" for l in ls]
    prev_quote = False
    for line in cit_lines:
        s = js_trim(line)
        if not s:
            prev_quote = False
            continue
        sp = spans(s)
        if not sp:
            if not re.match(r"^aucune\b", s, re.I):
                errors.append("ligne de « ## Citations » sans citation entre guillemets : « %s »" % s[:70])
            prev_quote = False
            continue
        if prev_quote:
            errors.append("deux citations sans ligne vide entre elles : une citation par paragraphe")
        prev_quote = True
        if len(sp) > 1:
            errors.append("plusieurs passages entre guillemets sur une ligne : une seule citation par ligne (« %s »)" % s[:70])
        inner = sp[0].group(1)
        w = words(inner)
        if len(w) < 3 or len(js_trim(inner)) < 15:
            errors.append("citation trop courte (3 mots et 15 caractères au moins) : « %s »" % js_trim(inner)[:60])
        if len(w) > MAX_QUOTE_WORDS:
            errors.append("citation de %d mots (%d au plus) : « %s… »" % (len(w), MAX_QUOTE_WORDS, js_trim(inner)[:50]))
        outside = s[: sp[0].start()] + " " + s[sp[0].end():]
        if not re.search(r"\b[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'’\-]+", outside):
            errors.append("citation sans orateur nommé sur la même ligne : « %s »" % s[:70])
        foreign = attribution_in_other_language(outside, header["lang"])
        if foreign:
            warnings.append("verbe d’attribution « %s » dans une fiche en « %s » : écrire « %s » (le verbe suit la langue de la fiche)" % (foreign, header["lang"], ATTRIBUTION_VERB[header["lang"]]))
        quotes.append(len(w))
    if header["complete"] and len(quotes) == 0 and not re.search(r"^aucune\b", content.get("Citations", ""), re.I | re.M):
        errors.append("aucune citation : en donner 1 à 3, ou écrire « Aucune citation exacte retenue. »")
    if len(quotes) > MAX_QUOTES:
        errors.append("%d citations (%d au plus)" % (len(quotes), MAX_QUOTES))
    if not header["complete"] and quotes:
        errors.append("Complet: non : aucune citation (l'article n'a pas été lu en entier)")
    if article_words and quotes and sum(quotes) > QUOTE_SHARE * article_words:
        errors.append("citations : %d mots pour un article d'environ %d mots (moins de 10 %% exigé)" % (sum(quotes), article_words))

    # Chiffres clés.
    chiffres = content.get("Chiffres clés", "")
    items = [js_trim(l) for l in chiffres.split("\n") if js_trim(l)]
    figure_items = [l for l in items if l.startswith("- ")]
    if items and not figure_items and not re.match(r"^aucun\b", items[0], re.I):
        errors.append("« ## Chiffres clés » : une ligne « - valeur · ce que c'est · date ou période · source » par chiffre, ou « Aucun chiffre. »")
    for l in items:
        if not l.startswith("- ") and not re.match(r"^aucun\b", l, re.I):
            errors.append("« ## Chiffres clés » : ligne hors liste « %s »" % l[:60])
    for l in figure_items:
        parts = [p.strip() for p in l[2:].split(" · ")]
        if len(parts) < 4 or any(not p for p in parts):
            errors.append("chiffre clé incomplet (valeur · ce que c'est · date ou période · source) : « %s »" % l[:70])
        elif not re.search(r"\d", parts[0]):
            errors.append("chiffre clé sans nombre en tête : « %s »" % l[:70])
    if not header["complete"] and figure_items:
        errors.append("Complet: non : aucun chiffre clé (l'article n'a pas été lu en entier)")
    known_numbers = set(number_tokens(chiffres, ignore_dates=False))
    for t, level in (("Résumé", errors), ("Faits clés", warnings), ("Acteurs et positions", warnings), ("Nouveau par rapport à la veille", warnings)):
        for n in number_tokens(content.get(t, "")):
            if n not in known_numbers:
                level.append("le nombre %s de « ## %s » n'est pas dans « ## Chiffres clés »" % (n, t))

    resume = content.get("Résumé", "")
    if resume and len(resume) < 250:
        warnings.append("résumé très court (%d caractères ; 4 à 8 phrases attendues)" % len(resume))
    if len(body) > SOFT_FICHE_CHARS:
        warnings.append("fiche de %d caractères : une fiche, pas un article (visée : 2 500 à 8 000)" % len(body))


# --- Programme --------------------------------------------------------------------------------------------------


def validate(subject, body_raw, size, date=None, header_only=False):
    errors, warnings = [], []
    if size > MAX_MESSAGE_BYTES:
        errors.append("message trop lourd (plus de %d octets)" % MAX_MESSAGE_BYTES)
    subj = parse_subject(subject)
    if not subj:
        errors.append("objet illisible : « %s » (attendu : [DB-article] AAAA-MM-JJ · Source · Titre, ou · bilan)" % subject[:80])
        return errors, warnings, None
    if date and subj["date"] != date:
        errors.append("objet daté du %s (attendu : %s)" % (subj["date"], date))
    if subj["bilan"]:
        return errors, warnings, "bilan du %s" % subj["date"]
    try:
        header, body = parse_article_text(body_raw)
    except ValueError as e:
        errors.append("en-tête illisible : %s" % e)
        return errors, warnings, None
    unwrapped = unwrap_mail_lines(body)
    if unwrapped != body:
        warnings.append("lignes repliées détectées (client mail) : brief:articles les recollera ; préférer une ligne par paragraphe")
    body = unwrapped
    if header["date"] > subj["date"]:
        errors.append("article daté du %s (après le brief du %s)" % (header["date"], subj["date"]))
    else:
        d_minus_2 = (datetime.strptime(subj["date"], "%Y-%m-%d") - timedelta(days=2)).strftime("%Y-%m-%d")
        if header["date"] < d_minus_2:
            warnings.append("article paru le %s, avant D-2 (%s) : à ne garder que pour une grande analyse ; préférer les articles de D-1 ou de la nuit" % (header["date"], d_minus_2))
    if js_len(body) > MAX_TEXT_CHARS:
        errors.append("texte trop long (%d caractères, %d au plus ; jamais tronqué)" % (js_len(body), MAX_TEXT_CHARS))
    source = header["source"]
    channel = channel_of(source)
    named = resolve_outlet(source)
    url = header["url"]
    https = url.startswith("https://")
    host = (urlsplit(url).hostname or "").lower() if https else ""
    session_link = channel_of_host(host) if https else None
    url_channel = session_link if https else url
    if url_channel:
        cname = CHANNELS[url_channel][0]
        if channel != url_channel:
            errors.append("URL « %s » pour une source hors %s (écrire « <Média> (via %s) »)" % (url_channel, cname, cname))
        elif not named:
            name = outlet_name_of(source)[:60]
            if not slug_of(name):
                errors.append("média illisible : « %s »" % source[:60])
            else:
                warnings.append("média « %s » hors liste, sans URL d'origine : accepté (URL stable %s, édition d'après la langue) ; donner l'URL https d'origine si tu la connais" % (name, cname))
        elif session_link:
            warnings.append("lien %s (lié à la session) : écrire plutôt « URL: %s »" % (cname, url_channel))
    else:
        entry = lookup_domain(host)
        by_url = outlet_key(entry) if entry else registrable(host)
        if named and named != by_url:
            errors.append("URL d’un autre média (%s pour %s)" % (by_url, named))
        elif not named and entry:
            warnings.append("média « %s » inconnu, identifié par son URL (%s)" % (source[:60], by_url))
        elif not named:
            if not outlet_name_of(source):
                errors.append("Source vide")
            else:
                warnings.append("média « %s » hors liste blanche, identifié par son URL (%s) : accepté, mais vérifier le nom et l'URL" % (outlet_name_of(source)[:60], by_url))
    if not header_only:
        check_fiche(header, body, errors, warnings)
    return errors, warnings, "%s · %s" % (source, header["title"])


# --- Dépôt dans Supabase (docs/agent-abonnes/PROMPT-agent-abonnes.md, §7) ----------------------------------------

PROJECT_URL = "https://bgpklngqcjdiphqzmtoz.supabase.co"
DEPOT_TIMEOUT_S = 30


def rpc_url(fn):
    base = os.environ.get("DEPOT_FICHES_URL", "").strip() or PROJECT_URL
    parts = urlsplit(base)
    local = parts.hostname in ("localhost", "127.0.0.1")
    if parts.scheme != "https" and not (parts.scheme == "http" and local):
        raise ValueError("URL du projet : https obligatoire")
    return base.rstrip("/") + "/rest/v1/rpc/" + fn


def call_rpc(fn, payload, depot_token=None):
    """POST JSON sur une fonction SQL ; renvoie (statut HTTP, corps décodé ou texte).

    Le jeton de dépôt part dans l'en-tête X-Depot-Token (voie principale depuis 0007_jeton_entete.sql),
    jamais dans le corps : le corps ne contient que p_date, p_subject, p_body.
    """
    key = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip()
    if not key:
        raise ValueError("SUPABASE_PUBLISHABLE_KEY absente (clé publique sb_publishable_…, donnée par Naïm)")
    if key.startswith("sb_secret_"):
        raise ValueError("SUPABASE_PUBLISHABLE_KEY est une clé secrète : n'utiliser que la clé publique (sb_publishable_…)")
    headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json"}
    if depot_token:
        headers["X-Depot-Token"] = depot_token
    req = urllib.request.Request(
        rpc_url(fn),
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=DEPOT_TIMEOUT_S) as res:
            status, raw = res.status, res.read(1_000_000)
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read(100_000)
    text = raw.decode("utf-8", "replace")
    try:
        return status, json.loads(text)
    except ValueError:
        return status, text


def token():
    t = os.environ.get("DEPOT_FICHES_TOKEN", "").strip()
    if not t:
        raise ValueError("DEPOT_FICHES_TOKEN absente (jeton de dépôt, donné par Naïm)")
    return t


def show_response(status, data):
    print("réponse (HTTP %d) :" % status)
    print(json.dumps(data, ensure_ascii=False, indent=2) if not isinstance(data, str) else data[:2000])


def deposer(subject, body, date):
    # Corps déposé : le brouillon sans ses lignes vides de tête ni ses blancs de fin (l'en-tête vient en premier).
    body = re.sub(r"^(?:[ \t]*\n)+", "", body).rstrip()
    try:
        status, data = call_rpc("deposer_fiche", {"p_date": date, "p_subject": subject, "p_body": body}, depot_token=token())
    except (ValueError, OSError) as e:
        print("dépôt impossible : %s" % e)
        return 2
    show_response(status, data)
    if status != 200 or not isinstance(data, dict):
        return 2
    return 0 if data.get("ok") is True else 1


def bilan(date):
    try:
        status, data = call_rpc("bilan_fiches", {"p_date": date}, depot_token=token())
    except (ValueError, OSError) as e:
        print("bilan impossible : %s" % e)
        return 2
    show_response(status, data)
    if status != 200 or not isinstance(data, dict):
        return 2
    return 0 if data.get("ok") is True else 1


def main(argv):
    args = argv[1:]
    date = None
    header_only = False
    deposit = False
    want_bilan = False
    path = None
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--date":
            date = args[i + 1] if i + 1 < len(args) else ""
            if not is_iso_date(date):
                print("--date : AAAA-MM-JJ attendu", file=sys.stderr)
                return 2
            i += 2
            continue
        if a == "--entete-seulement":
            header_only = True
        elif a == "--deposer":
            deposit = True
        elif a == "--bilan":
            want_bilan = True
        elif a == "--dump-medias":
            print(json.dumps({"domains": [list(d) for d in DOMAINS], "aliases": ALIASES}, ensure_ascii=False))
            return 0
        elif a in ("-h", "--help"):
            print(__doc__)
            return 0
        elif path is None:
            path = a
        else:
            print("un seul fichier à la fois", file=sys.stderr)
            return 2
        i += 1
    if (deposit or want_bilan) and date is None:
        print("--deposer et --bilan demandent --date AAAA-MM-JJ (date D du brief)", file=sys.stderr)
        return 2
    if want_bilan:
        return bilan(date)
    if path is None:
        print(__doc__, file=sys.stderr)
        return 2
    if deposit and header_only:
        print("--deposer contrôle la fiche entière : ne pas l'associer à --entete-seulement", file=sys.stderr)
        return 2
    try:
        subject, body, _notes, size = read_input(path)
    except (OSError, ValueError, UnicodeDecodeError) as e:
        print("entrée illisible : %s" % e)
        return 2
    errors, warnings, label = validate(subject, body, size, date, header_only)
    if errors:
        print("ERREURS (%d) :" % len(errors))
        for e in errors:
            print("- " + e)
    else:
        print("OK : %s" % label)
    for w in warnings:
        print("attention : " + w)
    if errors:
        if deposit:
            print("rien n'est déposé : corriger les erreurs, puis relancer")
        return 1
    if deposit:
        return deposer(js_trim(subject), body, date)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
