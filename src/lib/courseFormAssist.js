/**
 * Hilfen für das vereinfachte Kursformular:
 *  - Kategorie-Schnellsuche ("Töpfern" → Typ / Bereich / Spezialgebiet)
 *  - automatische Suchbegriffe, wenn der Anbieter keine eingibt
 *
 * Bewusst ohne React, damit die Logik direkt testbar ist.
 */

export const KEYWORDS_MAX_LENGTH = 250;
export const AUTO_KEYWORDS_MIN = 5;
export const AUTO_KEYWORDS_MAX = 8;

/** Kleinschreibung, Umlaute vereinheitlicht, Akzente entfernt. */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * @param {Array<{type, typeLabel, area, areaLabel, specialty, focus?}>} entries
 *        Eine Zeile pro Spezialgebiet (und optional pro Fokus).
 * @param {string} query
 * @returns {Array} beste Treffer, je Kombination nur einmal
 */
export function searchCategoryEntries(entries, query, limit = 6) {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length < 2 || !Array.isArray(entries)) return [];
  const tokens = normalizedQuery.split(' ').filter(Boolean);

  const scored = [];
  for (const entry of entries) {
    const specialty = normalizeSearchText(entry.specialty);
    const focus = normalizeSearchText(entry.focus);
    const area = normalizeSearchText(entry.areaLabel);
    const haystack = `${specialty} ${focus} ${area}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;

    let score = 0;
    if (specialty === normalizedQuery) score = 100;
    else if (specialty.startsWith(normalizedQuery)) score = 85;
    else if (specialty.split(' ').some((word) => word.startsWith(normalizedQuery))) score = 75;
    else if (specialty.includes(normalizedQuery)) score = 65;
    else if (focus && focus.includes(normalizedQuery)) score = 55;
    else if (area.includes(normalizedQuery)) score = 30;
    else score = 20;
    // Fokus-Zeilen leicht abwerten, damit das Spezialgebiet selbst zuerst kommt.
    if (entry.focus) score -= 3;
    scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score
    || String(a.entry.specialty).localeCompare(String(b.entry.specialty), 'de'));

  const seen = new Set();
  const results = [];
  for (const { entry } of scored) {
    const key = `${entry.type}|${entry.area}|${entry.specialty}|${entry.focus || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(entry);
    if (results.length >= limit) break;
  }
  return results;
}

const STOPWORDS = new Set([
  'aber', 'alle', 'allen', 'als', 'also', 'am', 'an', 'auch', 'auf', 'aus', 'bei', 'beim', 'bin', 'bis', 'bist',
  'da', 'dabei', 'damit', 'dann', 'das', 'dass', 'dein', 'deine', 'dem', 'den', 'der', 'des', 'dich', 'die', 'dies',
  'diese', 'diesem', 'diesen', 'dieser', 'dir', 'doch', 'du', 'durch', 'ein', 'eine', 'einem', 'einen', 'einer',
  'eines', 'er', 'es', 'euch', 'euer', 'fuer', 'für', 'ganz', 'gibt', 'hat', 'hier', 'ihr', 'ihre', 'im', 'in',
  'ist', 'ja', 'jede', 'jeden', 'jeder', 'kann', 'kannst', 'kein', 'keine', 'kurs', 'kurse', 'kursen', 'lernst',
  'mal', 'man', 'mehr', 'mit', 'nach', 'neu', 'neue', 'nicht', 'noch', 'nur', 'ob', 'oder', 'ohne', 'sich', 'sie',
  'sind', 'so', 'soll', 'sowie', 'tag', 'tage', 'ueber', 'über', 'um', 'und', 'uns', 'unser', 'unsere', 'unter',
  'viel', 'viele', 'vom', 'von', 'vor', 'wann', 'war', 'was', 'weil', 'wenn', 'wer', 'werden', 'wie', 'wir',
  'wird', 'wo', 'zu', 'zum', 'zur', 'zwei', 'drei', 'the', 'and', 'for', 'with', 'teilnehmende', 'teilnehmer',
  'teilnehmerinnen', 'workshop', 'angebot', 'einfach', 'jahre', 'jahren', 'stunden', 'stunde', 'minuten',
]);

function splitWords(text) {
  return String(text ?? '')
    .split(/[^\p{L}\p{N}-]+/u)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}

function isUsefulWord(word) {
  if (word.length < 3) return false;
  if (/^\d+$/.test(word)) return false;
  return !STOPWORDS.has(word.toLowerCase());
}

/**
 * Suchbegriffe ohne KI: zuerst die Kategorie (Spezialgebiet, Fokus, Bereich),
 * dann Wörter aus dem Titel, dann Substantive (Grossschreibung) aus der
 * Beschreibung. Ergebnis: 5–8 Begriffe, kommagetrennt, max. 250 Zeichen.
 */
export function generateFallbackKeywords({ title = '', description = '', categoryLabels = [] } = {}) {
  const picked = [];
  const seen = new Set();
  const add = (term) => {
    const cleaned = String(term ?? '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const key = normalizeSearchText(cleaned);
    if (!key || seen.has(key)) return;
    seen.add(key);
    picked.push(cleaned);
  };

  for (const label of categoryLabels) {
    if (picked.length >= AUTO_KEYWORDS_MAX) break;
    // "Kunst & Kreativität" → "Kunst", "Kreativität"
    String(label ?? '').split(/\s*(?:&|,|\/|\bund\b)\s*/).forEach((part) => {
      if (picked.length < AUTO_KEYWORDS_MAX && part.trim().length >= 3) add(part);
    });
  }

  for (const word of splitWords(title)) {
    if (picked.length >= AUTO_KEYWORDS_MAX) break;
    if (isUsefulWord(word)) add(word);
  }

  if (picked.length < AUTO_KEYWORDS_MAX) {
    const nouns = splitWords(description).filter((word) => /^\p{Lu}/u.test(word) && word.length >= 4 && isUsefulWord(word));
    for (const word of nouns) {
      if (picked.length >= AUTO_KEYWORDS_MAX) break;
      add(word);
    }
  }

  return trimKeywordList(picked);
}

/** Liste → "a, b, c", ohne die Zeichengrenze zu überschreiten. */
export function trimKeywordList(terms, maxLength = KEYWORDS_MAX_LENGTH) {
  const result = [];
  for (const term of terms) {
    const candidate = [...result, term].join(', ');
    if (candidate.length > maxLength) break;
    result.push(term);
  }
  return result.join(', ');
}

/** Lernziele aus der KI-Antwort (Array oder Text) → eine Zeile pro Ziel. */
export function objectivesToText(objectives) {
  if (Array.isArray(objectives)) {
    return objectives.map((line) => String(line ?? '').trim()).filter(Boolean).join('\n');
  }
  return String(objectives ?? '').trim();
}
