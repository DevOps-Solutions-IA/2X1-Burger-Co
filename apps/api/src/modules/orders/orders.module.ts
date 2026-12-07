import { Module } from '@nestjs/common';
import { DeliveryModule } from '../../delivery/delivery.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { SalesModule } from '../sales/sales.module';
import { SofiaModule } from '../sofia/sofia.module';
import { TablesModule } from '../tables/tables.module';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { DeliveryOperationsModule } from '../delivery-operations/delivery-operations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { DeliveryWorkflowConsequenceWorker } from './delivery-workflow-consequence.worker';
import { DeliveryRiderHistoryController } from './delivery-rider-history.controller';
import { DeliveryRiderHistoryService } from './delivery-rider-history.service';
import { CustomerNotificationController } from './customer-notifications/customer-notification.controller';
import { CustomerNotificationService } from './customer-notifications/customer-notification.service';
import { OperationalWhatsappReadinessController } from './customer-notifications/operational-whatsapp-readiness.controller';
import { SecureCommandModule } from '../secure-command/secure-command.module';
import { WhatsappTransactionalPolicyModule } from '../whatsapp-channel/transactional-policy/whatsapp-transactional-policy.module';

import { KitchenDeviceService } from './kitchen-device.service';
import { KitchenDeviceController, KitchenDeviceAdminController } from './kitchen-device.controller';

@Module({
  imports: [SalesModule, RealtimeModule, DeliveryModule, DeliveryOperationsModule, NotificationsModule, TablesModule, SofiaModule, SecureCommandModule, WhatsappTransactionalPolicyModule],
  controllers: [KitchenDeviceController, KitchenDeviceAdminController, OrdersController, DeliveryRiderHistoryController, CustomerNotificationController, OperationalWhatsappReadinessController],
  providers: [KitchenDeviceService, OrdersService, DeliveryWorkflowConsequenceWorker, DeliveryRiderHistoryService, CustomerNotificationService],
  exports: [OrdersService],
})
export class OrdersModule {}
