import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { Button, Input, Select, Textarea } from './ui';
import { contactsApi, CRMContact, ContactRole, PreferredContactMethod } from '../services/api';
import { useToast, useConfirm } from '../contexts/UIContext';

/**
 * Anlegen/Bearbeiten eines CRM-Kontakts (customer_contacts) direkt im
 * CustomerHub. Portal-Zugänge bleiben im eigenen Dialog.
 */
interface Props {
  isOpen: boolean;
  customerId: string;
  contact: CRMContact | null; // null = neuer Kontakt
  onClose: () => void;
  onSaved: () => void;
}

const ROLES: { value: ContactRole; label: string }[] = [
  { value: 'contact', label: 'Ansprechpartner' },
  { value: 'decision_maker', label: 'Entscheider' },
  { value: 'technical', label: 'Technisch' },
  { value: 'billing', label: 'Buchhaltung' },
];

const METHODS: { value: PreferredContactMethod; label: string }[] = [
  { value: 'email', label: 'E-Mail' },
  { value: 'phone', label: 'Telefon' },
  { value: 'portal', label: 'Portal' },
];

const EMPTY = {
  first_name: '', last_name: '', email: '', phone: '', mobile: '',
  job_title: '', department: '', notes: '',
  role: 'contact' as ContactRole, is_primary: false, preferred_contact_method: 'email' as PreferredContactMethod,
};

export function ContactEditDialog({ isOpen, customerId, contact, onClose, onSaved }: Props) {
  const showToast = useToast();
  const confirm = useConfirm();
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [emailError, setEmailError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setEmailError('');
    setForm(contact ? {
      first_name: contact.first_name || '', last_name: contact.last_name || '',
      email: contact.email || '', phone: contact.phone || '', mobile: contact.mobile || '',
      job_title: contact.job_title || '', department: contact.department || '', notes: contact.notes || '',
      role: (ROLES.some(r => r.value === contact.role) ? contact.role : 'contact'),
      is_primary: !!contact.is_primary,
      preferred_contact_method: (METHODS.some(m => m.value === contact.preferred_contact_method) ? contact.preferred_contact_method : 'email'),
    } : EMPTY);
  }, [isOpen, contact]);

  const set = <K extends keyof typeof EMPTY>(key: K, value: (typeof EMPTY)[K]) => setForm(f => ({ ...f, [key]: value }));

  const handleSave = async () => {
    if (!form.last_name.trim()) { showToast('Bitte einen Nachnamen eingeben', 'warning'); return; }
    const email = form.email.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setEmailError('Keine gültige E-Mail-Adresse'); return; }
    setSaving(true);
    try {
      // Leere Felder als '' senden → Server leert sie; E-Mail leer = null (Schema prüft das Format)
      const payload = {
        first_name: form.first_name.trim(), last_name: form.last_name.trim(),
        email: email || null, phone: form.phone.trim(), mobile: form.mobile.trim(),
        job_title: form.job_title.trim(), department: form.department.trim(), notes: form.notes.trim(),
        role: form.role, is_primary: form.is_primary, preferred_contact_method: form.preferred_contact_method,
      };
      if (contact) {
        await contactsApi.update(contact.id, payload as unknown as Parameters<typeof contactsApi.update>[1]);
        showToast('Kontakt gespeichert', 'success');
      } else {
        await contactsApi.create({ ...payload, customer_id: customerId } as unknown as Parameters<typeof contactsApi.create>[0]);
        showToast('Kontakt angelegt', 'success');
      }
      onSaved();
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Speichern fehlgeschlagen', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!contact) return;
    const ok = await confirm({
      title: 'Kontakt löschen',
      message: `${[contact.first_name, contact.last_name].filter(Boolean).join(' ')} wirklich löschen?`,
      variant: 'danger',
      confirmText: 'Löschen',
    });
    if (!ok) return;
    try {
      await contactsApi.delete(contact.id);
      showToast('Kontakt gelöscht', 'success');
      onSaved();
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Löschen fehlgeschlagen', 'error');
    }
  };

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {contact && (
        <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={handleDelete} className="text-red-600 dark:text-red-400">
          Löschen
        </Button>
      )}
      <div className="flex-1" />
      <Button variant="secondary" onClick={onClose}>Abbrechen</Button>
      <Button variant="primary" onClick={handleSave} disabled={saving}>{saving ? 'Speichert…' : 'Speichern'}</Button>
    </div>
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={contact ? 'Kontakt bearbeiten' : 'Neuer Kontakt'} maxWidth="2xl" footer={footer}>
      <form
        className="space-y-4 text-left"
        onSubmit={(e) => { e.preventDefault(); handleSave(); }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input label="Vorname" name="first_name" value={form.first_name} onChange={e => set('first_name', e.target.value)} />
          <Input label="Nachname" name="last_name" required value={form.last_name} onChange={e => set('last_name', e.target.value)} />
          <Input label="Position" name="job_title" value={form.job_title} onChange={e => set('job_title', e.target.value)} />
          <Input label="Abteilung" name="department" value={form.department} onChange={e => set('department', e.target.value)} />
          <Input label="E-Mail" name="email" type="email" value={form.email} error={emailError}
            onChange={e => { set('email', e.target.value); setEmailError(''); }} />
          <Input label="Telefon" name="phone" type="tel" value={form.phone} onChange={e => set('phone', e.target.value)} />
          <Input label="Mobil" name="mobile" type="tel" value={form.mobile} onChange={e => set('mobile', e.target.value)} />
          <Select label="Rolle" name="role" value={form.role} onChange={e => set('role', e.target.value as ContactRole)}>
            {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
          </Select>
          <Select label="Bevorzugter Kontaktweg" name="preferred_contact_method" value={form.preferred_contact_method}
            onChange={e => set('preferred_contact_method', e.target.value as PreferredContactMethod)}>
            {METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </Select>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-dark-500 sm:pt-7">
            <input type="checkbox" checked={form.is_primary} onChange={e => set('is_primary', e.target.checked)}
              className="rounded border-gray-300 text-accent-primary focus:ring-accent-primary" />
            Hauptkontakt
          </label>
        </div>
        <Textarea label="Notizen" name="notes" rows={3} value={form.notes} onChange={e => set('notes', e.target.value)} />
        {contact?.has_portal_access && (
          <p className="text-xs text-gray-500 dark:text-dark-400">
            Dieser Kontakt hat einen Portal-Zugang. Login-Daten und Berechtigungen änderst du über „Portal-Zugänge“.
          </p>
        )}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}

export default ContactEditDialog;
