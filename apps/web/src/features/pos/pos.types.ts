export type Product = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  salePrice: number | string;
  currentStock: number | string;
  stockMin: number | string;
  category: {
    id: string;
    name: string;
  };
};

export type PaymentMethod = {
  id: string;
  name: string;
  code: string;
};

export type SettingRecord = {
  key: string;
  value: Record<string, unknown>;
};

export type SaleChannel = 'MOSTRADOR' | 'PARA_LLEVAR' | 'MESA' | 'DOMICILIO';

export type CompletedSale = {
  id: string;
  status: 'PAID' | 'PENDING' | 'CANCELLED' | 'REFUNDED';
  createdById: string;
  number: string;
  soldAt: string;
  channel: SaleChannel;
  tableLabel: string | null;
  deliveryReference: string | null;
  customerName: string | null;
  customerPhone?: string | null;
  deliveryFee?: number | string;
  deliveryDistanceKm?: number | string | null;
  deliveryZoneLabel?: string | null;
  notes: string | null;
  subtotal: number | string;
  manualCharge?: number | string;
  discount: number | string;
  total: number | string;
  items: Array<{
    quantity: number | string;
    unitPrice: number | string;
    totalPrice: number | string;
    product: {
      name: string;
    };
  }>;
  payments: Array<{
    amount: number | string;
    receivedAmount?: number | string | null;
    changeAmount?: number | string | null;
    paymentMethod: {
      name: string;
      code: string;
    };
  }>;
};

export type WhatsappSessionStatus = {
  enabled: boolean;
  connectionState: 'DISABLED' | 'DISCONNECTED' | 'CONNECTING' | 'QR_REQUIRED' | 'CONNECTED' | 'ERROR';
  qrDataUrl: string | null;
  businessPhone: string | null;
  linkedAt: string | null;
  updatedAt: string;
  lastError: string | null;
};

export type DeliverySummaryResponse = {
  success: boolean;
  phone: string;
  orderNumber: string;
  sentAt: string;
};

export type WhatsappReceiptResponse = {
  success: boolean;
  phone: string;
  receiptNumber: string;
  sentAt: string;
};

export type TableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'PAYMENT_PENDING' | 'OUT_OF_SERVICE';

export type DiningTable = {
  id: string;
  label: string;
  area: string | null;
  status: TableStatus;
  isActive: boolean;
};

export type OrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'COUNTER';
export type OrderStatus = 'OPEN' | 'IN_PREPARATION' | 'SERVED' | 'PAYMENT_PENDING';

export type CartItem = {
  productId: string;
  name: string;
  code: string;
  categoryName: string;
  kind: Product['kind'];
  price: number;
  priceInput: string;
  stock: number;
  quantity: number;
  usesCustomPrice: boolean;
  notes?: string | null;
  persistedLine?: { quantity: number; unitPrice: number; totalPrice: number };
};

export type PaymentRow = {
  paymentMethodId: string;
  amount: string;
  receivedAmount: string;
};

export type ActiveOrder = {
  id: string;
  revision: number;
  number: string;
  status: OrderStatus | 'PAID' | 'CANCELLED';
  servedAt?: string | null;
  type: OrderType;
  tableId: string | null;
  table: { id: string; label: string } | null;
  assignedWaiterId?: string | null;
  waiterNameSnapshot?: string | null;
  waiterAccessNameSnapshot?: string | null;
  assignedWaiter?: {
    id: string;
    fullName: string;
    accessName?: string | null;
  } | null;
  createdBy?: { id?: string; fullName: string; accessName?: string | null } | null;
  customerName: string | null;
  customerPhone: string | null;
  deliveryReference: string | null;
  deliveryFee: number | string;
  deliveryFeeSuggested?: number | string | null;
  deliveryFeeEdited?: boolean;
  deliveryFeeEditReason?: string | null;
  deliveryPricingStatus?: string | null;
  deliveryPricingConfidence?: string | null;
  deliveryPricingBreakdown?: Array<{ code: string; label: string; amount: number }> | null;
  deliveryCalculationVersion?: string | null;
  deliveryRequiresManualQuote?: boolean;
  deliveryDistanceKm: number | string | null;
  deliveryZoneLabel: string | null;
  deliveryLocationSource?: string | null;
  whatsappDeliveryOrder?: {
    id: string;
    status: string;
    paymentStatus: string;
    paymentMethod: string | null;
    publicPaymentTokenExpiresAt?: string | null;
    paymentLinkCreatedAt?: string | null;
    paymentLinkLastOpenedAt?: string | null;
    paymentLinkOpenCount?: number;
    paymentMethodSelectedAt?: string | null;
    orderReference?: string | null;
    source: string;
    createdByAgentNameSnapshot: string;
    customerNameSnapshot: string | null;
    customerPhoneSnapshot: string | null;
  } | null;
  notes: string | null;
  subtotal: number | string;
  manualCharge: number | string;
  discount: number | string;
  updatedAt: string;
  items: Array<{
    productId: string;
    quantity: number | string;
    unitPrice: number | string;
    totalPrice: number | string;
    notes: string | null;
    product: {
      name: string;
      code: string;
      kind: Product['kind'];
      currentStock: number | string;
      category: {
        name: string;
      };
    };
  }>;
};

