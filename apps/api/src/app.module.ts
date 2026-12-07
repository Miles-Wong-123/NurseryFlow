import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { IdentityGuard } from "./modules/identity/identity.guard";
import { IdentityController } from "./modules/identity/identity.controller";
import { AttachmentsController } from "./modules/attachments/attachments.controller";
import { AuditController } from "./modules/audit/audit.controller";
import { InventoryController } from "./modules/inventory/inventory.controller";
import { OrdersController } from "./modules/orders/orders.controller";
import { FulfillmentController } from "./modules/fulfillment/fulfillment.controller";
import {
  SalesController,
  InquiryController,
  QuotesController,
} from "./modules/sales/sales.controller";
import {
  FinanceController,
  PaymentController,
  CostsController,
} from "./modules/finance/finance.controller";
import { BudgetController } from "./modules/sales/budget.controller";
import { HealthController } from "./modules/health/health.controller";
import { WorkbenchController } from "./modules/workbench/workbench.controller";

@Module({
  controllers: [
    HealthController,
    IdentityController,
    AttachmentsController,
    AuditController,
    InventoryController,
    SalesController,
    InquiryController,
    QuotesController,
    BudgetController,
    OrdersController,
    FulfillmentController,
    FinanceController,
    PaymentController,
    CostsController,
    WorkbenchController,
  ],
  providers: [{ provide: APP_GUARD, useClass: IdentityGuard }],
})
export class AppModule {}
