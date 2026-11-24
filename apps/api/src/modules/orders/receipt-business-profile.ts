import { normalizeReceiptBusinessAddress, normalizeReceiptBusinessPhone, sanitizeForReceipt } from './delivery-receipt.renderer';

// Public business contact supplied by the owner, not customer/provider credentials.
const OWNER_CONFIRMED_CONTACT = {
  address: 'Cra 22 # 8A SUR - 04 Local 3',
  phone: '3146465414',
  taxId: '902083395',
  email: '2x1bugerco@gmail.com',
};

export function resolveReceiptBusinessProfile(profile: Record<string, unknown>) {
  const text = (key: string) => typeof profile[key] === 'string' ? sanitizeForReceipt(profile[key] as string) : '';
  return {
    name: text('name') || '2x1 Burger Co',
    address: normalizeReceiptBusinessAddress(text('address')) || OWNER_CONFIRMED_CONTACT.address,
    phone: normalizeReceiptBusinessPhone(text('phone')) || OWNER_CONFIRMED_CONTACT.phone,
    taxId: text('nit') || text('taxId') || OWNER_CONFIRMED_CONTACT.taxId,
    email: text('email') || OWNER_CONFIRMED_CONTACT.email,
  };
}
