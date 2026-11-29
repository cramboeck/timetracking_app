import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { API_BASE_URL } from '../services/api/base';
import logoLight from '../logo/logo-ramboeck-light.png';

/**
 * Öffentliche Bewertungsseite (Link aus der „Gelöst“-/„Abgeschlossen“-Mail).
 * Die Bewertung aus dem Link (?r=1..5) ist nur VORAUSGEWÄHLT — gespeichert
 * wird erst mit „Feedback senden“, damit Link-Scanner nichts auslösen.
 */
interface Info { ticketNumber: string; title: string; companyName: string | null; rating: number | null; comment: string | null }

const OPTIONS: Array<{ value: number; emoji: string; label: string }> = [
  { value: 1, emoji: '😞', label: 'Schlecht' },
  { value: 2, emoji: '🙁', label: 'Mäßig' },
  { value: 3, emoji: '😐', label: 'Okay' },
  { value: 4, emoji: '🙂', label: 'Gut' },
  { value: 5, emoji: '😄', label: 'Sehr gut' },
];

export function TicketFeedbackPage() {
  const { token = '' } = useParams();
  const [params] = useSearchParams();
  const [info, setInfo] = useState<Info | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'invalid' | 'sending' | 'done' | 'error'>('loading');
  const preset = Number(params.get('r'));
  const [rating, setRating] = useState<number | null>(preset >= 1 && preset <= 5 ? preset : null);
  const [comment, setComment] = useState('');

  useEffect(() => {
    document.title = 'Ihr Feedback';
    fetch(`${API_BASE_URL}/public/ticket-feedback/${encodeURIComponent(token)}`)
      .then(async res => {
        if (!res.ok) { setState('invalid'); return; }
        const body = await res.json() as { data: Info };
        setInfo(body.data);
        if (body.data.comment) setComment(body.data.comment);
        if (!(preset >= 1 && preset <= 5) && body.data.rating) setRating(body.data.rating);
        setState('ready');
      })
      .catch(() => setState('invalid'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const submit = async () => {
    if (!rating) return;
    setState('sending');
    try {
      const res = await fetch(`${API_BASE_URL}/public/ticket-feedback/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, comment: comment.trim() || null }),
      });
      setState(res.ok ? 'done' : 'error');
    } catch {
      setState('error');
    }
  };

  return (
    <div className="min-h-screen bg-gray-100 flex items-start sm:items-center justify-center px-4 py-8">
      <div className="w-full max-w-lg bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="h-1 bg-[#F27024]" />
        <div className="px-6 pt-5 pb-4 border-b border-gray-100 flex items-center justify-between">
          <img src={logoLight} alt="ramboeck.IT" className="h-7 w-auto" />
          <span className="text-[11px] font-semibold tracking-wider uppercase text-gray-500">Feedback</span>
        </div>

        <div className="px-6 py-6">
          {state === 'loading' && <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>}

          {state === 'invalid' && (
            <div className="py-6 text-center">
              <p className="text-base font-semibold text-gray-900">Dieser Link ist nicht mehr gültig.</p>
              <p className="mt-1 text-sm text-gray-600">Bewertungslinks gelten 60 Tage. Schreiben Sie uns gerne direkt an support@ramboeck-it.com.</p>
            </div>
          )}

          {state === 'done' && (
            <div className="py-6 text-center">
              <CheckCircle2 className="mx-auto text-emerald-500" size={44} />
              <p className="mt-3 text-lg font-semibold text-gray-900">Vielen Dank für Ihr Feedback!</p>
              <p className="mt-1 text-sm text-gray-600">Es hilft uns, unseren Service weiter zu verbessern.</p>
            </div>
          )}

          {info && (state === 'ready' || state === 'sending' || state === 'error') && (
            <>
              <p className="text-lg font-semibold text-gray-900">Wie zufrieden waren Sie mit der Bearbeitung?</p>
              <div className="mt-3 border-l-[3px] border-[#F27024] bg-gray-50 px-4 py-2.5">
                <p className="text-xs font-mono text-gray-500">#{info.ticketNumber}</p>
                <p className="text-sm font-semibold text-gray-900">{info.title}</p>
              </div>

              <div className="mt-5 grid grid-cols-5 gap-2" role="radiogroup" aria-label="Bewertung">
                {OPTIONS.map(o => {
                  const active = rating === o.value;
                  return (
                    <button
                      key={o.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setRating(o.value)}
                      className={`rounded-xl border py-2.5 flex flex-col items-center gap-1 transition-all ${active
                        ? 'border-[#F27024] bg-orange-50 ring-2 ring-[#F27024]/25'
                        : 'border-gray-200 bg-white hover:border-gray-300'}`}
                    >
                      <span className={`text-2xl leading-none ${rating && !active ? 'opacity-40' : ''}`}>{o.emoji}</span>
                      <span className={`text-[11px] ${active ? 'font-semibold text-gray-900' : 'text-gray-600'}`}>{o.label}</span>
                    </button>
                  );
                })}
              </div>

              <label className="block mt-5 text-sm font-medium text-gray-700" htmlFor="fb-comment">
                Möchten Sie uns noch etwas mitteilen? <span className="font-normal text-gray-400">(optional)</span>
              </label>
              <textarea
                id="fb-comment"
                value={comment}
                onChange={e => setComment(e.target.value)}
                maxLength={2000}
                rows={4}
                placeholder="Was lief gut, was können wir besser machen?"
                className="mt-1.5 w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-sm text-gray-900 focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#F27024]/15 focus:border-[#F27024]"
              />

              {state === 'error' && <p className="mt-2 text-sm text-red-600">Das hat leider nicht geklappt. Bitte versuchen Sie es erneut.</p>}

              <button
                type="button"
                onClick={submit}
                disabled={!rating || state === 'sending'}
                className="mt-4 w-full rounded-xl bg-[#F27024] hover:bg-[#d9601c] disabled:opacity-50 text-white font-semibold py-3 flex items-center justify-center gap-2"
              >
                {state === 'sending' && <Loader2 size={16} className="animate-spin" />}
                {info.rating ? 'Feedback aktualisieren' : 'Feedback senden'}
              </button>
              {!rating && <p className="mt-2 text-center text-xs text-gray-500">Bitte wählen Sie zuerst eine Bewertung.</p>}
            </>
          )}
        </div>
        <div className="px-6 py-3 bg-gray-50 border-t border-gray-100 text-xs text-gray-500">
          {info?.companyName || 'ramboeck.IT'} · IT-Dienstleistungen &amp; Consulting
        </div>
      </div>
    </div>
  );
}

export default TicketFeedbackPage;