export type PosPendingServiceOrder = {
  id: string;
  number: string;
  type: OrderType;
  status: 'PAID';
  revision: number;
  servedAt: string | null;
  openedAt: string;
  updatedAt: string;
  customerName: string | null;
  waiterNameSnapshot: string | null;
  table: { label: string } | null;
  createdBy: { fullName: string } | null;
  assignedWaiter: { fullName: string } | null;
  items: Array<{ quantity: number | string; product: { name: string } }>;
};

export type OrderItemSnapshot = {
  productId: string;
  quantity: number;
  unitPrice: number;
  notes?: string;
};

export type ReplaceOrderItemsPayload = {
  items: OrderItemSnapshot[];
  desiredTotal?: number | null;
  expectedRevision: number;
  adjustmentRequestId?: string;
};

export type DeliveryNeighborhood = { zone: number; fee: number | null; name: string };

export type PosOrderMetadata = {
  catalogNeighborhood?: string;
  catalogManualFee?: number;
  catalogManualReason?: string;
  expectedDeliveryFee?: number;
  type: OrderType;
  status?: OrderStatus;
  tableId?: string;
  assignedWaiterId?: string;
  customerName?: string;
  customerPhone?: string;
  deliveryReference?: string;
  deliveryLatitude?: number;
  deliveryLongitude?: number;
  deliveryLocationProvider?: string;
  deliveryLocationPlaceId?: string;
  deliveryLocationFormattedAddress?: string;
  deliveryLocationConfidence?: 'HIGH' | 'MEDIUM' | 'LOW';
  notes?: string;
};

export type PosOrderSaveState = {
  order: ActiveOrder | null;
  creationUncertain?: boolean;
  reloadRequired?: boolean;
  pendingItems: { fingerprint: string; payload: ReplaceOrderItemsPayload } | null;
  busy: boolean;
};

export type DeliveryPricingEstimate = {
  pricingStatus: string;
  suggestedFee: number | null;
  finalFee: number | null;
  currency?: 'COP';
  canCheckout?: boolean;
  requiresAddressCorrection?: boolean;
  reasonCode?: string;
  humanMessage?: string;
  requiresManualQuote: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  zoneType: string;
  zoneLabel: string | null;
  zoneMatch?: unknown;
  distanceKm: number | null;
  durationMinutes: number | null;
  estimatedMinutes?: number | null;
  weather: { rainIntensity: string; surcharge: number; unavailable: boolean };
  weatherImpact?: { rainIntensity: string; surcharge: number; unavailable: boolean; provider?: string | null };
  schedule: { mode: string; surcharge: number };
  subtotalBenefit: number;
  manualEdited: boolean;
  manualEditReason: string | null;
  breakdown: Array<{ code: string; label: string; amount: number }>;
  warnings: string[];
  providerUsage?: {
    weatherProvider?: string | null;
    geocodingProvider?: string | null;
    routingProvider?: string | null;
    warnings?: string[];
  };
  providersUsed?: {
    weatherProvider?: string | null;
    geocodingProvider?: string | null;
    routingProvider?: string | null;
    warnings?: string[];
  };
  calculationVersion: string;
  auditId?: string | null;
};

export type DeliveryLocationSuggestion = {
  provider: 'google' | 'openrouteservice';
  placeId: string;
  label: string;
  mainText: string;
  secondaryText: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
};

export type DeliveryLocationSearchResponse = {
  suggestions: DeliveryLocationSuggestion[];
  warnings?: string[];
};

export type DeliveryResolvedLocation = {
  provider: 'google' | 'openrouteservice' | 'coordinates';
  placeId?: string | null;
  formattedAddress: string | null;
  latitude: number | null;
  longitude: number | null;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  warnings?: string[];
  humanMessage?: string;
};
