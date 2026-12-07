import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { audit, requireRole } from "../../common/access";
import { db, transaction } from "../../common/db";
import { confirmBatchCost } from "./batch-cost";
import {
  completeRemeasurement,
  openRemeasurements,
} from "./remeasurement-tasks";
import {
  Actor,
  Payload,
  checkVersion,
  civil,
  code,
  date,
  fail,
  found,
  id,
  integer,
  lockBatches,
  logStock,
  once,
  optionalMeasure,
  proof,
  stock,
  str,
} from "./stock";

type Request = { user: Actor };
const columns =
  "id,code,plot_id,plot_name,parent_id,species,source,planted_on::text,manager,ready_date::text,on_hand,qualified,version,reserved,locked,available,shortfall,measured_on::text,diameter,diameter_basis,unit,tree_shape,photo_verified,measurement_valid,paused,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id";
const visible = (u: Actor) =>
  columns +
  (["admin", "boss", "finance"].includes(u.role)
    ? ",unit_cost_cents,cost_confirmed"
    : "");
const edit = (u: Actor) => requireRole(u, "admin", "nursery");

@Controller("inventory")
export class InventoryController {
  @Get("plots") async plots() {
    return (await db.query("SELECT * FROM plots ORDER BY code")).rows;
  }
  @Post("plots") async createPlot(@Req() req: Request, @Body() b: Payload) {
    edit(req.user);
    return transaction(async (c) => {
      const r = (
        await c.query(
          "INSERT INTO plots(code,name,location,manager) VALUES($1,$2,$3,$4) RETURNING *",
          [
            code("DK"),
            str(b.name, "地块名称"),
            str(b.location, "位置"),
            str(b.manager, "负责人"),
          ],
        )
      ).rows[0];
      await audit(c, req.user, "plot.create", "plot", r.id);
      return r;
    });
  }
  @Get("remeasurements") async tasks(@Req() req: Request) {
    return openRemeasurements(req.user);
  }
  @Get("settings") async settings() {
    return (await db.query("SELECT measurement_days FROM inventory_settings"))
      .rows[0];
  }
  @Post("settings") async configure(@Req() req: Request, @Body() b: Payload) {
    requireRole(req.user, "admin");
    return transaction(async (c) => {
      const r = (
        await c.query(
          "UPDATE inventory_settings SET measurement_days=$1 RETURNING measurement_days",
          [integer(b.measurementDays, "复测有效天数", 1, 730)],
        )
      ).rows[0];
      await audit(
        c,
        req.user,
        "inventory.configure",
        "inventory",
        req.user.id,
        r,
      );
      return r;
    });
  }
  @Get("batches") async batches(
    @Req() req: Request,
    @Query("search") search = "",
    @Query("state") state = "",
    @Query("deliveryDate") when = "",
  ) {
    const delivery = when ? date(when, "交期") : null;
    return (
      await db.query(
        `SELECT ${visible(req.user)},CASE WHEN $3::date IS NULL OR ready_date<=$3 THEN available ELSE 0 END AS available
      FROM inventory_with_cost WHERE (code ILIKE $1 OR species ILIKE $1 OR plot_name ILIKE $1)
      AND ($2='' OR ($2='retest' AND NOT measurement_valid) OR ($2='shortfall' AND shortfall>0) OR ($2='paused' AND paused))
      ORDER BY plot_name,code`,
        ["%" + search + "%", state, delivery],
      )
    ).rows;
  }
  @Get("batches/:id") async detail(
    @Req() req: Request,
    @Param("id") key: string,
  ) {
    const batch = found(
      (
        await db.query(
          `SELECT ${visible(req.user)} FROM inventory_with_cost WHERE id=$1`,
          [id(key)],
        )
      ).rows[0],
    );
    const measurements = (
      await db.query(
        "SELECT m.*,m.measured_on::text,m.photo_taken_on::text,u.display_name AS operator_name FROM measurements m LEFT JOIN app_user u ON u.id=m.operator_id WHERE m.batch_id=$1 ORDER BY m.measured_on DESC,m.created_at DESC",
        [key],
      )
    ).rows;
    const ledger = (
      await db.query(
        `SELECT l.*,u.display_name AS operator_name FROM inventory_ledger l LEFT JOIN app_user u ON u.id=l.operator_id WHERE l.batch_id=$1 AND ($2!='sales' OR l.action IN ('plant','split','transplant','loss','count','measurement','return')) ORDER BY l.created_at DESC`,
        [key, req.user.role],
      )
    ).rows;
    const orders = (
      await db.query(
        `SELECT o.id,o.code,sum(a.quantity)::int AS allocated,sum(a.shipped)::int AS shipped
      FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN orders o ON o.id=l.order_id JOIN projects p ON p.id=o.project_id
      WHERE a.batch_id=$1 AND ($2!='sales' OR p.owner_id=$3) GROUP BY o.id,o.code ORDER BY o.code`,
        [key, req.user.role, req.user.id],
      )
    ).rows;
    return {
      batch,
      measurements,
      ledger,
      orders,
      affectedOrders: batch.shortfall
        ? orders.filter((o) => o.allocated > o.shipped)
        : [],
    };
  }
  @Post("batches/:id/cost") async confirmCost(
    @Req() req: Request,
    @Param("id") batchId: string,
    @Body() body: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    return confirmBatchCost(req.user, batchId, body, key);
  }
  @Post("batches") async create(
    @Req() req: Request,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    edit(req.user);
    if (b.unitCostCents != null) requireRole(req.user, "admin");
    return once(req.user, "batch.create", key, b, async (c) => {
      const qty = integer(b.onHand, "在圃数量", 1);
      const r = (
        await c.query(
          `INSERT INTO batches(code,plot_id,species,source,planted_on,manager,ready_date,on_hand,unit_cost_cents,cost_confirmed)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,code`,
          [
            code("PC"),
            id(b.plotId),
            str(b.species, "树种"),
            str(b.source, "来源"),
            date(b.plantedOn, "种植日期"),
            str(b.manager, "负责人"),
            date(b.readyDate, "预计出圃日期"),
            qty,
            integer(b.unitCostCents ?? 0, "单位成本"),
            b.unitCostCents != null,
          ],
        )
      ).rows[0];
      await logStock(c, req.user, r.id, "plant", qty, 0, str(b.source, "来源"));
      await audit(c, req.user, "batch.create", "batch", r.id, { onHand: qty });
      return r;
    });
  }
  @Post("batches/:id/measurements") async measure(
    @Req() req: Request,
    @Param("id") batchId: string,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    edit(req.user);
    id(batchId);
    return once(req.user, "batch.measure." + batchId, key, b, async (c) => {
      await lockBatches(c, [batchId]);
      const before = await stock(c, batchId);
      checkVersion(b.version, before);
      const d = date(b.measuredOn, "测量日期"),
        today = (
          await c.query(
            "SELECT timezone('Asia/Shanghai',clock_timestamp())::date::text AS today",
          )
        ).rows[0].today;
      if (d > today || (before.measured_on && d < civil(before.measured_on)))
        fail("测量日期应介于上次测量与今天之间");
      const observed = integer(
          b.observedQuantity,
          "测量数量",
          1,
          before.on_hand,
        ),
        qualified = integer(b.qualified, "合格数量", 0, observed);
      const diameter = Number(b.diameter);
      if (
        !Number.isFinite(diameter) ||
        diameter <= 0 ||
        !["dbh", "ground", "height", "crown"].includes(b.diameterBasis) ||
        !["cm", "m"].includes(b.unit)
      )
        fail("请核对规格值、测量口径及单位");
      const diameterMax = optionalMeasure(b.diameterMax, "实测规格上限"),
        crownMin = optionalMeasure(b.crownMinM, "冠幅下限"),
        crownMax = optionalMeasure(b.crownMaxM, "冠幅上限"),
        heightMin = optionalMeasure(b.heightMinM, "最低株高"),
        rootBall = optionalMeasure(b.plannedRootBallCm, "计划土球直径");
      if (diameterMax !== null && diameterMax < diameter)
        fail("规格上限不能低于下限");
      if (crownMax !== null && (crownMin === null || crownMax < crownMin))
        fail("冠幅上限须与有效的冠幅下限一起登记");
      const photo = b.photoId
        ? await proof(c, b.photoId, "batch-photo", batchId)
        : null;
      const taken = photo ? date(b.photoTakenOn, "拍摄日期") : null;
      if (taken && taken > d) fail("拍摄日期不能晚于测量日期");
      const r = (
        await c.query(
          `INSERT INTO measurements(batch_id,measured_on,observed_quantity,qualified,diameter,diameter_basis,unit,tree_shape,photo_id,photo_taken_on,operator_id,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
          [
            batchId,
            d,
            observed,
            qualified,
            diameter,
            b.diameterBasis,
            b.unit,
            str(b.treeShape, "树形"),
            photo,
            taken,
            req.user.id,
            diameterMax,
            crownMin,
            crownMax,
            heightMin,
            rootBall,
          ],
        )
      ).rows[0];
      await c.query(
        "UPDATE batches SET qualified=$2,version=version+1 WHERE id=$1",
        [batchId, qualified],
      );
      await logStock(
        c,
        req.user,
        batchId,
        "measurement",
        0,
        qualified - before.qualified,
        "现场复测",
        r.id,
      );
      if (b.taskId)
        await completeRemeasurement(c, req.user, b.taskId, before, b, r.id);
      await audit(c, req.user, "batch.measure", "batch", batchId, {
        measurement: r.id,
        before: before.qualified,
        after: qualified,
      });
      return r;
    });
  }
  @Post("batches/:id/movements") async move(
    @Req() req: Request,
    @Param("id") batchId: string,
    @Body() b: Payload,
    @Headers("idempotency-key") key: string,
  ) {
    edit(req.user);
    id(batchId);
    return once(req.user, "batch.move." + batchId, key, b, async (c) => {
      await lockBatches(c, [batchId]);
      const before = await stock(c, batchId);
      checkVersion(b.version, before);
      const reason = str(b.reason, "原因"),
        action = b.action;
      let physical = 0,
        qualified = 0,
        related: string | undefined;
      if (action === "split" || action === "transplant") {
        const qty = integer(b.quantity, "转出数量", 1, before.on_hand);
        const graded = integer(
          b.qualifiedQuantity,
          "转出合格量",
          0,
          Math.min(qty, before.qualified),
        );
        if (
          before.on_hand - qty < before.locked + before.reserved ||
          before.qualified - graded < before.locked + before.reserved ||
          qty - graded > before.on_hand - before.qualified
        )
          fail("转出将影响占用数量或超过该档实物量");
        physical = -qty;
        qualified = -graded;
        const dst = (
          await c.query(
            `INSERT INTO batches(code,plot_id,parent_id,species,source,planted_on,manager,ready_date,on_hand,qualified,paused,unit_cost_cents,cost_confirmed)
          SELECT $2,$3,id,species,source,planted_on,manager,ready_date,$4,$5,paused,unit_cost_cents,cost_confirmed FROM batches WHERE id=$1 RETURNING id`,
            [batchId, code("PC"), id(b.targetPlotId), qty, graded],
          )
        ).rows[0];
        related = dst.id;
        await c.query(
          `INSERT INTO measurements(batch_id,measured_on,observed_quantity,qualified,diameter,diameter_basis,unit,tree_shape,photo_id,photo_taken_on,operator_id,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm)
          SELECT $2,measured_on,$3,$4,diameter,diameter_basis,unit,tree_shape,photo_id,photo_taken_on,operator_id,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm
          FROM measurements WHERE batch_id=$1 ORDER BY measured_on DESC,created_at DESC LIMIT 1`,
          [batchId, dst.id, qty, graded],
        );
        await logStock(
          c,
          req.user,
          dst.id,
          action,
          qty,
          graded,
          reason,
          undefined,
          batchId,
        );
      } else if (action === "loss") {
        physical = -integer(b.quantity, "损耗数量", 1, before.on_hand);
        qualified = -integer(
          b.qualifiedQuantity,
          "合格损耗数量",
          0,
          Math.min(-physical, before.qualified),
        );
      } else if (action === "count") {
        physical = integer(b.onHand, "盘点在圃量") - before.on_hand;
        qualified =
          integer(b.qualified, "盘点合格量", 0, b.onHand) - before.qualified;
      } else if (action === "pause" || action === "resume") {
        await c.query("UPDATE batches SET paused=$2 WHERE id=$1", [
          batchId,
          action === "pause",
        ]);
      } else fail("未知的库存操作");
      if (before.qualified + qualified > before.on_hand + physical)
        fail("合格量超过在圃量");
      await c.query(
        "UPDATE batches SET on_hand=on_hand+$2,qualified=qualified+$3,version=version+1 WHERE id=$1",
        [batchId, physical, qualified],
      );
      await logStock(
        c,
        req.user,
        batchId,
        action,
        physical,
        qualified,
        reason,
        undefined,
        related,
      );
      await audit(c, req.user, "batch." + action, "batch", batchId, {
        before: { onHand: before.on_hand, qualified: before.qualified },
        after: {
          onHand: before.on_hand + physical,
          qualified: before.qualified + qualified,
        },
        reason,
        related,
      });
      return {
        id: batchId,
        relatedBatchId: related,
        version: before.version + 1,
      };
    });
  }
}
