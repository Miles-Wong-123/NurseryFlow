import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";

import { audit } from "../../common/access";
import { db, transaction } from "../../common/db";
import {
  csvTemplate,
  field,
  id,
  inquiryRow,
  Payload,
  previewCsv,
} from "./inquiry";

import { Request, Reader, write, read, project, inquiry } from "./sales-access";
const dataFields = [
  "species",
  "measurement",
  "min_size",
  "max_size",
  "unit",
  "tree_shape",
  "quantity",
  "quantity_unit",
  "delivery_date",
] as const;
async function storeInquiry(
  c: Reader,
  p: string,
  row: ReturnType<typeof inquiryRow>,
) {
  return (
    await c.query(
      `INSERT INTO inquiry_lines(project_id,raw_text,source_row,${dataFields.join(",")})
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [p, row.raw_text, row.source_row, ...dataFields.map((k) => row[k])],
    )
  ).rows[0];
}
@Controller("sales")
export class InquiryController {
  @Get("inquiry-template")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="inquiry-template.csv"')
  template(@Req() { user }: Request) {
    read(user);
    return "\uFEFF" + csvTemplate;
  }
  @Post("projects/:id/csv-preview") async preview(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    await project(db, user, key);
    return previewCsv(b.csv);
  }
  @Post("projects/:id/inquiries") async addLines(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    const rows =
      b.csv !== undefined
        ? previewCsv(b.csv)
        : [inquiryRow(b, field(b.raw_text, "询价原文"), null)];
    return transaction(async (c) => {
      await project(c, user, key, true);
      const result = [];
      for (const row of rows) result.push(await storeInquiry(c, key, row));
      return result;
    });
  }
  @Patch("inquiries/:id") async confirm(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const current = await inquiry(c, user, key);
      const row = inquiryRow(
        { ...current, ...b },
        current.raw_text,
        current.source_row,
      );
      if (row.invalid.length)
        throw new BadRequestException("待补全：" + row.invalid.join("、"));
      const {
        rows: [r],
      } = await c.query(
        `UPDATE inquiry_lines SET ${dataFields.map((k, i) => k + "=$" + (i + 2)).join(",")},confirmed=true
        WHERE id=$1 AND NOT confirmed RETURNING *`,
        [key, ...dataFields.map((k) => row[k])],
      );
      if (!r) throw new ConflictException("询价行已确认，请重新载入");
      return r;
    });
  }
  @Get("inquiries/:id/matches") async match(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    const r = await inquiry(db, user, key);
    if (!r.confirmed) throw new BadRequestException("请先补全并确认询价行");
    const candidates = (
      await db.query(
        `SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,tree_shape,measured_on,
          available,substitute,cost_confirmed${user.role === "sales" ? "" : ",unit_cost_cents"}
          FROM inquiry_candidates WHERE inquiry_line_id=$1 ORDER BY substitute,available DESC,code`,
        [key],
      )
    ).rows;
    const alternatives = (
      await db.query(
        `SELECT id,code,species,diameter_basis,diameter,unit,tree_shape,available,measurement_valid,photo_verified,cost_confirmed
      FROM inventory_with_cost WHERE species=$1 AND NOT EXISTS(SELECT 1 FROM inquiry_candidates WHERE inquiry_line_id=$2 AND batch_id=id) ORDER BY code`,
        [r.species, key],
      )
    ).rows;
    const {
      rows: [supply],
    } = await db.query(
      "SELECT * FROM inquiry_supply WHERE inquiry_line_id=$1",
      [key],
    );
    return {
      candidates,
      alternatives,
      available: Number(supply.available),
      gap: Number(supply.gap),
      allocated_quantity: Number(supply.allocated_quantity),
      reserved_quantity: Number(supply.reserved_quantity),
      remaining_quantity: Number(supply.remaining_quantity),
    };
  }
  @Post("inquiries/:id/substitutions") async substitute(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    return transaction(async (c) => {
      const row = await inquiry(c, user, key);
      if (!row.confirmed) throw new BadRequestException("请先确认需求规格");
      const {
        rows: [r],
      } = await c.query(
        `INSERT INTO inquiry_substitutions(inquiry_line_id,batch_id,customer_confirmation,author_id,approved_spec)
        SELECT $1,id,$3,$4,measured_spec(species,diameter_basis,diameter,unit,tree_shape) FROM inventory_available WHERE id=$2 AND species=$5 AND available>0 AND ready_date<=$6
        AND ($7='' OR photo_verified) ON CONFLICT(inquiry_line_id,batch_id) DO UPDATE SET
          approved_spec=excluded.approved_spec,customer_confirmation=excluded.customer_confirmation,author_id=excluded.author_id,created_at=clock_timestamp()
          WHERE inquiry_substitutions.approved_spec IS DISTINCT FROM excluded.approved_spec RETURNING *`,
        [
          key,
          id(b.batch_id),
          field(b.customer_confirmation, "客户确认依据"),
          user.id,
          row.species,
          row.delivery_date,
          row.tree_shape || "",
        ],
      );
      if (!r) throw new ConflictException("该批次无法作为已确认替代，或已登记");
      await audit(c, user, "substitute", "inquiry", key, {
        batch_id: r.batch_id,
        confirmation: r.customer_confirmation,
        approved_spec: r.approved_spec,
      });
      return r;
    });
  }
  @Post("inquiries/:id/tasks") async task(
    @Req() { user }: Request,
    @Param("id") key: string,
    @Body() b: Payload,
  ) {
    write(user);
    const row = await inquiry(db, user, key);
    if (!["remeasure", "shortage", "split", "source"].includes(b.kind))
      throw new BadRequestException("请选择待办类型");
    return (
      await db.query(
        "INSERT INTO sales_tasks(project_id,inquiry_line_id,kind,note) VALUES($1,$2,$3,$4) RETURNING *",
        [row.project_id, key, b.kind, field(b.note, "待办说明")],
      )
    ).rows[0];
  }
  @Post("tasks/:id/complete") async complete(
    @Req() { user }: Request,
    @Param("id") key: string,
  ) {
    write(user);
    const {
      rows: [r],
    } = await db.query(
      `UPDATE sales_tasks t SET status='done' FROM projects p WHERE t.project_id=p.id
      AND t.id=$1 AND ($2<>'sales' OR p.owner_id=$3) AND status='open' RETURNING t.*`,
      [id(key), user.role, user.id],
    );
    if (!r) throw new ConflictException("待办不可处理，请重新载入");
    return r;
  }
}
