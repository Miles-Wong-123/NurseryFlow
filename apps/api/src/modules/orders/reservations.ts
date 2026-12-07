import { ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { audit, requireRole } from "../../common/access";
import { transaction } from "../../common/db";
import {
  Actor,
  Payload,
  civil,
  eligible,
  fail,
  found,
  id,
  integer,
  lockBatches,
  logStock,
  once,
  scope,
  stock,
  str,
} from "../inventory/stock";

type Request = { user: Actor };
const manage = (user: Actor) => requireRole(user, "admin", "sales");

async function inquiry(c: PoolClient, user: Actor, key: string) {
  const row = found(
    (
      await c.query(
        "SELECT i.*,p.owner_id FROM inquiry_lines i JOIN projects p ON p.id=i.project_id WHERE i.id=$1 FOR UPDATE OF i",
        [id(key)],
      )
    ).rows[0],
  );
  scope(user, row.owner_id);
  if (!row.confirmed) fail("询价明细尚未确认");
  return row;
}
export async function cleanupReservations() {
  return transaction(async (c) => {
    const due = (
      await c.query(
        "SELECT DISTINCT batch_id FROM reservations WHERE status='active' AND expires_at<=clock_timestamp()",
      )
    ).rows;
    await lockBatches(
      c,
      due.map((r) => r.batch_id),
    );
    const r = await c.query(
      `UPDATE reservations SET status='expired' WHERE batch_id=ANY($1::uuid[]) AND status='active' AND expires_at<=clock_timestamp() RETURNING *`,
      [due.map((r) => r.batch_id)],
    );
    for (const row of r.rows) {
      await c.query(
        "INSERT INTO inventory_ledger(batch_id,action,on_hand_delta,qualified_delta,reason,reference_id) VALUES($1,'expire',0,0,'到期释放预留',$2)",
        [row.batch_id, row.id],
      );
      await audit(
        c,
        { id: row.created_by },
        "reservation.expire",
        "reservation",
        row.id,
        { system: true, quantity: row.quantity },
      );
    }
    return { released: r.rowCount };
  });
}
export async function createReservation(req: Request, b: Payload, key: string) {
  manage(req.user);
  return once(req.user, "reservation.create", key, b, async (c) => {
    const line = await inquiry(c, req.user, b.inquiryLineId),
      qty = integer(b.quantity, "预留量", 1, Number(line.quantity));
    await lockBatches(c, [b.batchId]);
    const batch = await stock(c, b.batchId);
    await eligible(c, batch, line, line.id, civil(line.delivery_date));
    if (qty > batch.available)
      throw new ConflictException(`批次当前可承诺 ${batch.available} 株`);
    const held = (
      await c.query(
        "SELECT coalesce(sum(quantity),0)::int AS qty FROM reservations WHERE inquiry_line_id=$1 AND status='active' AND expires_at>clock_timestamp()",
        [line.id],
      )
    ).rows[0].qty;
    if (held + qty > Number(line.quantity)) fail("预留总量超过需求数量");
    const expiry = str(b.expiresAt, "到期时刻");
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(expiry) ||
      !Number.isFinite(Date.parse(expiry))
    )
      fail("到期时刻须带时区");
    const r = await c.query(
      "INSERT INTO reservations(inquiry_line_id,batch_id,quantity,expires_at,created_by) SELECT $1,$2,$3,$4,$5 WHERE $4::timestamptz>clock_timestamp() RETURNING id,quantity,expires_at",
      [line.id, batch.id, qty, expiry, req.user.id],
    );
    if (!r.rowCount) fail("到期时刻必须晚于当前时间");
    await logStock(
      c,
      req.user,
      batch.id,
      "reserve",
      0,
      0,
      `预留 ${qty} 株`,
      r.rows[0].id,
    );
    await audit(
      c,
      req.user,
      "reservation.create",
      "reservation",
      r.rows[0].id,
      { qty },
    );
    return r.rows[0];
  });
}

export async function releaseReservation(
  req: Request,
  rid: string,
  b: Payload,
  key: string,
) {
  manage(req.user);
  id(rid);
  return once(req.user, "reservation.cancel." + rid, key, b, async (c) => {
    const r = found(
      (
        await c.query(
          "SELECT r.*,p.owner_id FROM reservations r JOIN inquiry_lines i ON i.id=r.inquiry_line_id JOIN projects p ON p.id=i.project_id WHERE r.id=$1",
          [rid],
        )
      ).rows[0],
    );
    scope(req.user, r.owner_id);
    await lockBatches(c, [r.batch_id]);
    const changed = await c.query(
      "UPDATE reservations SET status='cancelled' WHERE id=$1 AND status='active' AND expires_at>clock_timestamp()",
      [rid],
    );
    if (!changed.rowCount) throw new ConflictException("预留已到期或已处理");
    await logStock(
      c,
      req.user,
      r.batch_id,
      "release",
      0,
      0,
      str(b.reason, "取消原因"),
      rid,
    );
    await audit(c, req.user, "reservation.cancel", "reservation", rid, {
      reason: b.reason,
    });
    return { id: rid };
  });
}
