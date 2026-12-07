import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import { requireRole } from "../../common/access";
import { db } from "../../common/db";
import { Actor, Payload, civil } from "../inventory/stock";
import { adjustOrder } from "./adjust-order";
import { confirmOrder } from "./confirm-order";
import { scopedOrder } from "./order-scope";
import {
  cleanupReservations,
  createReservation,
  releaseReservation,
} from "./reservations";
type Request = { user: Actor };
const manage = (user: Actor) => requireRole(user, "admin", "sales");
@Controller("orders")
export class OrdersController {
  private cleanupTimer?: ReturnType<typeof setInterval>;
  onModuleInit() {
    this.cleanupTimer = setInterval(
      () =>
        void cleanupReservations().catch(() =>
          console.error("reservation_cleanup_failed"),
        ),
      60000,
    );
    this.cleanupTimer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.cleanupTimer);
  }
  @Get("options") async options(@Req() req: Request) {
    manage(req.user);
    const scopeParams = [req.user.role, req.user.id];
    const inquiries = (
      await db.query(
        `SELECT i.*,i.delivery_date::text,p.code AS project_code FROM inquiry_lines i JOIN projects p ON p.id=i.project_id WHERE i.confirmed AND ($1!='sales' OR p.owner_id=$2) ORDER BY p.code,i.species`,
        scopeParams,
      )
    ).rows;
    const quotes = (
      await db.query(
        `SELECT q.id,q.version,q.total_cents,p.code AS project_code,q.valid_until::text FROM quotes q JOIN projects p ON p.id=q.project_id WHERE q.status='published' AND q.valid_until>=timezone('Asia/Shanghai',now())::date AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.quote_id=q.id) AND ($1!='sales' OR p.owner_id=$2) ORDER BY p.code,q.version DESC`,
        scopeParams,
      )
    ).rows;
    const lines = (
      await db.query(
        `SELECT id,quote_id,inquiry_line_id,description,quantity,spec FROM quote_lines WHERE quote_id=ANY($1::uuid[]) AND kind='tree'`,
        [quotes.map((q) => q.id)],
      )
    ).rows;
    return {
      inquiries,
      quotes: quotes.map((q) => ({
        ...q,
        lines: lines.filter((l) => l.quote_id === q.id),
      })),
    };
  }
  @Get("reservations") async reservations(@Req() req: Request) {
    requireRole(req.user, "sales", "admin", "boss");
    return (
      await db.query(
        `SELECT r.*,CASE WHEN status='active' AND expires_at<=clock_timestamp() THEN 'expired' ELSE status END AS status,b.code AS batch_code,p.code AS project_code,i.species FROM reservations r JOIN batches b ON b.id=r.batch_id JOIN inquiry_lines i ON i.id=r.inquiry_line_id JOIN projects p ON p.id=i.project_id WHERE ($1!='sales' OR p.owner_id=$2) ORDER BY r.created_at DESC`,
        [req.user.role, req.user.id],
      )
    ).rows;
  }
  @Post("reservations") async reserve(
    @Req() req: Request,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    return createReservation(req, b, key);
  }
  @Post("reservations/cleanup") async cleanup(@Req() req: Request) {
    requireRole(req.user, "admin");
    return cleanupReservations();
  }
  @Post("reservations/:id/cancel") async release(
    @Req() req: Request,
    @Param("id") rid: string,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    return releaseReservation(req, rid, b, key);
  }
  @Get() async list(@Req() req: Request) {
    return (
      await db.query(
        `SELECT o.id,o.code,${req.user.role === "nursery" ? "" : "o.project_id,p.code AS project_code,"}o.delivery_date::text,o.status,o.version,p.name AS project_name,p.delivery_location FROM orders o JOIN projects p ON p.id=o.project_id WHERE ($1!='sales' OR p.owner_id=$2) ORDER BY o.created_at DESC`,
        [req.user.role, req.user.id],
      )
    ).rows;
  }
  @Get(":id") async detail(@Req() req: Request, @Param("id") key: string) {
    requireRole(req.user, "admin", "boss", "sales", "finance");
    const order = await scopedOrder(db, req.user, key);
    const lines = (
      await db.query(
        "SELECT l.*,q.description FROM order_lines l JOIN quote_lines q ON q.id=l.quote_line_id WHERE order_id=$1",
        [key],
      )
    ).rows;
    const allocations = (
      await db.query(
        `SELECT l.planned_arrival_on::text,a.id,a.order_line_id,a.batch_id,a.quantity,a.shipped,a.issue_id,a.reservation_id,${req.user.role === "sales" ? "" : "a.unit_cost_cents,a.cost_confirmed,"}b.code AS batch_code,b.plot_id,p.name AS plot_name FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN batches b ON b.id=a.batch_id JOIN plots p ON p.id=b.plot_id WHERE l.order_id=$1`,
        [key],
      )
    ).rows;
    const milestones = (
      await db.query(
        "SELECT *,due_date::text FROM milestones WHERE order_id=$1 ORDER BY milestones.due_date,milestones.id",
        [key],
      )
    ).rows;
    return {
      order: {
        id: order.id,
        code: order.code,
        project_id: order.project_id,
        project_name: order.project_name,
        delivery_location: order.delivery_location,
        quote_id: order.quote_id,
        contract_ref: order.contract_ref,
        customer_confirmation: order.customer_confirmation,
        version: order.version,
        status: order.status,
        delivery_date: civil(order.delivery_date),
      },
      lines,
      allocations,
      milestones,
    };
  }
  @Post() async create(
    @Req() req: Request,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    return confirmOrder(req, b, key);
  }
  @Post(":id/adjust") async adjust(
    @Req() req: Request,
    @Param("id") oid: string,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    return adjustOrder(req, oid, b, key);
  }
}
