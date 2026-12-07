import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { User } from "@nurseryflow/contracts";
import { requireRole } from "../../common/access";

import { id } from "./inquiry";
import { natural } from "./pricing";

export type Request = { user: User };
export type Reader = Pick<PoolClient, "query">;
export const write = (u: User) => requireRole(u, "sales", "admin");
export const read = (u: User) => requireRole(u, "sales", "admin", "boss");
export function count(
  v: unknown,
  label: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
) {
  try {
    return natural(v, label, min, max);
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
}
export async function project(
  c: Reader,
  u: User,
  projectId: string,
  lock = false,
) {
  read(u);
  const {
    rows: [p],
  } = await c.query(
    `SELECT p.*,c.name AS customer_name FROM projects p JOIN customers c ON c.id=p.customer_id
    WHERE p.id=$1 AND ($2<>'sales' OR p.owner_id=$3) ` +
      (lock ? "FOR UPDATE OF p" : ""),
    [id(projectId), u.role, u.id],
  );
  if (!p) throw new NotFoundException("未找到有权查看的项目");
  return p;
}
export async function inquiry(c: Reader, u: User, lineId: string) {
  read(u);
  const {
    rows: [row],
  } = await c.query(
    `SELECT i.* FROM inquiry_lines i JOIN projects p ON p.id=i.project_id
    WHERE i.id=$1 AND ($2<>'sales' OR p.owner_id=$3)`,
    [id(lineId), u.role, u.id],
  );
  if (!row) throw new NotFoundException("未找到询价行");
  return row;
}
export async function quote(c: Reader, u: User, quoteId: string, lock = false) {
  read(u);
  const {
    rows: [row],
  } = await c.query(
    `SELECT q.* FROM quotes q JOIN projects p ON p.id=q.project_id
    WHERE q.id=$1 AND ($2<>'sales' OR p.owner_id=$3) ` +
      (lock ? "FOR UPDATE OF q" : ""),
    [id(quoteId), u.role, u.id],
  );
  if (!row) throw new NotFoundException("未找到有权查看的报价");
  return row;
}
