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

@Module({
  imports: [SalesModule, RealtimeModule, DeliveryModule, DeliveryOperationsModule, NotificationsModule, TablesModule, SofiaModule],
  controllers: [OrdersController, DeliveryRiderHistoryController],
  providers: [OrdersService, DeliveryWorkflowConsequenceWorker, DeliveryRiderHistoryService],
  exports: [OrdersService],
})
export class OrdersModule {}
