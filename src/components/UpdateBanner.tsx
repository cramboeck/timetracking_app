import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { SW_NEED_REFRESH_EVENT } from '../pwaEvents';
import { APP_VERSION } from './ui/AppVersion';

/**
 * Globaler Update-Hinweis (auch auf dem Login-Screen und im Portal).
 * Erscheint oben mittig, wenn der Service Worker nach einem Deploy eine neue
 * Version bereithält. Bewusst OHNE „Später“: Eine alte Version passt nach
 * einem Deploy nicht mehr sicher zum Server. Der Hinweis lädt aber nie von
 * selbst neu — wer gerade tippt, speichert erst und klickt dann.
 */

export const UpdateBanner = () => {
  const [update, setUpdate] = useState<(() => void) | null>(null);
  const [updating, setUpdating] = useState(false);
  const [newVersion, setNewVersion] = useState<string | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ update: () => void }>).detail;
      if (detail?.update) {
        setUpdate(() => detail.update);
        // Welche Version wartet? (best effort, nie aus dem Cache)
        fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
          .then(r => (r.ok ? r.json() : null))
          .then((v: { version?: string } | null) => {
            if (v?.version && v.version !== APP_VERSION) setNewVersion(v.version);
          })
          .catch(() => {});
      }
    };
    window.addEventListener(SW_NEED_REFRESH_EVENT, handler);
    return () => window.removeEventListener(SW_NEED_REFRESH_EVENT, handler);
  }, []);

  if (!update) return null;

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-label="Neue Version verfügbar"
      className="fixed left-1/2 -translate-x-1/2 z-[100] w-[calc(100%-2rem)] max-w-lg top-[max(1rem,env(safe-area-inset-top))]"
    >
      <div className="rounded-2xl bg-accent-primary text-white shadow-2xl ring-1 ring-black/10 px-4 py-4 sm:px-5">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 rounded-xl bg-white/20 p-2">
            {updating ? <RefreshCw size={20} className="animate-spin" /> : <Sparkles size={20} />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-semibold leading-snug">
              {updating ? 'Neue Version wird geladen …' : 'Neue Version verfügbar'}
            </p>
            <p className="mt-0.5 text-sm text-white/85 leading-snug">
              {updating
                ? 'Einen Moment – die App startet gleich neu.'
                : 'Bitte offene Eingaben speichern und dann aktualisieren – die alte Version passt nicht mehr sicher zum Server.'}
            </p>
            <p className="mt-1 text-[11px] text-white/70 tabular-nums">
              {APP_VERSION}{newVersion ? ` → ${newVersion}` : ''}
            </p>
          </div>
        </div>
        {!updating && (
          <div className="mt-3 flex sm:justify-end">
            <button
              type="button"
              onClick={() => { setUpdating(true); update(); }}
              className="w-full sm:w-auto rounded-xl bg-white px-4 py-2 text-sm font-semibold text-accent-primary shadow hover:bg-white/90 transition-colors"
            >
              Jetzt aktualisieren
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
