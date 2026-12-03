import { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, CheckCircle, Eye, EyeOff, Lock, Mail, User, Loader2 } from 'lucide-react';
import { customerPortalApi } from '../../services/api';
import { Button } from '../ui/Button';
import logoRamboeckLight from '../../logo/logo-ramboeck-light.png';
import logoRamboeckDark from '../../logo/logo-ramboeck-dark.png';

/**
 * Selbstregistrierung im Kundenportal.
 * Ohne Token: Name + E-Mail → Bestätigungslink (Antwort ist immer gleich).
 * Mit Token (Link aus der Mail): Passwort festlegen → Zugang wird angelegt.
 */
interface PortalRegisterProps {
  token: string | null;
  onBackToLogin: () => void;
}

const FIELD = 'w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-dark-200 border border-gray-200 dark:border-dark-border text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-dark-400 transition-all duration-150 hover:border-gray-300 dark:hover:border-dark-400/40 focus:outline-none focus:bg-white dark:focus:bg-dark-100 focus:border-accent-primary focus:ring-4 focus:ring-accent-primary/15 text-sm';

const Shell = ({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) => (
  <div className="min-h-screen bg-gradient-to-br from-accent-light via-white to-indigo-100 dark:from-dark-50 dark:via-dark-50 dark:to-dark-100 flex items-center justify-center p-4">
    <div className="w-full max-w-md">
      <div className="text-center mb-8">
        <img src={logoRamboeckLight} alt="Ramboeck IT" className="h-12 mx-auto mb-6 object-contain dark:hidden" />
        <img src={logoRamboeckDark} alt="Ramboeck IT" className="h-12 mx-auto mb-6 object-contain hidden dark:block" />
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{title}</h1>
        {subtitle && <p className="text-gray-600 dark:text-dark-400 mt-2">{subtitle}</p>}
      </div>
      <div className="bg-white dark:bg-dark-100 rounded-2xl shadow-xl ring-1 ring-gray-100 dark:ring-dark-border p-6 sm:p-8">
        {children}
      </div>
      <p className="mt-6 text-center text-sm text-gray-500 dark:text-dark-400">
        Fragen?{' '}
        <a href="mailto:support@ramboeck-it.com" className="text-accent-primary hover:underline">support@ramboeck-it.com</a>
      </p>
    </div>
  </div>
);

const ErrorBox = ({ text }: { text: string }) => (
  <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg text-sm">
    <AlertCircle size={18} className="flex-shrink-0 mt-0.5" />
    <span>{text}</span>
  </div>
);

function RequestForm({ onBackToLogin }: { onBackToLogin: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) { setError('Bitte geben Sie Ihren Namen an.'); return; }
    setLoading(true);
    try {
      await customerPortalApi.registerRequest(email.trim(), name.trim());
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Die Anfrage konnte nicht gesendet werden.');
    } finally {
      setLoading(false);
    }
  };

  if (sent) {
    return (
      <Shell title="Bitte prüfen Sie Ihr Postfach">
        <div className="space-y-4 text-center">
          <Mail size={40} className="mx-auto text-accent-primary" />
          <p className="text-sm text-gray-600 dark:text-dark-400">
            Wenn Ihre Firma für die Registrierung freigeschaltet ist, erhalten Sie in wenigen Minuten eine E-Mail an
            {' '}<strong className="text-gray-900 dark:text-white break-all">{email.trim()}</strong>. Klicken Sie auf den Link darin und legen Sie Ihr Passwort fest.
          </p>
          <p className="text-sm text-gray-600 dark:text-dark-400">
            Keine E-Mail bekommen? Schauen Sie bitte auch im Spam-Ordner nach oder schreiben Sie uns an support@ramboeck-it.com – wir richten Ihren Zugang dann ein.
          </p>
          <Button onClick={onBackToLogin} variant="ghost" fullWidth icon={<ArrowLeft size={18} />}>Zur Anmeldung</Button>
        </div>
      </Shell>
    );
  }

  return (
    <Shell title="Zugang anlegen" subtitle="Mit Ihrer Firmen-E-Mail-Adresse erhalten Sie in wenigen Minuten Ihren persönlichen Zugang.">
      <form onSubmit={submit} className="space-y-5">
        {error && <ErrorBox text={error} />}
        <div>
          <label htmlFor="reg-name" className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">Vor- und Nachname</label>
          <div className="relative">
            <User className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
            <input id="reg-name" type="text" value={name} onChange={e => setName(e.target.value)} required maxLength={120}
              autoComplete="name" placeholder="Max Mustermann" className={FIELD} />
          </div>
        </div>
        <div>
          <label htmlFor="reg-email" className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">Firmen-E-Mail-Adresse</label>
          <div className="relative">
            <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
            <input id="reg-email" type="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254}
              autoComplete="email" placeholder="name@ihre-firma.de" className={FIELD} />
          </div>
          <p className="mt-2 text-xs text-gray-500 dark:text-dark-400">Private Adressen (z. B. Gmail, GMX, web.de) können nicht verwendet werden.</p>
        </div>
        <Button type="submit" variant="primary" fullWidth loading={loading} className="py-3">
          {loading ? 'Wird gesendet…' : 'Bestätigungslink anfordern'}
        </Button>
        <Button type="button" onClick={onBackToLogin} variant="ghost" fullWidth icon={<ArrowLeft size={18} />}>
          Ich habe schon einen Zugang
        </Button>
      </form>
    </Shell>
  );
}

