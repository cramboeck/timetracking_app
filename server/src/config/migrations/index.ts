import { PoolClient } from 'pg';
import * as m001 from './001-core-tables';
import * as m002 from './002-portal-push';
import * as m003 from './003-org-multitenancy';
import * as m004 from './004-crm';
import * as m005 from './005-task-hub';
import * as m006 from './006-contracts';
import * as m007 from './007-sevdesk-billing';
import * as m008 from './008-clockodo-m365';
import * as m009 from './009-social-media';
import * as m010 from './010-invoice-inbox';
import * as m011 from './011-worktime-hr';
import * as m012 from './012-schema-sweep';
import * as m013 from './013-invoice-ssot';
import * as m014 from './014-ticket-email-misc';
import * as m015 from './015-legacy-cleanups';
import * as m016 from './016-line-items-vuln';
import * as m017 from './017-gps-stamping';
import * as m018 from './018-gps-customer-matching';
import * as m019 from './019-resell-prices';
import * as m020 from './020-license-requests';
import * as m021 from './021-api-tokens';
import * as m022 from './022-contact-unification';
import * as m023 from './023-customer-master-data';
import * as m024 from './024-customer-logos';
import * as m025 from './025-assets';
import * as m026 from './026-asset-professional';
import * as m027 from './027-agent-security';
import * as m028 from './028-agent-proposals';
import * as m029 from './029-purchase-orders';
import * as m030 from './030-agent-package';
import * as m031 from './031-sevdesk-price-mode';
import * as m032 from './032-customer-billing-email';
import * as m033 from './033-invoice-proposals';
import * as m034 from './034-goods-receipt';
import * as m035 from './035-order-invoice-billing';
import * as m036 from './036-order-recognition-v2';
import * as m037 from './037-anthropic-current-models';
import * as m038 from './038-interaction-email-meta';
import * as m039 from './039-ticket-alert-dedupe';
import * as m040 from './040-clean-legacy-email-descriptions';
import * as m041 from './041-bookstack';
import * as m042 from './042-agent-crm-proposals';
import * as m043 from './043-portal-self-registration';
import * as m044 from './044-org-role-finance';

export interface Migration {
  name: string;
  run: (client: PoolClient) => Promise<void>;
}

/**
 * Geordnete Migrationsliste — die Reihenfolge entspricht exakt dem frueheren
 * monolithischen initializeDatabase()-Body. Neue Migrationen werden als neue
 * nummerierte Datei ANS ENDE angehaengt (niemals bestehende umsortieren).
 */
export const MIGRATIONS: Migration[] = [
  { name: '001-core-tables', run: m001.run },
  { name: '002-portal-push', run: m002.run },
  { name: '003-org-multitenancy', run: m003.run },
  { name: '004-crm', run: m004.run },
  { name: '005-task-hub', run: m005.run },
  { name: '006-contracts', run: m006.run },
  { name: '007-sevdesk-billing', run: m007.run },
  { name: '008-clockodo-m365', run: m008.run },
  { name: '009-social-media', run: m009.run },
  { name: '010-invoice-inbox', run: m010.run },
  { name: '011-worktime-hr', run: m011.run },
  { name: '012-schema-sweep', run: m012.run },
  { name: '013-invoice-ssot', run: m013.run },
  { name: '014-ticket-email-misc', run: m014.run },
  { name: '015-legacy-cleanups', run: m015.run },
  { name: '016-line-items-vuln', run: m016.run },
  { name: '017-gps-stamping', run: m017.run },
  { name: '018-gps-customer-matching', run: m018.run },
  { name: '019-resell-prices', run: m019.run },
  { name: '020-license-requests', run: m020.run },
  { name: '021-api-tokens', run: m021.run },
  { name: '022-contact-unification', run: m022.run },
  { name: '023-customer-master-data', run: m023.run },
  { name: '024-customer-logos', run: m024.run },
  { name: '025-assets', run: m025.run },
  { name: '026-asset-professional', run: m026.run },
  { name: '027-agent-security', run: m027.run },
  { name: '028-agent-proposals', run: m028.run },
  { name: '029-purchase-orders', run: m029.run },
  { name: '030-agent-package', run: m030.run },
  { name: '031-sevdesk-price-mode', run: m031.run },
  { name: '032-customer-billing-email', run: m032.run },
  { name: '033-invoice-proposals', run: m033.run },
  { name: '034-goods-receipt', run: m034.run },
  { name: '035-order-invoice-billing', run: m035.run },
  { name: '036-order-recognition-v2', run: m036.run },
  { name: '037-anthropic-current-models', run: m037.run },
  { name: '038-interaction-email-meta', run: m038.run },
  { name: '039-ticket-alert-dedupe', run: m039.run },
  { name: '040-clean-legacy-email-descriptions', run: m040.run },
  { name: '041-bookstack', run: m041.run },
  { name: '042-agent-crm-proposals', run: m042.run },
  { name: '043-portal-self-registration', run: m043.run },
  { name: '044-org-role-finance', run: m044.run },
];
