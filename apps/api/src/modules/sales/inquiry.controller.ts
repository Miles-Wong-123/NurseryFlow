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
import { lockBatches } from "../inventory/stock";
import { db, transaction } from "../../common/db";
import {
  csvTemplate,
  dataFields,
  field,
  id,
  inquiryRow,
  Payload,
  previewCsv,
} from "./inquiry";

import { Request, Reader, write, read, project, inquiry } from "./sales-access";
async function storeInquiry(
  c: Reader,
  p: string,
  row: ReturnType<typeof inquiryRow>,
) {
  return (
    await c.query(
      `INSERT INTO inquiry_lines(project_id,raw_text,source_row,${dataFields.join(",")})
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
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
          diameter_max,dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,crown_min_m,crown_max_m,height_min_m,height_max_m,planned_root_ball_cm,photo_id,min_root_ball_cm,available,substitute,cost_confirmed${user.role === "sales" ? "" : ",unit_cost_cents"}
          FROM inquiry_candidates WHERE inquiry_line_id=$1 ORDER BY substitute,available DESC,code`,
        [key],
      )
    ).rows;
    const alternatives = (
      await db.query(
        `SELECT batch_id AS id,code,species,diameter_basis,diameter,unit,tree_shape,available,measurement_valid,photo_verified,cost_confirmed,
          diameter_max,dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,crown_min_m,crown_max_m,height_min_m,height_max_m,planned_root_ball_cm,photo_id,
          blockers || CASE WHEN substitute THEN '{}'::text[] ELSE spec_issues END ||
            CASE WHEN available=0 THEN ARRAY['无剩余可承诺量'] ELSE '{}'::text[] END AS exclusion_reasons,
          can_substitute,current_spec
         FROM inquiry_batch_assessments WHERE inquiry_line_id=$1 AND
          (available=0 OR cardinality(blockers)>0 OR (cardinality(spec_issues)>0 AND NOT substitute)) ORDER BY code`,
        [key],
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
      await lockBatches(c, [id(b.batch_id)]);
      const {
        rows: [r],
      } = await c.query(
        `INSERT INTO inquiry_substitutions(inquiry_line_id,batch_id,customer_confirmation,author_id,approved_spec)
        SELECT $1,batch_id,$3,$4,current_spec FROM inquiry_batch_assessments WHERE inquiry_line_id=$1 AND batch_id=$2
        AND can_substitute AND ($5::jsonb IS NULL OR current_spec=$5::jsonb) ON CONFLICT(inquiry_line_id,batch_id) DO UPDATE SET
          approved_spec=excluded.approved_spec,customer_confirmation=excluded.customer_confirmation,author_id=excluded.author_id,created_at=clock_timestamp()
          WHERE inquiry_substitutions.approved_spec IS DISTINCT FROM excluded.approved_spec RETURNING *`,
        [
          key,
          id(b.batch_id),
          field(b.customer_confirmation, "客户确认依据"),
          user.id,
          b.expected_spec ?? null,
        ],
      );
      if (!r)
        throw new ConflictException(
          "替代规格已变化、不可用或已登记，请重新载入核对",
        );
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
