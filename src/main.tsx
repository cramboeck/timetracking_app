import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { ReportApprovalReview } from './components/ReportApprovalReview.tsx'
import { CustomerPortal } from './components/portal/CustomerPortal.tsx'
import { ResetPasswordPage } from './components/ResetPasswordPage.tsx'
import MaintenanceApproval from './components/MaintenanceApproval.tsx'
import { LabelLanding } from './components/assets/LabelLanding.tsx'
import { TicketFeedbackPage } from './components/TicketFeedbackPage.tsx'
import AdminRoute from './components/AdminRoute.tsx'
import { AuthProvider } from './contexts/AuthContext.tsx'
import { FeaturesProvider } from './contexts/FeaturesContext.tsx'
import { UIProvider } from './contexts/UIContext.tsx'
import { queryClient } from './lib/queryClient.ts'
import { isPortalHost } from './utils/portalHost.ts'
import { setupPwaUpdates } from './pwa.ts'
import { UpdateBanner } from './components/UpdateBanner.tsx'
import { accentColor } from './utils/accentColor.ts'
import { grayTone } from './utils/theme.ts'
import { darkMode } from './utils/darkMode.ts'
import './index.css'

// Auf dem Portal-Host (portal.ramboeck.it) Branding umbiegen: Tab-Titel,
// Beschreibung und Manifest gehören dort dem Kundenportal, nicht der
// internen RamboFlow-App ("RamboFlow - Zeiterfassung" im Kunden-Tab wäre
// falsch). Läuft vor dem React-Render, damit nichts flackert.
const initializePortalBranding = () => {
  if (!isPortalHost()) return;
  document.title = 'Kundenportal | Ramböck IT';
  document.querySelector('meta[name="description"]')?.setAttribute(
    'content',
    'Kundenportal von Ramböck IT – Tickets, Geräte, Rechnungen und Verträge'
  );
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', 'Kundenportal');
  document.querySelectorAll('link[rel="manifest"]').forEach(link =>
    link.setAttribute('href', '/portal-manifest.json')
  );
};

// Initialize theme on app startup (before React renders to prevent FOUC)
const initializeTheme = () => {
  const color = accentColor.get();
  const tone = grayTone.get();

  // Apply accent color class to root
  document.documentElement.classList.add(`accent-${color}`);

  // Apply gray tone class to root
  document.documentElement.classList.add(`tone-${tone}`);

  // Initialize dark mode early to prevent flash
  darkMode.initialize();
};

// Selbstheilung nach Deploys: schlägt das Nachladen eines gehashten Chunks
// fehl (veraltete index.html im Cache, Datei existiert auf dem Server nicht
// mehr), einmal hart neu laden statt weißer Seite. Ein Session-Flag mit
// kurzem Verfall verhindert Reload-Schleifen.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const KEY = 'ramboflow_chunk_reload';
  if (sessionStorage.getItem(KEY)) return;
  sessionStorage.setItem(KEY, '1');
  window.setTimeout(() => sessionStorage.removeItem(KEY), 30_000);
  window.location.reload();
});

// Initialize before rendering
initializePortalBranding();
initializeTheme();
setupPwaUpdates();

// Entra-SSO-Rückkehr VOR dem Router sichern: die App-Catch-all kanonisiert
// Pfade und verwirft dabei Query-Parameter (gleiche Falle wie beim
// Passwort-Reset) — bis Auth.tsx mountet, wäre ?entra_code längst weg.
// Deshalb hier, vor createRoot, in sessionStorage parken; Auth.tsx liest
// und löscht die Keys beim Mount.
{
  const bootParams = new URLSearchParams(window.location.search);
  let found = false;
  for (const key of ['entra_code', 'entra_error'] as const) {
    const value = bootParams.get(key);
    if (value) {
      sessionStorage.setItem(`rbf_${key}`, `${Date.now()}|${value}`);
      found = true;
    }
  }
  if (found) {
    window.history.replaceState({}, '', window.location.pathname);
  }
}

// QR-Etikett → Kundenportal (?label=<token>): ebenfalls vor dem Router
// parken; CustomerPortal öffnet nach dem Login „Problem melden“ mit dem
// Gerät vorausgewählt.
{
  const label = new URLSearchParams(window.location.search).get('label');
  if (label && /^[A-Za-z0-9_-]{8,64}$/.test(label)
      && (isPortalHost() || window.location.pathname.startsWith('/portal'))) {
    try { sessionStorage.setItem('rbf_portal_label', `${Date.now()}|${label}`); } catch { /* ignore */ }
    window.history.replaceState({}, '', window.location.pathname);
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <FeaturesProvider>
              <UIProvider>
                <UpdateBanner />
                {isPortalHost() ? (
                  /* Dedicated portal host (portal.ramboeck.it): the portal
                     lives at the root — every path renders CustomerPortal,
                     which handles /, /activate and /tickets/:id internally. */
                  <Routes>
                    <Route path="/feedback/:token" element={<TicketFeedbackPage />} />
                    <Route path="/*" element={<CustomerPortal />} />
                  </Routes>
                ) : (
                  <Routes>
                    {/* Public route for report approval */}
                    <Route path="/approve/:token" element={<ReportApprovalReview />} />

                    {/* Public route for maintenance approval */}
                    <Route path="/maintenance/approve/:token" element={<MaintenanceApproval />} />

                    {/* Password reset from email link — must NOT fall through
                        to the App catch-all, which canonicalizes unknown paths
                        and drops the ?token= query in the process */}
                    <Route path="/reset-password" element={<ResetPasswordPage />} />

                    {/* QR-Etikett eines Geräts (öffentlich; Techniker → Gerät) */}
                    <Route path="/l/:token" element={<LabelLanding />} />

                    {/* Kundenbewertung nach Ticket-Abschluss (öffentlich, signierter Link) */}
                    <Route path="/feedback/:token" element={<TicketFeedbackPage />} />

                    {/* Customer Portal (separate from main app) */}
                    <Route path="/portal" element={<CustomerPortal />} />
                    <Route path="/portal/activate" element={<CustomerPortal />} />
                    <Route path="/portal/reset-password" element={<CustomerPortal />} />
                    <Route path="/portal/registrieren" element={<CustomerPortal />} />

                    {/* Admin Portal (separate from main app, with auth) */}
                    <Route path="/admin" element={<AdminRoute />} />

                    {/* Main app */}
                    <Route path="/*" element={<App />} />
                  </Routes>
                )}
              </UIProvider>
            </FeaturesProvider>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
)
