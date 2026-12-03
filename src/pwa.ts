import { registerSW } from 'virtual:pwa-register';

/**
 * Service-Worker-Registrierung im prompt-Modus: Wenn nach einem Deploy ein
 * neuer SW bereitsteht, feuern wir ein Event — die UpdateBanner-Komponente
 * zeigt dann „Neue Version verfügbar" mit Reload-Button. Vorher (autoUpdate)
 * liefen offene PWA-Tabs nach Deploys tagelang auf dem alten Build weiter.
 */
import { SW_NEED_REFRESH_EVENT, SW_UPDATING_EVENT } from './pwaEvents';
export { SW_NEED_REFRESH_EVENT, SW_UPDATING_EVENT };

export function setupPwaUpdates(): void {
  const updateSW = registerSW({
    // Offene Tabs/PWA-Fenster erfahren von einem Deploy sonst erst bei der
    // nächsten Navigation bzw. nach dem 24h-Browser-Check — stündlich nachsehen.
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        setInterval(() => {
          registration.update().catch(() => {});
        }, 60 * 60 * 1000);
      }
    },
    onNeedRefresh() {
      window.dispatchEvent(
        new CustomEvent(SW_NEED_REFRESH_EVENT, {
          detail: {
            update: () => {
              // updateSW(true) schickt nur SKIP_WAITING; den Reload macht
              // vite-plugin-pwa erst bei „controlling" MIT isUpdate=true.
              // Wurde der neue SW von einem ANDEREN Tab/PWA-Fenster
              // installiert (external) oder wartet keiner mehr, bleibt der
              // Klick dadurch wirkungslos. Deshalb: Reload selbst absichern —
              // controllerchange deckt den SW-Wechsel ab, der Timer den Fall
              // ganz ohne Wechsel (index.html ist no-store, ein Reload holt
              // immer den aktuellen Build).
              let reloaded = false;
              const reload = () => {
                if (reloaded) return;
                reloaded = true;
                window.location.reload();
              };
              navigator.serviceWorker?.addEventListener('controllerchange', reload);
              // Offene SSE-Verbindung blockiert sonst den Wechsel, solange
              // ein älterer Service Worker sie noch abfängt
              window.dispatchEvent(new Event(SW_UPDATING_EVENT));
              setTimeout(() => {
                Promise.resolve(updateSW(true)).catch(reload);
                // Zusätzlich direkt an den wartenden Worker (Referenz in
                // workbox-window kann veraltet sein, z.B. nach weiterem Deploy)
                navigator.serviceWorker?.getRegistration()
                  .then(reg => reg?.waiting?.postMessage({ type: 'SKIP_WAITING' }))
                  .catch(() => {});
              }, 150);
              setTimeout(reload, 4000);
            },
          },
        })
      );
    },
  });
}
