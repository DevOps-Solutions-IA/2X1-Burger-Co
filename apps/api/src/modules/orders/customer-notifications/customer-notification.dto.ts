import { Equals, IsBoolean, IsIn, IsInt, Max, Min } from 'class-validator';

export const CUSTOMER_NOTIFICATION_EVENTS = ['READY_FOR_PICKUP', 'IN_TRANSIT'] as const;
export type CustomerNotificationEvent = typeof CUSTOMER_NOTIFICATION_EVENTS[number];

export class RequestCustomerNotificationDto {
  @IsIn(CUSTOMER_NOTIFICATION_EVENTS)
  eventType!: CustomerNotificationEvent;

  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  expectedRevision!: number;

  @IsBoolean()
  @Equals(true)
  confirmed!: boolean;
}
