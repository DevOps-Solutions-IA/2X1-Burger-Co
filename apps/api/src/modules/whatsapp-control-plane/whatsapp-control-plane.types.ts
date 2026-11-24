export const WHATSAPP_CONTROL_PLANE_SETTING_KEY = 'whatsapp.control-plane.v1';
export const WHATSAPP_CAPABILITIES = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose', 'sofia'] as const;
export type WhatsappCapability = typeof WHATSAPP_CAPABILITIES[number];
export type WhatsappRequested = Record<WhatsappCapability, boolean>;
export interface WhatsappControlPlaneDocument {
  schemaVersion: 1;
  revision: number;
  requested: WhatsappRequested;
}
export interface WhatsappEffectiveCapability {
  enabled: boolean;
  state: 'DISABLED' | 'BLOCKED' | 'READY';
  blockers: string[];
}
export interface WhatsappControlPlaneResponse extends WhatsappControlPlaneDocument {
  effective: Record<WhatsappCapability, WhatsappEffectiveCapability>;
}
