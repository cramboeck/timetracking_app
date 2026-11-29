/**
 * Suchbegriffe für die Doku-Suche aus einem Ticket ableiten.
 * BookStack verknüpft mehrere Begriffe per ODER und sortiert nach Treffer-
 * güte — daher wenige, aussagekräftige Wörter statt des ganzen Textes.
 */
const STOPWORDS = new Set([
  // Deutsch
  'aber', 'alle', 'allem', 'also', 'auch', 'bei', 'beim', 'bin', 'bis', 'bitte', 'dann', 'das', 'dass',
  'dem', 'den', 'der', 'des', 'die', 'dies', 'diese', 'dieser', 'doch', 'dort', 'durch', 'ein', 'eine',
  'einem', 'einen', 'einer', 'eines', 'etwas', 'für', 'geht', 'gibt', 'habe', 'haben', 'hallo', 'hat',
  'heute', 'hier', 'ich', 'ihr', 'ihre', 'immer', 'ist', 'jetzt', 'kann', 'kein', 'keine', 'können',
  'leider', 'mal', 'man', 'mehr', 'mein', 'meine', 'mich', 'mir', 'mit', 'muss', 'nach', 'nicht',
  'noch', 'nur', 'oder', 'ohne', 'sehr', 'sich', 'sie', 'sind', 'schon', 'seit', 'soll', 'und', 'uns',
  'unser', 'unsere', 'vom', 'von', 'vor', 'war', 'was', 'weil', 'wenn', 'werden', 'wie', 'wieder',
  'wir', 'wird', 'wurde', 'zum', 'zur', 'grüße', 'gruß', 'freundlichen', 'danke', 'vielen', 'dank',
  'guten', 'morgen', 'tag', 'problem', 'frage', 'anfrage', 'ticket', 'funktioniert', 'geht',
  // Englisch
  'and', 'are', 'but', 'can', 'for', 'from', 'has', 'have', 'not', 'the', 'this', 'that', 'with',
  'you', 'your', 'please', 'thanks', 'hello', 'regards', 'issue', 'error',
]);

export function extractDocSearchTerms(title: string, description = '', max = 8): string[] {
  const text = `${title} ${title} ${description.slice(0, 1500)}`;
  const counts = new Map<string, { word: string; n: number; first: number }>();
  const words = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, ' ')
    .split(/[^\p{L}\p{N}._-]+/u);
  words.forEach((raw, i) => {
    const word = raw.replace(/^[._-]+|[._-]+$/g, '');
    const key = word.toLowerCase();
    if (key.length < 3 || STOPWORDS.has(key) || /^\d+$/.test(key)) return;
    const entry = counts.get(key);
    if (entry) entry.n += 1;
    else counts.set(key, { word, n: 1, first: i });
  });
  return [...counts.values()]
    .sort((a, b) => b.n - a.n || a.first - b.first)
    .slice(0, max)
    .map((e) => e.word);
}

/** Query für GET /api/search: nur Seiten, Begriffe ohne BookStack-Syntaxzeichen. */
export function buildBookstackQuery(terms: string[]): string {
  const clean = terms
    .map((t) => t.replace(/[{}[\]"]/g, '').replace(/^-+/, ''))
    .filter((t) => t.length >= 3);
  return [...clean, '{type:page}'].join(' ');
}
