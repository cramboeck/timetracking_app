import { useState, useEffect, useMemo } from 'react';
import {
  X,
  Sparkles,
  FileText,
  Clock,
  Euro,
  ChevronDown,
  ChevronUp,
  Check,
  AlertCircle,
  ShoppingCart,
  Percent,
  Loader2,
  Eye,
} from 'lucide-react';
import { Button, IconButton } from './ui';
import { sevdeskApi, BillingSummaryItem, PendingLineItem } from '../services/api';
import { CustomerSevdeskLink } from './CustomerSevdeskLink';
import { useToast, useUndoToast } from '../contexts/UIContext';
import { useAuth } from '../contexts/AuthContext';

/** YYYY-MM-DD in LOKALER Zeit — toISOString() rechnet in UTC und machte aus dem
 *  1. Oktober 00:00 (Berlin) den 30. September → Leistungszeitraum um einen Tag verschoben */
const toLocalYmd = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
import type { Customer } from '../types';

interface InvoicePosition {
  projectName: string;
  hours: number;
  roundedHours: number;
  amount: number;
  entries: Array<{
    id: string;
    description: string;
    duration: number;
    ticketNumber?: string;
    ticketTitle?: string;
  }>;
  // AI-generated or manual text
  title: string;
  description: string;
}

interface InvoiceCreationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  customer: BillingSummaryItem;
  periodStart: Date;
  periodEnd: Date;
  onSuccess: (invoiceNumber: string) => void;
  /** Einträge wurden auf nicht abrechenbar gestellt — Übersicht neu laden */
  onEntriesChanged?: () => void;
  /** Vorbelegung aus einem KI-Vorschlag (überschreibt nur die Standardtexte) */
  initialTexts?: { header?: string; headText?: string };
}

