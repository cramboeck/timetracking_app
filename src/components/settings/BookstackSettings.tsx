import { useEffect, useState } from 'react';
import { BookOpen, CheckCircle, Loader2, Plug, XCircle } from 'lucide-react';
import { bookstackApi } from '../../services/api';
import { Button, Input } from '../ui';
import { useToast } from '../../contexts/UIContext';

/**
 * BookStack als Wissensquelle für die KI-Vorschläge im Ticket.
 * Nur für Org-Admin/Owner — für alle anderen liefert der Server 403 und die
 * Karte bleibt unsichtbar.
 */
export const BookstackSettings = () => {
  const toast = useToast();
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [publicUrl, setPublicUrl] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [tokenSecret, setTokenSecret] = useState('');
  const [hasSecret, setHasSecret] = useState(false);
  const [bookIds, setBookIds] = useState<number[]>([]);
  const [books, setBooks] = useState<{ id: number; name: string }[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    bookstackApi
      .getConfig()
      .then((res) => {
        setVisible(true);
        const cfg = res.data;
        if (cfg) {
          setEnabled(cfg.enabled);
          setBaseUrl(cfg.baseUrl);
          setPublicUrl(cfg.publicUrl || '');
          setTokenId(cfg.tokenId);
          setHasSecret(cfg.hasSecret);
          setBookIds(cfg.bookIds);
        }
      })
      .catch(() => setVisible(false))
      .finally(() => setLoading(false));
  }, []);

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await bookstackApi.test({ baseUrl, tokenId, tokenSecret: tokenSecret || undefined });
      if (res.success && res.data) {
        setBooks(res.data.books);
        setTestResult({ ok: true, message: `Verbunden – ${res.data.books.length} Bücher gefunden.` });
      } else {
        setTestResult({ ok: false, message: res.error || 'Verbindung fehlgeschlagen.' });
      }
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : 'Verbindung fehlgeschlagen.' });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await bookstackApi.saveConfig({
        enabled,
        baseUrl,
        publicUrl: publicUrl || undefined,
        tokenId,
        tokenSecret: tokenSecret || undefined,
        bookIds,
      });
      if (tokenSecret) setHasSecret(true);
      setTokenSecret('');
      toast(enabled ? 'BookStack verbunden – die KI nutzt jetzt eure Doku.' : 'BookStack-Einstellungen gespeichert.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Speichern fehlgeschlagen.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleBook = (id: number) =>
    setBookIds((prev) => (prev.includes(id) ? prev.filter((b) => b !== id) : [...prev, id]));

  if (loading || !visible) return null;

  const canSave = baseUrl.trim() && tokenId.trim() && (tokenSecret.trim() || hasSecret);

  return (
    <div className="p-4 sm:p-5 rounded-xl border border-gray-200 dark:border-dark-border bg-white dark:bg-dark-50 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-lg bg-purple-100 dark:bg-purple-900/30 flex-shrink-0">
            <BookOpen size={20} className="text-purple-600 dark:text-purple-300" />
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold text-gray-900 dark:text-white">Doku aus BookStack einbeziehen</h3>
            <p className="text-sm text-gray-500 dark:text-dark-400">
              Bei „Lösung vorschlagen“ und „Antwort vorschlagen“ sucht RamboFlow passende Seiten in eurer Doku
              und gibt sie der KI mit. Die genutzten Seiten erscheinen als Links am Vorschlag.
            </p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="BookStack einbeziehen"
          onClick={() => setEnabled(!enabled)}
          className={`relative w-12 h-6 rounded-full flex-shrink-0 transition-colors ${
            enabled ? 'bg-purple-600' : 'bg-gray-300 dark:bg-dark-300'
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${
              enabled ? 'translate-x-6' : ''
            }`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input
          label="BookStack-Adresse"
          placeholder="https://docs.example.com"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          helperText="Läuft BookStack auf demselben Server, geht auch die interne Adresse (z.B. http://bookstack)."
        />
        <Input
          label="Adresse für Links (optional)"
          placeholder="https://docs.example.com"
          value={publicUrl}
          onChange={(e) => setPublicUrl(e.target.value)}
          helperText="Nur nötig, wenn oben eine interne Adresse steht."
        />
        <Input
          label="Token-ID"
          value={tokenId}
          onChange={(e) => setTokenId(e.target.value)}
          autoComplete="off"
        />
        <Input
          label="Token-Secret"
          type="password"
          value={tokenSecret}
          onChange={(e) => setTokenSecret(e.target.value)}
          placeholder={hasSecret ? 'gespeichert – leer lassen zum Behalten' : ''}
          autoComplete="new-password"
        />
      </div>
      <p className="text-xs text-gray-500 dark:text-dark-400">
        Token in BookStack anlegen: Profil → API-Tokens. Am besten für einen eigenen Lese-Benutzer mit der
        Berechtigung „Access System API“ — die KI sieht dann genau die Bücher, die dieser Benutzer lesen darf.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={testing ? <Loader2 size={14} className="animate-spin" /> : <Plug size={14} />}
          onClick={runTest}
          disabled={testing || !baseUrl.trim() || !tokenId.trim() || (!tokenSecret.trim() && !hasSecret)}
        >
          Verbindung testen
        </Button>
        {testResult && (
          <span
            className={`inline-flex items-center gap-1.5 text-sm ${
              testResult.ok ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'
            }`}
          >
            {testResult.ok ? <CheckCircle size={14} /> : <XCircle size={14} />}
            {testResult.message}
          </span>
        )}
      </div>

      {books && books.length > 0 && (
        <div>
          <p className="text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">
            Welche Bücher soll die KI durchsuchen?{' '}
            <span className="font-normal text-gray-500 dark:text-dark-400">
              {bookIds.length === 0 ? '(keine Auswahl = alle)' : `(${bookIds.length} ausgewählt)`}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            {books.map((b) => {
              const active = bookIds.includes(b.id);
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => toggleBook(b.id)}
                  className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${
                    active
                      ? 'bg-purple-600 border-purple-600 text-white'
                      : 'border-gray-300 dark:border-dark-border text-gray-700 dark:text-dark-500 hover:bg-gray-50 dark:hover:bg-dark-100'
                  }`}
                >
                  {b.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {!books && bookIds.length > 0 && (
        <p className="text-sm text-gray-500 dark:text-dark-400">
          {bookIds.length} Bücher ausgewählt – „Verbindung testen“ zeigt die Auswahl.
        </p>
      )}

      <div className="flex justify-end">
        <Button variant="primary" onClick={save} disabled={saving || !canSave}>
          {saving ? 'Speichert…' : 'Speichern'}
        </Button>
      </div>
    </div>
  );
};
