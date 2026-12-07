import { ConflictException } from "@nestjs/common";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
} from "@nestjs/common";

import { audit, requireRole } from "../../common/access";
import { db, transaction } from "../../common/db";
import { day, field, id, Payload } from "./inquiry";

import { Request, write, read, project } from "./sales-access";
@Controller("sales")
export class SalesController {
  @Get("customers") async customers(@Req() { user }: Request) {
    read(user);
    return (
      await db.query(
        "SELECT * FROM customers WHERE $1<>'sales' OR owner_id=$2 ORDER BY created_at DESC",
        [user.role, user.id],
      )
    ).rows;
  }
  @Post("customers") async addCustomer(
    @Req() { user }: Request,
    @Body() b: Payload,
  ) {
    write(user);
    return (
      await db.query(
        "INSERT INTO customers(name,contact,owner_id) VALUES($1,$2,$3) RETURNING *",
        [field(b.name, "客户名称"), field(b.contact, "联系人", false), user.id],
      )
    ).rows[0];
  }
  @Post("customers/:id/owner") async owner(
    @Req() { user }: Request,
    @Param("id") customer: string,
    @Body() b: Payload,
  ) {
    requireRole(user, "admin");
    return transaction(async (c) => {
      const {
        rows: [target],
      } = await c.query(
        "SELECT id FROM app_user WHERE id=$1 AND enabled AND role IN ('sales','admin')",
        [id(b.owner_id)],
      );
      if (!target)
        throw new BadRequestException("负责人必须为启用的销售或管理员");
      const {
        rows: [r],
      } = await c.query(
        "UPDATE customers SET owner_id=$2 WHERE id=$1 RETURNING *",
        [id(customer), target.id],
      );
      if (!r) throw new NotFoundException();
      await c.query("UPDATE projects SET owner_id=$2 WHERE customer_id=$1", [
        customer,
        target.id,
      ]);
      await audit(c, user, "transfer", "customer", customer, {
        owner_id: target.id,
      });
      return r;
    });
  }
  @Get("projects") async projects(@Req() { user }: Request) {
    read(user);
    return (
      await db.query(
        `SELECT p.*,c.name AS customer_name,u.display_name AS owner_name FROM projects p JOIN customers c ON c.id=p.customer_id
      JOIN app_user u ON u.id=p.owner_id WHERE $1<>'sales' OR p.owner_id=$2 ORDER BY p.created_at DESC`,
        [user.role, user.id],
      )
    ).rows;
  }
  @Post("projects") async createProject(
    @Req() { user }: Request,
    @Body() b: Payload,
  ) {
    write(user);
    const {
      rows: [r],
    } = await db.query(
      `INSERT INTO projects(customer_id,owner_id,name,source,delivery_location,next_follow_up)
      SELECT id,owner_id,$2,$3,$4,$5 FROM customers WHERE id=$1 AND ($6<>'sales' OR owner_id=$7) RETURNING *`,
      [
        id(b.customer_id),
        field(b.name, "项目名称"),
        field(b.source, "来源"),
        field(b.delivery_location, "交付地点"),
        b.next_follow_up ? day(b.next_follow_up) : null,
        user.role,
        user.id,
      ],
    );
    if (!r) throw new NotFoundException("未找到有权管理的客户");
    return r;
  }
  @Get("projects/:id") async detail(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    const p = await project(db, user, key);
    const readRows = async (sql: string) => (await db.query(sql, [key])).rows;
    const [lines, quotes, tasks, followups, orders, substitutions] =
      await Promise.all([
        readRows(
          "SELECT i.*,s.available,s.gap,s.allocated_quantity,s.reserved_quantity,s.remaining_quantity FROM inquiry_lines i LEFT JOIN inquiry_supply s ON s.inquiry_line_id=i.id WHERE i.project_id=$1 ORDER BY i.created_at,i.source_row NULLS LAST",
        ),
        readRows(
          "SELECT * FROM quotes WHERE project_id=$1 ORDER BY version DESC",
        ),
        readRows(
          "SELECT * FROM sales_tasks WHERE project_id=$1 ORDER BY created_at DESC",
        ),
        readRows(
          "SELECT f.*,u.display_name FROM project_followups f JOIN app_user u ON u.id=f.author_id WHERE project_id=$1 ORDER BY created_at DESC",
        ),
        readRows(
          "SELECT id,code,status FROM orders WHERE project_id=$1 ORDER BY created_at DESC",
        ),
        readRows(
          "SELECT s.*,b.code FROM inquiry_substitutions s JOIN inquiry_lines i ON i.id=s.inquiry_line_id JOIN batches b ON b.id=s.batch_id WHERE project_id=$1",
        ),
      ]);
    return { ...p, lines, quotes, tasks, followups, orders, substitutions };
  }
  @Post("projects/:id/followups") async follow(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      await project(c, user, key, true);
      const {
        rows: [state],
      } = await c.query(
        "SELECT count(*)::integer AS count FROM project_followups WHERE project_id=$1",
        [key],
      );
      if (state.count !== b.followup_count)
        throw new ConflictException("跟进记录已变化，请重新载入核对");
      const next = b.next_date ? day(b.next_date) : null;
      const r = await c.query(
        "INSERT INTO project_followups(project_id,note,next_date,author_id) VALUES ($1,$2,$3,$4) RETURNING *",
        [key, field(b.note, "跟进内容"), next, user.id],
      );
      await c.query("UPDATE projects SET next_follow_up=$2 WHERE id=$1", [
        key,
        next,
      ]);
      return r.rows[0];
    });
  }
}
export { InquiryController } from "./inquiry.controller";
export { QuotesController } from "./quotes.controller";
