import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
} from "@nestjs/common";
import { requireRole } from "../../common/access";
import { pool } from "../../common/db";
import type { IdentityRequest } from "../identity/session";

@Controller("audit")
export class AuditController {
  @Get()
  async list(
    @Req() req: IdentityRequest,
    @Query("entity") entity = "",
    @Query("entityId") id = "",
    @Query("page") page = "1",
  ) {
    requireRole(req.user, "admin");
    if (!/^[1-9]\d{0,5}$/.test(page)) throw new BadRequestException("页码无效");
    const { rows } = await pool.query(
      `SELECT a.id,a.action,a.entity,a.entity_id AS "entityId",a.details,a.created_at AS "createdAt",
      u.username,u.display_name AS "actorName" FROM audit_event a LEFT JOIN app_user u ON u.id=a.actor_id
      WHERE ($1='' OR a.entity=$1) AND ($2='' OR a.entity_id=$2)
      ORDER BY a.created_at DESC,a.id DESC OFFSET $3 LIMIT 51`,
      [entity, id, (Number(page) - 1) * 50],
    );
    return { items: rows.slice(0, 50), hasNext: rows.length > 50 };
  }
}
