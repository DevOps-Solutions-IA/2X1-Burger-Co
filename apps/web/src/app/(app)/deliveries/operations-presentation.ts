type SearchableDelivery = {
  number: string;
  customerName?: string | null;
  customerPhone?: string | null;
  deliveryAddressNormalized?: string | null;
  deliveryReference?: string | null;
  assignedRider?: { fullName: string } | null;
};

function normalizeSearch(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function matchesDeliverySearch(order: SearchableDelivery, search: string) {
  const term = normalizeSearch(search);
  if (!term) return true;
  return [order.number, order.customerName, order.customerPhone, order.deliveryAddressNormalized,
    order.deliveryReference, order.assignedRider?.fullName]
    .some(value => value != null && normalizeSearch(value).includes(term));
}
