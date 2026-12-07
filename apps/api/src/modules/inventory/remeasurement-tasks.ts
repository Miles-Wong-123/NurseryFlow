import { ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { audit, requireRole } from "../../common/access";
import { db } from "../../common/db";
import { Actor, Payload, fail, found, id } from "./stock";

export async function openRemeasurements(user: Actor) {
  requireRole(user, "admin", "nursery", "boss");
  return (
    await db.query(`SELECT t.id,p.code AS project_code,i.species,i.measurement,i.unit,i.min_size,i.max_size,i.min_crown_m,i.min_height_m,i.min_root_ball_cm,
    i.tree_shape,i.quantity,i.delivery_date::text FROM sales_tasks t JOIN inquiry_lines i ON i.id=t.inquiry_line_id
    JOIN projects p ON p.id=t.project_id WHERE t.kind='remeasure' AND t.status='open' ORDER BY i.delivery_date,t.created_at`)
  ).rows;
}
export async function completeRemeasurement(
  c: PoolClient,
  user: Actor,
  taskId: string,
  batch: Payload,
  measurement: Payload,
  measurementId: string,
) {
  const task = found(
    (
      await c.query(
        `SELECT t.status,timezone('Asia/Shanghai',t.created_at)::date::text AS requested_on,
           i.species,i.tree_shape, (actual.lower_size IS NOT NULL
             AND (actual.canonical OR actual.size_unit=i.unit)) AS basis_measured,
           rules.missing
         FROM sales_tasks t JOIN inquiry_lines i ON i.id=t.inquiry_line_id
         JOIN inventory_with_cost b ON b.id=$2
         CROSS JOIN LATERAL measurement_range_for_basis(b,i.measurement) actual
         CROSS JOIN LATERAL check_measured_spec(b,to_jsonb(i)) rules
         WHERE t.id=$1 AND t.kind='remeasure' FOR UPDATE OF t`,
        [id(taskId), batch.id],
      )
    ).rows[0],
  );
  if (task.status !== "open")
    throw new ConflictException("该复测任务已由他人完成");
  if (batch.species !== task.species || !task.basis_measured)
    fail("请核对批次树种并补全复测任务要求的实测范围");
  if (task.missing.length) fail(task.missing.join("；"));
  if (measurement.measuredOn < task.requested_on)
    fail("任务复测日期不能早于请求日期");
  if (task.tree_shape && !measurement.photoId)
    fail("该任务要求树形确认，请附现场照片");
  await c.query("UPDATE sales_tasks SET status='done' WHERE id=$1", [taskId]);
  await audit(c, user, "task.remeasure", "task", taskId, {
    batchId: batch.id,
    measurementId,
  });
}
