import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { db } from "../../common/db";

const expectedMigrations = readdirSync(
  resolve(__dirname, "../../../prisma/migrations"),
  { withFileTypes: true },
)
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

@Controller("health")
export class HealthController {
  @Get("live") live() {
    return { status: "up" };
  }

  @Get("ready") async ready() {
    try {
      const { rows } = await db.query(
        "SELECT count(DISTINCT migration_name)::integer AS count FROM _prisma_migrations WHERE migration_name=ANY($1::text[]) AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
        [expectedMigrations],
      );
      if (
        !expectedMigrations.length ||
        rows[0].count !== expectedMigrations.length
      )
        throw new Error("migration pending");
      return { status: "ready" };
    } catch {
      throw new ServiceUnavailableException("数据库或迁移尚未就绪");
    }
  }
}
