import { ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { User, Role } from "@nurseryflow/contracts";

export function requireRole(user: Pick<User, "role">, ...roles: Role[]) {
  if (!roles.includes(user.role))
    throw new ForbiddenException("当前岗位没有此操作权限");
}
export async function audit(
  client: Pick<PoolClient, "query">,
  user: Pick<User, "id">,
  action: string,
  entity: string,
  id: string,
  details: unknown = {},
) {
  await client.query(
    "INSERT INTO audit_event (actor_id,action,entity,entity_id,details) VALUES ($1,$2,$3,$4,$5::jsonb)",
    [user.id, action, entity, id, JSON.stringify(details)],
  );
}
