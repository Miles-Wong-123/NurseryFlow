import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import { db } from "../../common/db";
import { Actor, Payload, civil } from "../inventory/stock";
import { scopedOrder } from "../orders/order-scope";
import { handleDeliveryIssue } from "./delivery-issues";
import { dispatchShipment } from "./dispatch-shipment";
import { acceptShipmentLine, receiveShipmentLine } from "./receipt-acceptance";
type Request = { user: Actor };
@Controller("fulfillment")
export class FulfillmentController {
  @Get("orders/:id") async detail(
    @Req() req: Request,
    @Param("id") key: string,
  ) {
    const order = await scopedOrder(db, req.user, key);
    const allocations = (
      await db.query(
        `SELECT a.id,a.batch_id,a.issue_id,a.quantity,a.shipped,b.code AS batch_code,b.species,p.name AS plot_name,q.description AS specification,l.planned_arrival_on::text,q.spec->>'min_root_ball_cm' AS min_root_ball_cm
      FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN quote_lines q ON q.id=l.quote_line_id JOIN batches b ON b.id=a.batch_id JOIN plots p ON p.id=b.plot_id WHERE l.order_id=$1 ORDER BY l.planned_arrival_on,b.code`,
        [key],
      )
    ).rows;
    const shipments = (
      await db.query(
        "SELECT id,code,vehicle,ship_date::text,documents FROM shipments WHERE order_id=$1 ORDER BY ship_date,code",
        [key],
      )
    ).rows;
    const lines = (
      await db.query(
        `SELECT sl.*,sl.received_on::text,sl.accepted_on::text,b.code AS batch_code FROM shipment_lines sl JOIN shipments s ON s.id=sl.shipment_id JOIN allocations a ON a.id=sl.allocation_id JOIN batches b ON b.id=a.batch_id WHERE s.order_id=$1`,
        [key],
      )
    ).rows;
    const issues = (
      await db.query(
        `SELECT i.*,i.due_date::text,b.code AS batch_code,s.code AS shipment_code FROM delivery_issues i JOIN shipment_lines sl ON sl.id=i.shipment_line_id JOIN shipments s ON s.id=sl.shipment_id JOIN allocations a ON a.id=sl.allocation_id JOIN batches b ON b.id=a.batch_id WHERE s.order_id=$1 ORDER BY i.due_date`,
        [key],
      )
    ).rows;
    const actions = (
      await db.query(
        `SELECT ia.id,ia.issue_id,ia.action,ia.reason,ia.quantity,ia.related_id,ia.created_at${req.user.role === "nursery" ? "" : ",ia.discount_cents"} FROM issue_actions ia WHERE issue_id=ANY($1::uuid[]) ORDER BY created_at`,
        [issues.map((i) => i.id)],
      )
    ).rows;
    return {
      order: {
        id: key,
        code: order.code,
        project_name: order.project_name,
        delivery_location: order.delivery_location,
        delivery_date: civil(order.delivery_date),
        version: order.version,
        status: order.status,
      },
      allocations,
      shipments,
      lines,
      issues,
      actions,
    };
  }
  @Post("shipments") async ship(
    @Req() req: Request,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    return dispatchShipment(req, b, key);
  }
  @Post("lines/:id/receive") async receive(
    @Req() req: Request,
    @Param("id") key: string,
    @Body() b: Payload,
    @Headers("idempotency-key") idem: string,
  ) {
    return receiveShipmentLine(req, key, b, idem);
  }
  @Post("lines/:id/accept") async accept(
    @Req() req: Request,
    @Param("id") key: string,
    @Body() b: Payload,
    @Headers("idempotency-key") idem: string,
  ) {
    return acceptShipmentLine(req, key, b, idem);
  }
  @Post("issues/:id/actions") async handle(
    @Req() req: Request,
    @Param("id") key: string,
    @Body() b: Payload,
    @Headers("idempotency-key") idem: string,
  ) {
    return handleDeliveryIssue(req, key, b, idem);
  }
}
