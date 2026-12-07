import { ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { audit, requireRole } from "../../common/access";
import {
  Actor,
  Payload,
  checkVersion,
  civil,
  date,
  fail,
  id,
  integer,
  once,
  proof,
  str,
} from "../inventory/stock";
import { updateAcceptance } from "./acceptance-milestones";
import { lineWithOrder } from "./shipment-line";
type Request = { user: Actor };
const operate = (u: Actor) => requireRole(u, "nursery", "admin");
async function issue(
  c: PoolClient,
  lineId: string,
  kind: string,
  qty: number,
  details: Payload | undefined,
) {
  if (!qty) return;
  if (!details) fail("请填写差异原因、责任人和处理期限");
  await c.query(
    "INSERT INTO delivery_issues(shipment_line_id,kind,quantity,reason,responsible,due_date) VALUES($1,$2,$3,$4,$5,$6)",
    [
      lineId,
      kind,
      qty,
      str(details.reason, "差异原因"),
      str(details.responsible, "责任人"),
      date(details.dueDate, "处理期限"),
    ],
  );
}
export async function receiveShipmentLine(
  req: Request,
  key: string,
  b: Payload,
  idem: string,
) {
  operate(req.user);
  id(key);
  return once(req.user, "shipment.receive." + key, idem, b, async (c) => {
    const { order, line } = await lineWithOrder(c, req.user, key);
    checkVersion(b.version, order);
    if (line.received !== null) throw new ConflictException("此车次行已签收");
    const qty = integer(b.quantity, "签收数量", 0, line.quantity),
      day = date(b.date, "签收日期");
    if (day < civil(line.ship_date)) fail("签收日期早于发运日期");
    const attachment = await proof(c, b.proofId, "acceptance-proof", key);
    await c.query(
      "UPDATE shipment_lines SET received=$2,received_on=$3,receipt_proof=$4,received_by=$5,receiver=$6 WHERE id=$1",
      [key, qty, day, attachment, req.user.id, str(b.person, "签收人")],
    );
    await issue(c, key, "short", line.quantity - qty, b.difference);
    await c.query("UPDATE orders SET version=version+1 WHERE id=$1", [
      order.id,
    ]);
    await audit(c, req.user, "shipment.receive", "shipment_line", key, {
      qty,
      proof: attachment,
    });
    return { id: key, received: qty };
  });
}

export async function acceptShipmentLine(
  req: Request,
  key: string,
  b: Payload,
  idem: string,
) {
  operate(req.user);
  id(key);
  return once(req.user, "shipment.accept." + key, idem, b, async (c) => {
    const { order, line } = await lineWithOrder(c, req.user, key);
    checkVersion(b.version, order);
    if (line.received === null || line.accepted !== null)
      throw new ConflictException("请先签收，已验收的记录不能覆盖");
    const qty = integer(b.quantity, "验收合格量", 0, line.received),
      day = date(b.date, "验收日期");
    if (day < civil(line.received_on)) fail("验收日期早于签收日期");
    const attachment = await proof(c, b.proofId, "acceptance-proof", key);
    await c.query(
      "UPDATE shipment_lines SET accepted=$2,accepted_on=$3,acceptance_proof=$4,accepted_by=$5,inspector=$6 WHERE id=$1",
      [key, qty, day, attachment, req.user.id, str(b.person, "验收人")],
    );
    await issue(c, key, "rejected", line.received - qty, b.difference);
    if (line.issue_id && qty > 0) {
      await c.query(
        "UPDATE delivery_issues SET credited=credited+$2 WHERE id=$1",
        [line.issue_id, qty],
      );
      await c.query(
        "INSERT INTO issue_actions(issue_id,action,reason,quantity,related_id,created_by) VALUES($1,'accepted','客户验收补苗',$2,$3,$4)",
        [line.issue_id, qty, key, req.user.id],
      );
    }
    await updateAcceptance(c, order.id, attachment);
    await c.query("UPDATE orders SET version=version+1 WHERE id=$1", [
      order.id,
    ]);
    await audit(c, req.user, "shipment.accept", "shipment_line", key, {
      qty,
      proof: attachment,
    });
    return { id: key, accepted: qty };
  });
}