export const InvoiceCreationDialog = ({
  isOpen,
  onClose,
  customer,
  periodStart,
  periodEnd,
  onSuccess,
  onEntriesChanged,
  initialTexts,
}: InvoiceCreationDialogProps) => {
  const showToast = useToast();
  const showUndoToast = useUndoToast();
  // Rechnungsdatum (Standard heute) — wird an sevDesk übergeben
  const [invoiceDate, setInvoiceDate] = useState(() => toLocalYmd(new Date()));
  const [positions, setPositions] = useState<InvoicePosition[]>([]);
  // Rechnungs-Vorschau (zeigt, was an sevDesk geht — angelegt wird erst
  // beim Klick auf „Rechnung erstellen", und dort als Entwurf)
  const [showPreview, setShowPreview] = useState(false);
  const [expandedPositions, setExpandedPositions] = useState<Set<number>>(new Set());
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiGenerated, setAiGenerated] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  // Tracks a successful link inside this dialog session so the user can push
  // immediately without closing/reopening the InvoiceCreationDialog.
  const [linkedSevdeskId, setLinkedSevdeskId] = useState<string | null>(null);
  const effectiveSevdeskCustomerId = linkedSevdeskId ?? customer.sevdeskCustomerId ?? null;
  const isCustomerLinked = !!effectiveSevdeskCustomerId;

  // Header texts
  const [invoiceHeader, setInvoiceHeader] = useState('');
  const [headText, setHeadText] = useState('');
  const [footText, setFootText] = useState('');

  // Pending expenses (line items for rebilling)
  const [pendingExpenses, setPendingExpenses] = useState<PendingLineItem[]>([]);
  const [loadingExpenses, setLoadingExpenses] = useState(false);
  const [selectedExpenses, setSelectedExpenses] = useState<Set<string>>(new Set());
  const [expenseMarkup, setExpenseMarkup] = useState<number>(0); // Percentage markup
  const [expandedExpenses, setExpandedExpenses] = useState(true);

  // Generate service report filename in format: Dienstleistungsnachweis_Kundenname_YYYY_MM.pdf
  const generateReportFilename = () => {
    const customerSlug = customer.customerName
      .replace(/[^a-zA-Z0-9äöüÄÖÜß\s-]/g, '')
      .replace(/\s+/g, '_');

    const year = periodStart.getFullYear();
    const month = String(periodStart.getMonth() + 1).padStart(2, '0');

    return `Dienstleistungsnachweis_${customerSlug}_${year}_${month}.pdf`;
  };

  // Grußformel am Ende des Fußtexts (einmal, auch nach KI-Texten).
  // Zahlungsziel/Fälligkeit gehören NICHT in den Text — sevDesk druckt sie
  // aus timeToPay selbst auf die Rechnung.
  const { currentUser } = useAuth();
  const signatureName = currentUser?.displayName || currentUser?.username || '';
  const withGreeting = (text: string) => {
    const body = (text || '').trim();
    if (/mit freundlichen gr(ü|ue)(ß|ss)en/i.test(body)) return body;
    return `${body ? `${body}\n\n` : ''}Mit freundlichen Grüßen${signatureName ? `\n${signatureName}` : ''}`;
  };

  // Positionen aus den Einträgen bauen (pro Projekt eine Position)
  const buildPositions = (entries: BillingSummaryItem['entries']): InvoicePosition[] => {
      const projectMap = new Map<string, InvoicePosition>();
      const roundingInterval = customer.timeRoundingInterval || 15;
      const reportFilename = generateReportFilename();

      entries.forEach(entry => {
        const projectName = entry.projectName || 'Sonstige Arbeiten';
        const existing = projectMap.get(projectName);

        if (existing) {
          existing.hours += entry.duration / 3600;
          existing.entries.push({
            id: entry.id,
            description: entry.description,
            duration: entry.duration,
            ticketNumber: entry.ticketNumber,
            ticketTitle: entry.ticketTitle,
          });
        } else {
          projectMap.set(projectName, {
            projectName,
            hours: entry.duration / 3600,
            roundedHours: 0,
            amount: 0,
            entries: [{
              id: entry.id,
              description: entry.description,
              duration: entry.duration,
              ticketNumber: entry.ticketNumber,
              ticketTitle: entry.ticketTitle,
            }],
            title: `IT-Consulting - ${projectName}`,
            // Kunden mit Positions-Template bekommen den Text serverseitig aus
            // dem Template — der alte Standardtext stünde sonst doppelt drin
            description: customer.hasPositionTemplate
              ? ''
              : `Tätigkeit: IT Consulting\n\nsiehe ${reportFilename}`,
          });
        }
      });

      // Calculate rounded hours and amounts
      const hourlyRate = customer.hourlyRate || 95;
      const positionsArray = Array.from(projectMap.values()).map(pos => {
        // Round each entry individually then sum
        const roundedSeconds = pos.entries.reduce((sum, e) => {
          const intervalSeconds = roundingInterval * 60;
          return sum + Math.ceil(e.duration / intervalSeconds) * intervalSeconds;
        }, 0);
        pos.roundedHours = Math.round((roundedSeconds / 3600) * 100) / 100;
        pos.amount = Math.round(pos.roundedHours * hourlyRate * 100) / 100;
        return pos;
      });

      // Sort by hours descending
      positionsArray.sort((a, b) => b.hours - a.hours);
    return positionsArray;
  };

  // „Nicht abrechnen“: Einträge, die im Dialog herausgenommen wurden (dauerhaft
  // is_billable=false am Server) — erscheinen nicht auf der Rechnung
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [entriesChanged, setEntriesChanged] = useState(false);
  const activeEntries = useMemo(
    () => (customer?.entries ?? []).filter(e => !excludedIds.has(e.id)),
    [customer, excludedIds]
  );
  useEffect(() => { setExcludedIds(new Set()); setEntriesChanged(false); }, [customer]);
  // Bei Änderungen der Auswahl nur Zahlen neu rechnen — bearbeitete Titel/Texte bleiben
  useEffect(() => {
    if (!isOpen || !customer || excludedIds.size === 0 && !entriesChanged) return;
    const fresh = buildPositions(activeEntries);
    setPositions(prev => fresh.map(p => {
      const old = prev.find(o => o.projectName === p.projectName);
      return old ? { ...p, title: old.title, description: old.description } : p;
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEntries]);

  const setEntryBillable = async (entryId: string, billable: boolean) => {
    setTogglingId(entryId);
    try {
      await sevdeskApi.setEntriesBillable([entryId], billable);
      setEntriesChanged(true);
      setExcludedIds(prev => {
        const next = new Set(prev);
        if (billable) next.delete(entryId); else next.add(entryId);
        return next;
      });
      if (!billable) {
        showUndoToast('Leistung als nicht abrechenbar markiert – kommt nicht auf die Rechnung', () => { void setEntryBillable(entryId, true); });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Konnte nicht geändert werden', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const closeDialog = () => {
    onClose();
    if (entriesChanged) onEntriesChanged?.();
  };

  // Group entries by project
  useEffect(() => {
    if (!isOpen || !customer) return;

    const positionsArray = buildPositions(customer.entries.filter(e => !excludedIds.has(e.id)));
    setPositions(positionsArray);

    // Set default header
    const monthYear = periodStart.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
    setInvoiceHeader(initialTexts?.header || `IT-Dienstleistungen ${monthYear}`);
    setHeadText(initialTexts?.headText || `Sehr geehrte Damen und Herren,\n\nvielen Dank für Ihren Auftrag und das damit verbundene Vertrauen!\n\nHiermit stelle ich Ihnen die folgenden Leistungen in Rechnung:`);

    // Fußtext OHNE Zahlungsziel: sevDesk druckt Zahlungsziel/Fälligkeit aus
    // timeToPay selbst auf die Rechnung (vorher stand es doppelt drauf).
    setFootText(withGreeting('Bitte überweisen Sie den Rechnungsbetrag unter Angabe der Rechnungsnummer auf das unten angegebene Konto.\n\nVielen Dank für die gute Zusammenarbeit.'));

    // Load pending expenses for this customer
    loadPendingExpenses();
  }, [isOpen, customer, periodStart, periodEnd]);

  const loadPendingExpenses = async () => {
    if (!customer?.customerId) return;
    setLoadingExpenses(true);
    try {
      const response = await sevdeskApi.getPendingLineItemsForCustomer(customer.customerId);
      if (response.success && response.data) {
        setPendingExpenses(response.data.items);
        // Bewusst NICHTS vorauswählen: was mit auf die Rechnung kommt, entscheidet der Nutzer
        setSelectedExpenses(new Set());
      }
    } catch (err) {
      console.error('Failed to load pending expenses:', err);
    } finally {
      setLoadingExpenses(false);
    }
  };

  const totalHours = useMemo(() =>
    positions.reduce((sum, p) => sum + p.hours, 0), [positions]
  );

  const totalRoundedHours = useMemo(() =>
    positions.reduce((sum, p) => sum + p.roundedHours, 0), [positions]
  );

  const totalAmount = useMemo(() =>
    positions.reduce((sum, p) => sum + p.amount, 0), [positions]
  );

  // Preis je Weiterberechnung: gepflegter VK (pro Einheit) hat Vorrang, sonst EK + Aufschlag
  const expenseUnit = (exp: PendingLineItem) =>
    exp.resellPrice != null ? exp.resellPrice : exp.unitPrice * (1 + expenseMarkup / 100);
  const expenseTotal = (exp: PendingLineItem) =>
    exp.resellPrice != null ? exp.resellPrice * (exp.quantity || 1) : exp.totalPrice * (1 + expenseMarkup / 100);

  const selectedExpensesTotal = useMemo(() => {
    const sel = pendingExpenses.filter(exp => selectedExpenses.has(exp.id));
    const base = sel.reduce((sum, exp) => sum + exp.totalPrice, 0);
    const total = sel.reduce((sum, exp) => sum + expenseTotal(exp), 0);
    return { base, markup: total - base, total };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingExpenses, selectedExpenses, expenseMarkup]);

  // Gruppen für die Auswahl: Hardware · Software & Lizenzen · Sonstiges
  const expenseGroups = useMemo(() => {
    const groups: Array<{ key: string; label: string; items: PendingLineItem[] }> = [
      { key: 'hardware', label: 'Hardware', items: [] },
      { key: 'software', label: 'Software & Lizenzen', items: [] },
      { key: 'other', label: 'Sonstiges', items: [] },
    ];
    for (const e of pendingExpenses) {
      const g = e.itemType === 'hardware' ? 0 : e.itemType === 'license' || e.itemType === 'subscription' ? 1 : 2;
      groups[g].items.push(e);
    }
    return groups.filter(g => g.items.length > 0);
  }, [pendingExpenses]);
  const toggleGroup = (items: PendingLineItem[]) => {
    const all = items.every(i => selectedExpenses.has(i.id));
    const next = new Set(selectedExpenses);
    items.forEach(i => (all ? next.delete(i.id) : next.add(i.id)));
    setSelectedExpenses(next);
  };

  const grandTotal = useMemo(() =>
    totalAmount + selectedExpensesTotal.total, [totalAmount, selectedExpensesTotal.total]
  );

  const toggleExpenseSelection = (id: string) => {
    const newSelected = new Set(selectedExpenses);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedExpenses(newSelected);
  };

  const toggleAllExpenses = () => {
    if (selectedExpenses.size === pendingExpenses.length) {
      setSelectedExpenses(new Set());
    } else {
      setSelectedExpenses(new Set(pendingExpenses.map(exp => exp.id)));
    }
  };

  const togglePosition = (index: number) => {
    const newExpanded = new Set(expandedPositions);
    if (newExpanded.has(index)) {
      newExpanded.delete(index);
    } else {
      newExpanded.add(index);
    }
    setExpandedPositions(newExpanded);
  };

  const handleGenerateAI = async () => {
    setIsGeneratingAI(true);
    setError(null);

    try {
      const response = await sevdeskApi.generateInvoiceTexts({
        customerId: customer.customerId,
        sevdeskContactId: customer.sevdeskCustomerId || undefined,
        periodStart: toLocalYmd(periodStart),
        periodEnd: toLocalYmd(periodEnd),
        entries: activeEntries.map(e => ({
          description: e.description,
          hours: e.duration / 3600,
          projectName: e.projectName,
        })),
      });

      if (response.success && response.data) {
        setInvoiceHeader(response.data.header);
        setHeadText(response.data.headText);
        setFootText(withGreeting(response.data.footText));

        // Apply AI-generated position texts if available
        if (response.data.positionTexts && response.data.positionTexts.length > 0) {
          setPositions(prev => prev.map((pos, idx) => ({
            ...pos,
            title: response.data.positionTexts[idx] || pos.title,
          })));
        }

        setAiGenerated(true);
      }
    } catch (err: any) {
      setError(err.message || 'KI-Generierung fehlgeschlagen');
    } finally {
      setIsGeneratingAI(false);
    }
  };

  const handleCreateInvoice = async () => {
    setError(null);

    // Pre-check: customer must be linked to a sevdesk contact, otherwise the
    // draft invoice arrives with an empty Kunde-field and the address ends up
    // in the recipient slot — exactly the bug we just fixed server-side.
    if (!isCustomerLinked) {
      setError('Dieser Kunde ist nicht mit einem sevdesk-Kontakt verknüpft. Bitte zuerst verknüpfen, dann die Rechnung erneut anlegen.');
      return;
    }

    setIsCreating(true);
    try {
      const entryIds = activeEntries.map(e => e.id);
      const hourlyRate = customer.hourlyRate || 95;

      // Build positions array with header position first (quantity 0 = bold header in sevDesk)
      const invoicePositions: Array<{
        title: string;
        description: string;
        hours: number;
        amount: number;
        hourlyRate: number;
        isHeader?: boolean;
        quantity?: number;
        unitPrice?: number;
      }> = [
        // Header position (quantity 0 displays as bold header)
        {
          title: 'Dienstleistungen',
          description: '',
          hours: 0,
          amount: 0,
          hourlyRate: 0,
          isHeader: true, // Mark as header for special handling
        },
        // Regular positions
        ...positions.map(pos => ({
          title: pos.title,
          description: pos.description,
          hours: pos.roundedHours,
          amount: pos.amount,
          hourlyRate: hourlyRate,
        })),
      ];

      // Add selected expenses as positions
      const selectedExpenseItems = pendingExpenses.filter(exp => selectedExpenses.has(exp.id));
      if (selectedExpenseItems.length > 0) {
        // Add header for expenses section
        invoicePositions.push({
          title: 'Weiterberechnungen / Lizenzen',
          description: '',
          hours: 0,
          amount: 0,
          hourlyRate: 0,
          isHeader: true,
        });

        // Add each expense as position
        for (const expense of selectedExpenseItems) {
          invoicePositions.push({
            title: expense.description || 'Weiterberechnung',
            // Auf die Kundenrechnung gehört die Seriennummer, nicht der Lieferant
            description: expense.serialNumber ? `Seriennummer: ${expense.serialNumber}` : '',
            hours: 0,
            amount: Math.round(expenseTotal(expense) * 100) / 100,
            hourlyRate: 0,
            quantity: expense.quantity,
            unitPrice: Math.round(expenseUnit(expense) * 100) / 100,
          });
        }
      }

      // Create invoice with grouped positions and custom texts. reportFilename
      // is passed so the backend can substitute {reportFilename} in the
      // per-customer position template.
      const response = await sevdeskApi.createInvoice({
        customerId: customer.customerId,
        entryIds,
        periodStart: toLocalYmd(periodStart),
        periodEnd: toLocalYmd(periodEnd),
        header: invoiceHeader,
        headText: headText,
        footText: footText,
        positions: invoicePositions,
        reportFilename: generateReportFilename(),
        invoiceDate,
      });

      if (response.success) {
        // Mark selected expenses as billed
        if (selectedExpenseItems.length > 0) {
          try {
            await sevdeskApi.markLineItemsBilled(selectedExpenseItems.map(exp => exp.id));
          } catch (markErr) {
            console.error('Failed to mark expenses as billed:', markErr);
            // Don't fail the whole operation - invoice was already created
          }
        }
        // Gegenproben des Servers: Nettosumme + Rechnungsnummer
        const warnings: string[] = [];
        const check = response.data.priceCheck;
        if (check?.status === 'mismatch') {
          const fmt = (v: number | null) => (v ?? 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
          warnings.push(
            `In sevDesk steht ${fmt(check.sevdeskNet)} netto statt ${fmt(check.expectedNet)}. ` +
            (check.switchedTo
              ? `Dein sevDesk-Konto erfasst Preise ${check.switchedTo === 'gross' ? 'brutto' : 'netto'} — die Einstellung ist jetzt angepasst. Bitte die Preise im Entwurf in sevDesk korrigieren (nicht löschen, sonst entsteht eine Nummernlücke).`
              : 'Bitte die Rechnung in sevDesk prüfen.')
          );
        }
        const nc = response.data.numberCheck;
        if (nc?.status === 'duplicate') {
          warnings.push(`Rechnungsnummer ${nc.number} gibt es in sevDesk bereits — bitte sofort in sevDesk prüfen, bevor die Rechnung rausgeht.`);
        } else if (nc?.status === 'gap') {
          warnings.push(
            `Nummernlücke: nach ${nc.previous} wurde ${nc.number} vergeben` +
            (nc.missingCount > 0 ? ` (es fehlen ${nc.missing.join(', ')}${nc.missingCount > nc.missing.length ? ` und ${nc.missingCount - nc.missing.length} weitere` : ''})` : '') +
            '. Meist gelöschte Entwürfe — bitte für die Buchhaltung kurz notieren.'
          );
        } else if (nc?.status === 'out_of_order') {
          warnings.push(`Rechnungsnummer ${nc.number} ist kleiner als die bisher höchste (${nc.previous}) — Nummernkreis in sevDesk prüfen.`);
        }
        if (warnings.length > 0) {
          showToast(`Achtung: ${warnings.join(' ')}`, 'warning', 25000);
        }
        onSuccess(response.data.invoiceNumber);
        onClose();
      } else {
        throw new Error('Rechnungserstellung fehlgeschlagen');
      }
    } catch (err: any) {
      // Race-Fall: lokaler State sagt verknüpft, Server widerspricht (z. B.
      // Verknüpfung wurde inzwischen entfernt). Gleicher UX-Flow wie Pre-Check.
      const message = err?.message || 'Fehler beim Erstellen der Rechnung';
      if (message.includes('CUSTOMER_NOT_LINKED') || message.includes('nicht mit einem sevdesk-Kontakt verknüpft')) {
        setLinkedSevdeskId(null);
        setError('Dieser Kunde ist nicht mit einem sevdesk-Kontakt verknüpft. Bitte zuerst verknüpfen, dann die Rechnung erneut anlegen.');
      } else {
        setError(message);
      }
    } finally {
      setIsCreating(false);
    }
  };

  const updatePositionTitle = (index: number, title: string) => {
    setPositions(prev => prev.map((p, i) =>
      i === index ? { ...p, title } : p
    ));
  };

  const updatePositionDescription = (index: number, description: string) => {
    setPositions(prev => prev.map((p, i) =>
      i === index ? { ...p, description } : p
    ));
  };

  if (!isOpen) return null;

  const formatHours = (hours: number) => {
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    return `${h}:${m.toString().padStart(2, '0')} h`;
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('de-DE', {
      style: 'currency',
      currency: 'EUR',
    }).format(amount);
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-dark-100 rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-dark-border">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">
              Rechnung erstellen
            </h2>
            <p className="text-sm text-gray-500 mt-1">
              {customer.customerName} • {periodStart.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}
            </p>
          </div>
          <IconButton
            icon={<X size={20} />}
            onClick={closeDialog}
            size="lg"
          />
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {!isCustomerLinked && (
            <div className="p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg flex items-center justify-between gap-3 text-amber-800 dark:text-amber-300">
              <div className="flex items-center gap-3">
                <AlertCircle size={20} />
                <span>Dieser Kunde ist nicht mit einem sevdesk-Kontakt verknüpft. Verknüpfen, damit die Rechnung mit korrektem Empfänger ankommt.</span>
              </div>
              <Button
                onClick={() => setLinkDialogOpen(true)}
                variant="primary"
                size="sm"
              >
                Jetzt verknüpfen
              </Button>
            </div>
          )}
          {error && (
            <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg flex items-center gap-3 text-red-700 dark:text-red-400">
              <AlertCircle size={20} />
              {error}
            </div>
          )}

          {/* Rechnungs-Vorschau — bewusst als "Papier" mit festen Farben,
              damit sie in Light und Dark wie das spätere Dokument aussieht */}
          {showPreview && (
            <div className="border border-gray-300 dark:border-dark-border rounded-xl overflow-hidden shadow-inner">
              {/* Text in EINEM Element — als direkte Flex-Kinder liefen Text und <strong> als Spalten nebeneinander */}
              <div className="px-4 py-2 bg-gray-100 dark:bg-dark-200 text-xs text-gray-600 dark:text-dark-400 flex items-start gap-2">
                <Eye size={14} className="mt-0.5 flex-shrink-0" />
                <span>Vorschau — die Rechnung wird beim Erstellen als <strong>Entwurf in sevDesk</strong> angelegt und kann dort noch geprüft werden.</span>
              </div>
              <div className="bg-white text-gray-900 p-6 space-y-4 text-sm">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-semibold">{customer.customerName}</p>
                    <p className="text-xs text-gray-500">Anschrift laut sevDesk-Kontakt</p>
                  </div>
                  <div className="text-right text-xs text-gray-600">
                    <p>Rechnungsdatum: {new Date(`${invoiceDate}T12:00:00`).toLocaleDateString('de-DE')}</p>
                    <p className="font-medium text-gray-900">
                      Leistungszeitraum: {periodStart.toLocaleDateString('de-DE')} – {periodEnd.toLocaleDateString('de-DE')}
                    </p>
                  </div>
                </div>

                <p className="text-base font-bold">{invoiceHeader || 'Ohne Betreff'}</p>
                {headText && <p className="whitespace-pre-wrap text-gray-700">{headText}</p>}

                <table className="w-full text-xs border-t border-b border-gray-300">
                  <thead>
                    <tr className="text-left text-gray-500 border-b border-gray-200">
                      <th className="py-1.5 pr-2 font-medium">Pos.</th>
                      <th className="py-1.5 pr-2 font-medium">Bezeichnung</th>
                      <th className="py-1.5 pr-2 font-medium text-right">Menge</th>
                      <th className="py-1.5 pr-2 font-medium text-right">Einzelpreis</th>
                      <th className="py-1.5 font-medium text-right">Gesamt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {positions.map((pos, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-1.5 pr-2 text-gray-500">{idx + 1}</td>
                        <td className="py-1.5 pr-2">
                          <span className="font-medium">{pos.title}</span>
                          {pos.description && (
                            <span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-gray-500">{pos.description}</span>
                          )}
                          {customer.hasPositionTemplate && (
                            <span className="block italic text-gray-400">+ Text aus Kunden-Template</span>
                          )}
                        </td>
                        <td className="py-1.5 pr-2 text-right whitespace-nowrap">{pos.roundedHours.toFixed(2).replace('.', ',')} Std.</td>
                        <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                          {formatCurrency(pos.roundedHours > 0 ? pos.amount / pos.roundedHours : 0)}
                        </td>
                        <td className="py-1.5 text-right whitespace-nowrap font-medium">{formatCurrency(pos.amount)}</td>
                      </tr>
                    ))}
                    {pendingExpenses
                      .filter(e => selectedExpenses.has(e.id))
                      .map((expense, idx) => (
                        <tr key={expense.id} className="align-top">
                          <td className="py-1.5 pr-2 text-gray-500">{positions.length + idx + 1}</td>
                          <td className="py-1.5 pr-2">
                            <span className="font-medium">{expense.description || 'Weiterberechnung'}</span>
                            {expense.serialNumber && (
                              <span className="block text-gray-500">Seriennummer: {expense.serialNumber}</span>
                            )}
                          </td>
                          <td className="py-1.5 pr-2 text-right whitespace-nowrap">{expense.quantity}×</td>
                          <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                            {formatCurrency(expenseUnit(expense))}
                          </td>
                          <td className="py-1.5 text-right whitespace-nowrap font-medium">
                            {formatCurrency(expenseTotal(expense))}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>

                <div className="flex justify-end">
                  <div className="text-right space-y-0.5">
                    <p className="font-bold text-base">Summe netto: {formatCurrency(grandTotal)}</p>
                    <p className="text-xs text-gray-500">zzgl. gesetzl. USt. — finale Beträge laut sevDesk-Entwurf</p>
                  </div>
                </div>

                {footText && <p className="whitespace-pre-wrap text-gray-700 text-xs">{footText}</p>}
              </div>
            </div>
          )}

          {/* AI Button */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between p-4 bg-gradient-to-r from-accent-light to-accent-light dark:from-accent-primary/20 dark:to-accent-primary/20 rounded-xl border border-accent-primary/30 dark:border-accent-primary/40">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 bg-accent-lighter dark:bg-accent-primary/30 rounded-lg">
                <Sparkles size={20} className="text-accent-primary" />
              </div>
              <div>
                <p className="font-medium text-gray-900 dark:text-white">KI-Textgenerierung</p>
                <p className="text-sm text-gray-500">
                  Analysiert bisherige Rechnungen und generiert professionelle Texte
                </p>
              </div>
            </div>
            <Button
              onClick={handleGenerateAI}
              disabled={isGeneratingAI}
              loading={isGeneratingAI}
              variant="primary"
              icon={aiGenerated ? <Check size={16} /> : <Sparkles size={16} />}
              className="w-full sm:w-auto whitespace-nowrap"
            >
              {isGeneratingAI ? 'Generiere...' : aiGenerated ? 'Neu generieren' : 'Texte generieren'}
            </Button>
          </div>

          {/* Invoice Header */}
          <div className="space-y-4">
            <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <FileText size={18} />
              Rechnungstexte
            </h3>

            <div className="grid gap-4">
              <div>
                <label htmlFor="invoice-date" className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-1">
                  Rechnungsdatum
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="invoice-date"
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => e.target.value && setInvoiceDate(e.target.value)}
                    className="px-3 py-2 border border-gray-300 dark:border-dark-border rounded-lg bg-white dark:bg-dark-200 text-gray-900 dark:text-white focus:ring-2 focus:ring-orange-500"
                  />
                  <button type="button" onClick={() => setInvoiceDate(toLocalYmd(new Date()))}
                    className="px-2.5 py-1 rounded-full text-xs border border-gray-300 dark:border-dark-border text-gray-700 dark:text-dark-500 hover:border-accent-primary">
                    Heute
                  </button>
                  <button type="button" onClick={() => setInvoiceDate(toLocalYmd(periodEnd))}
                    className="px-2.5 py-1 rounded-full text-xs border border-gray-300 dark:border-dark-border text-gray-700 dark:text-dark-500 hover:border-accent-primary">
                    Ende Leistungszeitraum
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-1">
                  Betreff / Header
                </label>
                <input
                  type="text"
                  value={invoiceHeader}
                  onChange={(e) => setInvoiceHeader(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-dark-border rounded-lg bg-white dark:bg-dark-200 text-gray-900 dark:text-white focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-1">
                  Einleitungstext
                </label>
                <textarea
                  value={headText}
                  onChange={(e) => setHeadText(e.target.value)}
                  rows={3}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-dark-border rounded-lg bg-white dark:bg-dark-200 text-gray-900 dark:text-white focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-1">
                  Schlusstext
                </label>
                <input
                  type="text"
                  value={footText}
                  onChange={(e) => setFootText(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-dark-border rounded-lg bg-white dark:bg-dark-200 text-gray-900 dark:text-white focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </div>
          </div>

          {/* Positions */}
          <div className="space-y-4">
            <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Clock size={18} />
              Positionen ({positions.length} Projekte)
            </h3>
            {excludedIds.size > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-3 py-2 text-sm text-amber-800 dark:text-amber-300" data-testid="excluded-hint">
                <span>{excludedIds.size} Leistung{excludedIds.size === 1 ? '' : 'en'} als nicht abrechenbar markiert – nicht auf dieser Rechnung.</span>
                <button
                  type="button"
                  onClick={async () => {
                    const ids = Array.from(excludedIds);
                    try {
                      await sevdeskApi.setEntriesBillable(ids, true);
                      setExcludedIds(new Set());
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Konnte nicht geändert werden', 'error');
                    }
                  }}
                  className="font-medium underline hover:no-underline"
                >
                  Alle wieder abrechnen
                </button>
              </div>
            )}

            <div className="space-y-3">
              {positions.map((position, index) => (
                <div
                  key={index}
                  className="border border-gray-200 dark:border-dark-border rounded-lg overflow-hidden"
                >
                  {/* Position Header */}
                  <div
                    className="flex items-center justify-between p-4 bg-gray-50 dark:bg-dark-200/50 cursor-pointer"
                    onClick={() => togglePosition(index)}
                  >
                    <div className="flex-1">
                      <input
                        type="text"
                        value={position.title}
                        onChange={(e) => {
                          e.stopPropagation();
                          updatePositionTitle(index, e.target.value);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        className="w-full font-medium text-gray-900 dark:text-white bg-transparent border-b border-transparent hover:border-gray-300 focus:border-orange-500 focus:outline-none"
                        placeholder="Positionsbezeichnung"
                      />
                      <p className="text-sm text-gray-500 mt-1">
                        {position.entries.length} Einträge • {formatHours(position.roundedHours)} • {formatCurrency(position.amount)}
                      </p>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="font-bold text-gray-900 dark:text-white">
                          {formatCurrency(position.amount)}
                        </p>
                      </div>
                      {expandedPositions.has(index) ? (
                        <ChevronUp size={20} className="text-gray-400" />
                      ) : (
                        <ChevronDown size={20} className="text-gray-400" />
                      )}
                    </div>
                  </div>

                  {/* Position Details */}
                  {expandedPositions.has(index) && (
                    <div className="p-4 space-y-3 bg-white dark:bg-dark-100">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-dark-500 mb-1">
                          Beschreibung
                        </label>
                        <textarea
                          value={position.description}
                          onChange={(e) => updatePositionDescription(index, e.target.value)}
                          rows={2}
                          placeholder="Tätigkeit: IT Consulting im Bereich..."
                          className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-dark-border rounded-lg bg-white dark:bg-dark-200 text-gray-900 dark:text-white focus:ring-2 focus:ring-orange-500"
                        />
                      </div>

                      <div className="text-sm text-gray-500">
                        <p className="font-medium mb-2">Enthaltene Einträge:</p>
                        <ul className="space-y-1 max-h-48 overflow-y-auto">
                          {position.entries.map((entry, entryIdx) => (
                            <li key={entryIdx} className="flex items-center justify-between gap-2" data-testid="invoice-entry">
                              <span className="truncate flex-1">
                                {entry.ticketNumber && <span className="text-orange-600">{entry.ticketNumber}: </span>}
                                {entry.description || 'Keine Beschreibung'}
                              </span>
                              <span className="whitespace-nowrap">
                                {formatHours(entry.duration / 3600)}
                              </span>
                              <button
                                type="button"
                                onClick={() => setEntryBillable(entry.id, false)}
                                disabled={togglingId === entry.id}
                                title="Leistung nicht abrechnen (wird als nicht abrechenbar markiert)"
                                className="flex-shrink-0 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-gray-500 dark:text-dark-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
                              >
                                {togglingId === entry.id ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
                                <span className="hidden sm:inline">Nicht abrechnen</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Expenses / Rebilling Section */}
          {(pendingExpenses.length > 0 || loadingExpenses) && (
            <div className="space-y-4">
              <div
                className="flex items-center justify-between cursor-pointer"
                onClick={() => setExpandedExpenses(!expandedExpenses)}
              >
                <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  <ShoppingCart size={18} />
                  Weiterberechnungen ({pendingExpenses.length})
                  {selectedExpenses.size > 0 && (
                    <span className="text-sm font-normal text-gray-500">
                      • {selectedExpenses.size} ausgewählt
                    </span>
                  )}
                </h3>
                <div className="flex items-center gap-3">
                  {selectedExpensesTotal.total > 0 && (
                    <span className="font-medium text-gray-900 dark:text-white">
                      {formatCurrency(selectedExpensesTotal.total)}
                    </span>
                  )}
                  {expandedExpenses ? (
                    <ChevronUp size={20} className="text-gray-400" />
                  ) : (
                    <ChevronDown size={20} className="text-gray-400" />
                  )}
                </div>
              </div>

              {expandedExpenses && (
                <div className="space-y-3">
                  {loadingExpenses ? (
                    <div className="flex items-center justify-center py-4 text-gray-500">
                      <Loader2 size={20} className="animate-spin mr-2" />
                      Lade offene Ausgaben...
                    </div>
                  ) : pendingExpenses.length > 0 ? (
                    <>
                      {/* Markup Input */}
                      <div className="flex items-center gap-4 p-3 bg-gray-50 dark:bg-dark-200 rounded-lg">
                        <div className="flex items-center gap-2">
                          <Percent size={16} className="text-gray-400" />
                          <label className="text-sm font-medium text-gray-700 dark:text-dark-500">
                            Aufschlag
                          </label>
                        </div>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={expenseMarkup}
                          onChange={(e) => setExpenseMarkup(Math.max(0, Math.min(100, parseInt(e.target.value) || 0)))}
                          className="w-20 px-2 py-1 text-sm border border-gray-300 dark:border-dark-border rounded bg-white dark:bg-dark-100 text-gray-900 dark:text-white text-center"
                        />
                        <span className="text-sm text-gray-500">%</span>
                        {expenseMarkup > 0 && (
                          <span className="text-sm text-green-600 dark:text-green-400">
                            (+{formatCurrency(selectedExpensesTotal.markup)})
                          </span>
                        )}
                      </div>

                      {/* Select All Toggle */}
                      <div className="flex items-center justify-between px-1">
                        <button
                          onClick={toggleAllExpenses}
                          className="text-sm text-accent-primary hover:underline"
                        >
                          {selectedExpenses.size === pendingExpenses.length ? 'Alle abwählen' : 'Alle auswählen'}
                        </button>
                        <span className="text-sm text-gray-500">
                          Basis: {formatCurrency(selectedExpensesTotal.base)}
                        </span>
                      </div>

                      <p className="text-xs text-gray-500 dark:text-dark-400 px-1">
                        Wähle, was auf diese Rechnung soll — der Rest bleibt offen für eine spätere Rechnung.
                        Mit gepflegtem VK wird der VK berechnet, sonst Einkaufspreis + Aufschlag.
                      </p>

                      {/* Weiterberechnungen nach Art gruppiert */}
                      <div className="space-y-4 max-h-[50vh] overflow-y-auto pr-1">
                        {expenseGroups.map(group => {
                          const allSel = group.items.every(i => selectedExpenses.has(i.id));
                          return (
                            <div key={group.key} className="space-y-2" data-testid={`expense-group-${group.key}`}>
                              <div className="flex items-center justify-between px-1">
                                <span className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-400">
                                  {group.label} ({group.items.length})
                                </span>
                                <button type="button" onClick={() => toggleGroup(group.items)} className="text-xs text-accent-primary hover:underline">
                                  {allSel ? 'keine' : 'alle'}
                                </button>
                              </div>
                              {group.items.map((expense) => (
                          <div
                            key={expense.id}
                            data-testid="expense-item"
                            className={`flex items-start gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${
                              selectedExpenses.has(expense.id)
                                ? 'border-accent-primary bg-accent-light dark:bg-accent-primary/10'
                                : 'border-gray-200 dark:border-dark-border hover:bg-gray-50 dark:hover:bg-dark-200'
                            }`}
                            onClick={() => toggleExpenseSelection(expense.id)}
                          >
                            <input
                              type="checkbox"
                              checked={selectedExpenses.has(expense.id)}
                              onChange={() => toggleExpenseSelection(expense.id)}
                              onClick={(e) => e.stopPropagation()}
                              className="mt-1 rounded border-gray-300 text-accent-primary focus:ring-accent-primary"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-gray-900 dark:text-white break-words">
                                {expense.description || 'Ohne Beschreibung'}
                              </p>
                              <p className="text-sm text-gray-500 dark:text-dark-400">
                                {expense.vendorName && <span>{expense.vendorName} • </span>}
                                {expense.quantity}× EK {formatCurrency(expense.unitPrice)}
                                {expense.invoiceDate && (
                                  <span> • {new Date(expense.invoiceDate).toLocaleDateString('de-DE')}</span>
                                )}
                                {expense.serialNumber && <span> • SN {expense.serialNumber}</span>}
                              </p>
                            </div>
                            <div className="text-right flex-shrink-0">
                              <p className="font-medium text-gray-900 dark:text-white">
                                {formatCurrency(expenseTotal(expense))}
                              </p>
                              <p className="text-xs text-gray-500">
                                {expense.resellPrice != null ? 'VK' : expenseMarkup > 0 ? `EK +${expenseMarkup} %` : 'EK'}
                              </p>
                            </div>
                          </div>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-gray-500 dark:text-dark-400 py-2">
                      Keine offenen Weiterberechnungen für diesen Kunden.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 sm:p-6 border-t border-gray-200 dark:border-dark-border bg-gray-50 dark:bg-dark-100/50">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1 min-w-0">
              <p className="text-sm text-gray-500 dark:text-dark-400">
                Gesamtstunden: {formatHours(totalHours)} → aufgerundet: {formatHours(totalRoundedHours)}
                {selectedExpensesTotal.total > 0 && (
                  <span> + Weiterberechnungen: {formatCurrency(selectedExpensesTotal.total)}</span>
                )}
              </p>
              <p className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Euro size={20} />
                {formatCurrency(grandTotal)} netto
              </p>
            </div>

            {/* Handy: Erstellen volle Breite oben, Nebenaktionen darunter — vorher lief
                „Rechnung erstellen“ rechts aus dem Bildschirm */}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:gap-3">
              <div className="flex gap-2 sm:gap-3">
                <Button
                  onClick={closeDialog}
                  variant="secondary"
                  className="flex-1 sm:flex-none"
                >
                  Abbrechen
                </Button>
                <Button
                  onClick={() => setShowPreview(v => !v)}
                  variant="secondary"
                  icon={<Eye size={18} />}
                  className="flex-1 sm:flex-none whitespace-nowrap"
                >
                  {showPreview ? 'Vorschau aus' : 'Vorschau'}
                </Button>
              </div>
              <Button
                onClick={handleCreateInvoice}
                disabled={isCreating || positions.length === 0}
                loading={isCreating}
                variant="warning"
                icon={<FileText size={18} />}
                className="w-full sm:w-auto whitespace-nowrap"
              >
                {isCreating ? 'Erstelle...' : 'Rechnung erstellen'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Inline customer-sevdesk link dialog. Constructs a minimal Customer
          stub from BillingSummaryItem because CustomerSevdeskLink only reads
          id/name/sevdeskCustomerId. */}
      <CustomerSevdeskLink
        customer={{
          id: customer.customerId,
          name: customer.customerName,
          sevdeskCustomerId: effectiveSevdeskCustomerId ?? undefined,
        } as Customer}
        isOpen={linkDialogOpen}
        onClose={() => setLinkDialogOpen(false)}
        onLinked={() => {
          // The link dialog updates the DB but we don't get the new sevdesk-id
          // back. The user should re-trigger the push — server will return the
          // proper error if linking didn't actually succeed.
          setLinkDialogOpen(false);
          setError(null);
          // Mark as "presumably linked" so the warning banner goes away. If the
          // user pushes and server says CUSTOMER_NOT_LINKED, we flip back via
          // the catch-handler in handleCreateInvoice.
          setLinkedSevdeskId('__pending__');
        }}
      />
    </div>
  );
};