function CompleteForm({ token, onBackToLogin }: { token: string; onBackToLogin: () => void }) {
  const [checking, setChecking] = useState(true);
  const [info, setInfo] = useState<{ email: string; name: string; customerName: string } | null>(null);
  const [linkError, setLinkError] = useState<{ text: string; alreadyRegistered: boolean } | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let alive = true;
    customerPortalApi.registerVerify(token)
      .then(r => {
        if (!alive) return;
        if (r.valid) setInfo({ email: r.email || '', name: r.name || '', customerName: r.customerName || '' });
        else setLinkError({ text: r.error || 'Der Link ist ungültig oder abgelaufen.', alreadyRegistered: !!r.alreadyRegistered });
      })
      .catch(() => { if (alive) setLinkError({ text: 'Der Link konnte nicht geprüft werden.', alreadyRegistered: false }); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) { setError('Das Passwort muss mindestens 8 Zeichen lang sein.'); return; }
    if (password !== confirm) { setError('Die Passwörter stimmen nicht überein.'); return; }
    setLoading(true);
    try {
      await customerPortalApi.registerComplete(token, password);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Der Zugang konnte nicht angelegt werden.');
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <Shell title="Link wird geprüft …">
        <div className="flex justify-center py-4"><Loader2 size={28} className="animate-spin text-accent-primary" /></div>
      </Shell>
    );
  }

  if (linkError) {
    return (
      <Shell title={linkError.alreadyRegistered ? 'Zugang besteht bereits' : 'Link nicht gültig'}>
        <div className="space-y-4 text-center">
          <p className="text-sm text-gray-600 dark:text-dark-400">{linkError.text}</p>
          <Button onClick={onBackToLogin} variant="primary" fullWidth>Zur Anmeldung</Button>
        </div>
      </Shell>
    );
  }

  if (done) {
    return (
      <Shell title="Ihr Zugang ist eingerichtet">
        <div className="space-y-4 text-center">
          <CheckCircle size={40} className="mx-auto text-green-600" />
          <p className="text-sm text-gray-600 dark:text-dark-400">
            Sie können sich jetzt mit <strong className="text-gray-900 dark:text-white break-all">{info?.email}</strong> und Ihrem Passwort anmelden.
          </p>
          <Button onClick={onBackToLogin} variant="primary" fullWidth>Jetzt anmelden</Button>
        </div>
      </Shell>
    );
  }

  return (
    <Shell title={info?.name ? `Willkommen, ${info.name}` : 'Passwort festlegen'} subtitle={info?.customerName ? `Zugang für ${info.customerName}` : undefined}>
      <form onSubmit={submit} className="space-y-5">
        {error && <ErrorBox text={error} />}
        <div className="rounded-lg bg-gray-50 dark:bg-dark-200 px-3 py-2 text-sm text-gray-700 dark:text-dark-500 break-all">
          <span className="text-gray-500 dark:text-dark-400">E-Mail: </span>{info?.email}
        </div>
        <div>
          <label htmlFor="reg-pw" className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">Passwort</label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
            <input id="reg-pw" type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} required minLength={8}
              autoComplete="new-password" placeholder="Mindestens 8 Zeichen" className={FIELD} />
            <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? 'Passwort verbergen' : 'Passwort anzeigen'}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
              {show ? <EyeOff size={20} /> : <Eye size={20} />}
            </button>
          </div>
        </div>
        <div>
          <label htmlFor="reg-pw2" className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-2">Passwort wiederholen</label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
            <input id="reg-pw2" type={show ? 'text' : 'password'} value={confirm} onChange={e => setConfirm(e.target.value)} required
              autoComplete="new-password" placeholder="Passwort wiederholen" className={FIELD} />
          </div>
        </div>
        <Button type="submit" variant="primary" fullWidth loading={loading} className="py-3">
          {loading ? 'Wird eingerichtet…' : 'Zugang einrichten'}
        </Button>
      </form>
    </Shell>
  );
}

export const PortalRegister = ({ token, onBackToLogin }: PortalRegisterProps) =>
  token ? <CompleteForm token={token} onBackToLogin={onBackToLogin} /> : <RequestForm onBackToLogin={onBackToLogin} />;
