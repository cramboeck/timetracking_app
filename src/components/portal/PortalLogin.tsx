import { useState, useRef, useEffect } from 'react';
import { Lock, Mail, AlertCircle, ArrowRight, Shield, Info, X, Smartphone, ArrowLeft } from 'lucide-react';
import { customerPortalApi, PortalContact } from '../../services/api';
import { Button, IconButton } from '../ui/Button';
import { portalBasePath } from '../../utils/portalHost';
import logoRamboeckLight from '../../logo/logo-ramboeck-light.png';
import logoRamboeckDark from '../../logo/logo-ramboeck-dark.png';

interface PortalLoginProps {
  onLoginSuccess: (contact: PortalContact) => void;
}

export const PortalLogin = ({ onLoginSuccess }: PortalLoginProps) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showLegal, setShowLegal] = useState(false);

  // Passwort-vergessen state
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSent, setForgotSent] = useState(false);
  const [forgotLoading, setForgotLoading] = useState(false);

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setForgotLoading(true);
      await customerPortalApi.requestPasswordReset(forgotEmail);
      setForgotSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anfrage fehlgeschlagen');
    } finally {
      setForgotLoading(false);
    }
  };

  // MFA state
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState(['', '', '', '', '', '']);
  const [trustDevice, setTrustDevice] = useState(false);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const mfaInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Countdown timer for rate limiting
  useEffect(() => {
    if (retryAfter && retryAfter > 0) {
      const timer = setInterval(() => {
        setRetryAfter(prev => {
          if (prev && prev > 1) return prev - 1;
          return null;
        });
      }, 1000);
      return () => clearInterval(timer);
    }
  }, [retryAfter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const result = await customerPortalApi.login(email, password);
      if (result.mfaRequired && result.mfaToken) {
        setMfaRequired(true);
        setMfaToken(result.mfaToken);
        setMfaCode(['', '', '', '', '', '']);
        setTimeout(() => mfaInputRefs.current[0]?.focus(), 100);
      } else if (result.success && result.contact) {
        onLoginSuccess(result.contact);
      } else {
        setError('Anmeldung fehlgeschlagen');
      }
    } catch (err) {
      console.error('Portal login error:', err);
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaCodeChange = (index: number, value: string) => {
    if (!/^\d*$/.test(value)) return;

    const newCode = [...mfaCode];
    newCode[index] = value.slice(-1);
    setMfaCode(newCode);

    // Auto-focus next input
    if (value && index < 5) {
      mfaInputRefs.current[index + 1]?.focus();
    }

    // Auto-submit when all digits entered
    if (newCode.every(d => d !== '') && newCode.join('').length === 6) {
      handleMfaSubmit(newCode.join(''));
    }
  };

  const handleMfaKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !mfaCode[index] && index > 0) {
      mfaInputRefs.current[index - 1]?.focus();
    }
  };

  const handleMfaPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pastedData = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (pastedData) {
      const newCode = [...mfaCode];
      for (let i = 0; i < pastedData.length; i++) {
        newCode[i] = pastedData[i];
      }
      setMfaCode(newCode);
      if (pastedData.length === 6) {
        handleMfaSubmit(pastedData);
      }
    }
  };

  const handleMfaSubmit = async (code?: string) => {
    if (retryAfter) return;

    const codeToSubmit = code || mfaCode.join('');
    if (codeToSubmit.length !== 6 || !mfaToken) return;

    setError(null);
    setLoading(true);

    try {
      const result = await customerPortalApi.verifyMfa(mfaToken, codeToSubmit, trustDevice);
      if (result.success && result.contact) {
        onLoginSuccess(result.contact);
      }
    } catch (err: any) {
      console.error('MFA verification error:', err);
      setMfaCode(['', '', '', '', '', '']);
      mfaInputRefs.current[0]?.focus();

      if (err.attemptsLeft !== undefined) {
        setAttemptsLeft(err.attemptsLeft);
      }
      if (err.retryAfter) {
        setRetryAfter(err.retryAfter);
      }
      setError(err.message || 'Verifizierung fehlgeschlagen');
    } finally {
      setLoading(false);
    }
  };

  const handleBackToLogin = () => {
    setMfaRequired(false);
    setMfaToken(null);
    setMfaCode(['', '', '', '', '', '']);
    setError(null);
    setAttemptsLeft(null);
    setRetryAfter(null);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-accent-light via-white to-indigo-100 dark:from-dark-50 dark:via-dark-50 dark:to-dark-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Logo/Header */}
        <div className="text-center mb-8">
          <img
            src={logoRamboeckLight}
            alt="Ramboeck IT"
            className="h-12 mx-auto mb-6 object-contain dark:hidden"
          />
          <img
            src={logoRamboeckDark}
            alt="Ramboeck IT"
            className="h-12 mx-auto mb-6 object-contain hidden dark:block"
          />
          {mfaRequired && (
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-accent-primary/10 text-accent-primary mb-4">
              <Smartphone size={28} />
            </div>
          )}
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            {mfaRequired ? 'Zwei-Faktor-Authentifizierung' : 'Willkommen im Kundenportal'}
          </h1>
          <p className="text-gray-600 dark:text-dark-400 mt-2">
            {mfaRequired
              ? 'Geben Sie den Code aus Ihrer Authenticator-App ein'
              : 'Melden Sie sich an, um Ihre Tickets, Geräte und Rechnungen einzusehen'}
          </p>
        </div>

        {/* Login Form or MFA Form */}
        <div className="bg-white dark:bg-dark-100 rounded-2xl shadow-xl ring-1 ring-gray-100 dark:ring-dark-border p-8">
          {mfaRequired ? (
            <div className="space-y-5">
              {error && (
                <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg text-sm">
                  <AlertCircle size={18} />
                  <div>
                    <span>{error}</span>
                    {attemptsLeft !== null && attemptsLeft > 0 && (
                      <span className="block text-xs mt-1">
                        Noch {attemptsLeft} Versuch{attemptsLeft !== 1 ? 'e' : ''} übrig
                      </span>
                    )}
                  </div>
                </div>
              )}

              {retryAfter && (
                <div className="flex items-center gap-2 p-3 bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 rounded-lg text-sm">
                  <Lock size={18} />
                  <span>Bitte warten Sie {retryAfter} Sekunden...</span>
                </div>
              )}

              {/* 6-digit code input */}
              <div className="flex justify-center gap-2">
                {mfaCode.map((digit, index) => (
                  <input
                    key={index}
                    ref={el => mfaInputRefs.current[index] = el}
                    type="text"
                    inputMode="numeric"
                    maxLength={1}
                    value={digit}
                    onChange={(e) => handleMfaCodeChange(index, e.target.value)}
                    onKeyDown={(e) => handleMfaKeyDown(index, e)}
                    onPaste={handleMfaPaste}
                    disabled={loading || !!retryAfter}
                    className="px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dark-400 transition-all duration-150 hover:border-gray-300 dark:hover:border-dark-400/40 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 text-sm text-center disabled:opacity-50"
                  />
                ))}
              </div>

              {/* Trust device checkbox */}
              <label className="flex items-center gap-3 p-3 bg-gray-50 dark:bg-dark-200/50 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={trustDevice}
                  onChange={(e) => setTrustDevice(e.target.checked)}
                  className="px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dark-400 transition-all duration-150 hover:border-gray-300 dark:hover:border-dark-400/40 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 text-sm"
                />
                <div>
                  <span className="text-sm font-medium text-gray-700 dark:text-dark-500">
                    Diesem Gerät vertrauen
                  </span>
                  <p className="text-xs text-gray-500 dark:text-dark-400">
                    30 Tage keine 2FA auf diesem Gerät
                  </p>
                </div>
              </label>

              <Button
                onClick={() => handleMfaSubmit()}
                variant="primary"
                fullWidth
                loading={loading}
                disabled={mfaCode.join('').length !== 6 || !!retryAfter}
                icon={!loading ? <ArrowRight size={20} /> : undefined}
                iconPosition="right"
                className="py-3"
              >
                {loading ? 'Überprüfen...' : 'Verifizieren'}
              </Button>

              <Button
                onClick={handleBackToLogin}
                variant="ghost"
                fullWidth
                icon={<ArrowLeft size={18} />}
                className="py-2"
              >
                Zurück zur Anmeldung
              </Button>
            </div>
          ) : showForgotPassword ? (
            /* Passwort vergessen */
            forgotSent ? (
              <div className="space-y-5 text-center">
                <Mail size={40} className="mx-auto text-accent-primary" />
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">E-Mail versendet</h2>
                <p className="text-sm text-gray-600 dark:text-dark-400">
                  Falls ein Konto mit dieser E-Mail-Adresse existiert, haben wir Ihnen
                  einen Link zum Zurücksetzen des Passworts geschickt. Der Link ist
                  1 Stunde gültig.
                </p>
                <Button
                  onClick={() => { setShowForgotPassword(false); setForgotSent(false); }}
                  variant="ghost"
                  fullWidth
                  icon={<ArrowLeft size={18} />}
                >
                  Zurück zur Anmeldung
                </Button>
              </div>
            ) : (
              <form onSubmit={handleForgotSubmit} className="space-y-5">
                <p className="text-sm text-gray-600 dark:text-dark-400">
                  Geben Sie Ihre E-Mail-Adresse ein — wir senden Ihnen einen Link,
                  mit dem Sie ein neues Passwort vergeben können.
                </p>
                {error && (
                  <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg text-sm">
                    <AlertCircle size={18} />
                    <span>{error}</span>
                  </div>
                )}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">
                    E-Mail-Adresse
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                    <input
                      type="email"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      required
                      placeholder="ihre@email.de"
                      className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dark-400 transition-all duration-150 hover:border-gray-300 dark:hover:border-dark-400/40 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 text-sm"
                    />
                  </div>
                </div>
                <Button type="submit" variant="primary" fullWidth loading={forgotLoading} className="py-3">
                  {forgotLoading ? 'Wird gesendet…' : 'Link anfordern'}
                </Button>
                <Button
                  type="button"
                  onClick={() => { setShowForgotPassword(false); setError(null); }}
                  variant="ghost"
                  fullWidth
                  icon={<ArrowLeft size={18} />}
                >
                  Zurück zur Anmeldung
                </Button>
              </form>
            )
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              {error && (
                <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg text-sm">
                  <AlertCircle size={18} />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">
                  E-Mail-Adresse
                </label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    placeholder="ihre@email.de"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dark-400 transition-all duration-150 hover:border-gray-300 dark:hover:border-dark-400/40 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">
                  Passwort
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    placeholder="Ihr Passwort"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dark-400 transition-all duration-150 hover:border-gray-300 dark:hover:border-dark-400/40 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 text-sm"
                  />
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                fullWidth
                loading={loading}
                icon={!loading ? <ArrowRight size={20} /> : undefined}
                iconPosition="right"
                className="py-3"
              >
                {loading ? 'Anmelden...' : 'Anmelden'}
              </Button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={() => { setShowForgotPassword(true); setForgotEmail(email); setForgotSent(false); setError(null); }}
                  className="text-sm text-accent-primary hover:underline"
                >
                  Passwort vergessen?
                </button>
              </div>

              <div className="border-t border-gray-100 dark:border-dark-border pt-4 text-center text-sm text-gray-600 dark:text-dark-400">
                Noch keinen Zugang?{' '}
                <a href={`${portalBasePath()}/registrieren`} className="font-medium text-accent-primary hover:underline">
                  Jetzt mit Firmen-E-Mail registrieren
                </a>
              </div>
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="mt-6 text-center">
          <p className="text-sm text-gray-500 dark:text-dark-400 mb-2">
            Probleme beim Anmelden?{' '}
            <a href="mailto:support@ramboeck-it.com" className="text-accent-primary hover:underline">
              support@ramboeck-it.com
            </a>
          </p>
          <div className="flex items-center justify-center gap-4 text-sm">
            <Button
              type="button"
              onClick={() => setShowPrivacy(true)}
              variant="ghost"
              size="sm"
            >
              Datenschutz
            </Button>
            <Button
              type="button"
              onClick={() => setShowLegal(true)}
              variant="ghost"
              size="sm"
            >
              Impressum
            </Button>
          </div>
          <p className="mt-4 text-xs text-gray-400 dark:text-dark-400">
            Betrieben von Ramboeck IT
          </p>
        </div>
      </div>

      {/* Privacy Policy Modal */}
      {showPrivacy && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-dark-100 rounded-lg shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="px-6 py-4 border-b border-gray-200 dark:border-dark-border flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Shield className="w-6 h-6 text-accent-primary" />
                <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                  Datenschutzerklärung
                </h2>
              </div>
              <IconButton
                icon={<X size={20} />}
                onClick={() => setShowPrivacy(false)}
                tooltip="Schließen"
              />
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-6">
              <div className="prose prose-sm dark:prose-invert max-w-none">
                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  <strong>Stand:</strong> {new Date().toLocaleDateString('de-DE')}
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  1. Verantwortlicher
                </h3>
                <p className="text-gray-600 dark:text-dark-500">
                  Verantwortlich für die Datenverarbeitung auf diesem Portal im Sinne der
                  DSGVO ist:<br /><br />
                  Christoph Ramböck – IT Consulting &amp; Services<br />
                  Pillham 4B<br />
                  94099 Ruhstorf a.d. Rott<br />
                  Telefon: +49 8534 3759990<br />
                  E-Mail: kontakt@ramboeck-it.com
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  2. Erhobene Daten
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-2">
                  Im Rahmen der Nutzung dieses Kundenportals werden folgende Daten verarbeitet:
                </p>
                <ul className="list-disc list-inside text-gray-600 dark:text-dark-500 space-y-1">
                  <li>Name und E-Mail-Adresse (für Ihren Zugang)</li>
                  <li>Support-Tickets und deren Inhalte</li>
                  <li>Hochgeladene Dateien und Anhänge</li>
                  <li>Technische Zugriffsdaten (IP-Adresse, Browser)</li>
                </ul>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  3. Zweck und Rechtsgrundlage der Verarbeitung
                </h3>
                <p className="text-gray-600 dark:text-dark-500">
                  Die Daten werden ausschließlich zur Erbringung von Support-Leistungen und zur
                  Kommunikation im Rahmen bestehender Geschäftsbeziehungen verwendet.
                  Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO (Vertragserfüllung) sowie
                  Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse an der Sicherheit und
                  Nachvollziehbarkeit des Portalbetriebs, z.&thinsp;B. Zugriffs-Protokolle).
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  4. Hosting und Speicherdauer
                </h3>
                <p className="text-gray-600 dark:text-dark-500">
                  Das Portal wird auf Servern in Deutschland betrieben. Ihre Daten werden
                  gespeichert, solange die Geschäftsbeziehung besteht bzw. gesetzliche
                  Aufbewahrungspflichten dies erfordern, und anschließend gelöscht.
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  5. Ihre Rechte
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-2">
                  Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung
                  der Verarbeitung, Datenübertragbarkeit sowie Widerspruch gegen die
                  Verarbeitung Ihrer personenbezogenen Daten. Außerdem haben Sie das Recht,
                  sich bei einer Datenschutz-Aufsichtsbehörde zu beschweren (für Bayern:
                  Bayerisches Landesamt für Datenschutzaufsicht, Ansbach).
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  6. Kontakt
                </h3>
                <p className="text-gray-600 dark:text-dark-500">
                  Bei Fragen zum Datenschutz wenden Sie sich bitte an:
                  kontakt@ramboeck-it.com
                </p>
              </div>
            </div>
            <div className="px-6 py-4 border-t border-gray-200 dark:border-dark-border">
              <Button
                onClick={() => setShowPrivacy(false)}
                variant="primary"
                fullWidth
              >
                Schließen
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Legal/Impressum Modal */}
      {showLegal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-dark-100 rounded-lg shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="px-6 py-4 border-b border-gray-200 dark:border-dark-border flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Info className="w-6 h-6 text-accent-primary" />
                <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                  Impressum
                </h2>
              </div>
              <IconButton
                icon={<X size={20} />}
                onClick={() => setShowLegal(false)}
                tooltip="Schließen"
              />
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-6">
              <div className="prose prose-sm dark:prose-invert max-w-none">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                  Angaben gemäß § 5 TMG
                </h3>

                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  Christoph Ramböck – IT Consulting &amp; Services<br />
                  Pillham 4B<br />
                  94099 Ruhstorf a.d. Rott<br />
                  Deutschland<br /><br />
                  Vertreten durch: Christoph Ramböck
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Kontakt
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  Telefon: +49 8534 3759990<br />
                  E-Mail: kontakt@ramboeck-it.com
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Umsatzsteuer-ID
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  Umsatzsteuer-Identifikationsnummer gemäß § 27 a Umsatzsteuergesetz:<br />
                  DE340053019
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Berufshaftpflichtversicherung
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  VHV Allgemeine Versicherung AG<br />
                  VHV-Platz 1<br />
                  30177 Hannover<br />
                  Geltungsbereich: Deutschland
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Inhaltlich verantwortlich gem. § 18 Abs. 2 MStV
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  Christoph Ramböck<br />
                  Pillham 4B<br />
                  94099 Ruhstorf a.d. Rott
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Streitschlichtung
                </h3>
                <p className="text-gray-600 dark:text-dark-500 mb-4">
                  Wir sind nicht bereit oder verpflichtet, an Streitbeilegungsverfahren vor
                  einer Verbraucherschlichtungsstelle teilzunehmen.
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Haftung für Inhalte
                </h3>
                <p className="text-gray-600 dark:text-dark-500">
                  Die Inhalte dieses Portals wurden mit größter Sorgfalt erstellt. Für die
                  Richtigkeit, Vollständigkeit und Aktualität der Inhalte können wir jedoch
                  keine Gewähr übernehmen.
                </p>

                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-3">
                  Urheberrecht
                </h3>
                <p className="text-gray-600 dark:text-dark-500">
                  Die durch die Seitenbetreiber erstellten Inhalte und Werke auf diesen Seiten
                  unterliegen dem deutschen Urheberrecht.
                </p>
              </div>
            </div>
            <div className="px-6 py-4 border-t border-gray-200 dark:border-dark-border">
              <Button
                onClick={() => setShowLegal(false)}
                variant="primary"
                fullWidth
              >
                Schließen
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
