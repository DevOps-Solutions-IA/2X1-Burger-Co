import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DeliveryExternalDataService } from '../providers/delivery-external-data.service';
import { DeliveryPricingEngine } from './delivery-pricing.engine';
import { DELIVERY_TARIFF_KEY, resolveDeliveryTariffSnapshot } from './delivery-tariff-policy';
import { resolveBogotaScheduleMode } from './delivery-pricing.schedule';
import type { DeliveryPricingRequest, DeliveryPricingResult } from './delivery-pricing.types';

@Injectable()
export class DeliveryPricingService {
  private readonly engine = new DeliveryPricingEngine();

  constructor(
    @Optional() private readonly externalDataService?: DeliveryExternalDataService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  quote(request: DeliveryPricingRequest) {
    return this.engine.quote(request);
  }

  async estimate(request: DeliveryPricingRequest, includeDestinationEvidence = false) {
    let tariff;
    try {
      tariff = resolveDeliveryTariffSnapshot(this.prisma
        ? await this.prisma.setting.findUnique({ where: { key: DELIVERY_TARIFF_KEY }, select: { value: true } })
        : null);
    } catch {
      throw new ServiceUnavailableException({ code: 'DELIVERY_TARIFF_UNAVAILABLE', message: 'No se pudo verificar la configuración de tarifas.' });
    }
    const requestedAt = new Date();
    const operationalRequest: DeliveryPricingRequest = {
      ...request, requestedAt, scheduleMode: resolveBogotaScheduleMode(requestedAt),
    };
    const context = this.externalDataService
      ? await this.externalDataService.resolveDeliveryContext({
          customerId: request.customerId ?? undefined,
          addressText: request.addressText ?? undefined,
          neighborhood: request.neighborhood ?? undefined,
          reference: request.reference ?? undefined,
          city: request.city ?? undefined,
          state: request.state ?? undefined,
          country: request.country ?? undefined,
          latitude: request.location?.latitude ?? request.latitude ?? undefined,
          longitude: request.location?.longitude ?? request.longitude ?? undefined,
          locationProvider: request.location?.provider ?? undefined,
          locationPlaceId: request.location?.placeId ?? undefined,
          locationFormattedAddress: request.location?.formattedAddress ?? undefined,
          locationConfidence: request.location?.confidence ?? undefined,
          orderSubtotal: request.orderSubtotal,
          requestedAt,
        })
      : null;
    const result = new DeliveryPricingEngine(tariff.policy).quote({ ...operationalRequest, context });
    if (tariff.revision > 0) {
      result.breakdown.push({ code: 'TARIFF_POLICY_REVISION', label: 'Versión de tarifas', amount: 0,
        metadata: { revision: tariff.revision } });
    }

    const auditId = await this.auditEstimate(operationalRequest, result).catch(() => null);

    const geocodedDestination = includeDestinationEvidence && context?.geocoding.attempted
      ? context.destination
      : undefined;
    const verifiedSelection = includeDestinationEvidence ? context?.verifiedSelection : undefined;
    return {
      ...result,
      auditId,
      ...(geocodedDestination && { geocodedDestination }),
      ...(verifiedSelection && { verifiedSelection }),
    };
  }

  private async auditEstimate(request: DeliveryPricingRequest, result: DeliveryPricingResult) {
    if (!this.prisma) return null;

    const audit = await this.prisma.deliveryPricingAudit.create({
      data: {
        customerId: request.customerId ?? null,
        operatorId: request.operatorId ?? null,
        requestJson: sanitizeJson(request),
        resultJson: sanitizeJson(result),
        suggestedFee: result.suggestedFee != null ? new Prisma.Decimal(result.suggestedFee) : null,
        finalFee: result.finalFee != null ? new Prisma.Decimal(result.finalFee) : null,
        manualEdited: result.manualEdited,
        manualEditReason: result.manualEditReason,
        calculationVersion: result.calculationVersion,
        providerSummaryJson: sanitizeJson(result.providerUsage),
      },
    });
    return audit.id;
  }
}

function sanitizeJson(value: unknown) {
  return JSON.parse(JSON.stringify(value, (_key, nested) => (nested instanceof Date ? nested.toISOString() : nested))) as Prisma.InputJsonValue;
}
