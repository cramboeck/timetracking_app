/** Ereignisnamen rund um App-Updates (ohne Abhängigkeit zum Service Worker). */
export const SW_NEED_REFRESH_EVENT = 'rbf-sw-need-refresh';
/** Vor dem Wechsel: dauerhafte Verbindungen (SSE) schließen, sonst wartet der
 *  neue Service Worker, bis der alte keine offenen Anfragen mehr hat. */
export const SW_UPDATING_EVENT = 'rbf-sw-updating';
