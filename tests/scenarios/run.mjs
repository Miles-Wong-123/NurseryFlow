import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import { apiClient, data, startInventory } from "./fixtures.mjs";
import { cases } from "./cases.mjs";

const [id, reportPath] = process.argv.slice(2);
const expectedDb =
  id === "seed" ? "scenario_template" : "scenario_" + id?.split("-")[0];
if (
  process.env.NODE_ENV !== "test" ||
  !process.env.SCENARIO_PASSWORD ||
  new URL(process.env.DATABASE_URL).pathname !== "/" + expectedDb
) {
  throw new Error("使用 scripts/test-scenarios 创建独立回放环境");
}
const requireApi = createRequire(
  new URL("../../apps/api/package.json", import.meta.url),
);
requireApi("reflect-metadata");
const { NestFactory } = requireApi("@nestjs/core");
const { AppModule } = requireApi("./dist/app.module.js");
const { db } = requireApi("./dist/common/db.js");
const { hashPassword } = requireApi("./dist/modules/identity/session.js");
const app = await NestFactory.create(AppModule, { logger: ["error"] });
try {
  const {
    rows: [clock],
  } = await db.query(
    "SELECT current_database() AS db, clock_timestamp() = instant AS simulated FROM scenario_clock",
  );
  assert.equal(clock.db, expectedDb);
  assert.equal(clock.simulated, true);
  app.setGlobalPrefix("api/v1");
  await app.listen(0, "127.0.0.1");
  const origin = await app.getUrl();
  process.env.PUBLIC_ORIGIN = origin;
  const api = apiClient(origin, process.env.SCENARIO_PASSWORD);
  if (id === "seed") {
    await db.query(
      "INSERT INTO app_user(username,display_name,role,password_hash,must_change_password) VALUES ('admin','模拟管理员','admin',$1,false)",
      [await hashPassword(process.env.SCENARIO_PASSWORD)],
    );
    await db.query("UPDATE scenario_clock SET instant=$1", [
      data.asOf + "T10:00:00+08:00",
    ]);
    await api.login();
    await startInventory(api, db);
  } else {
    const scenario = data.scenarios.find((s) => s.id === id);
    assert.ok(scenario && cases[id], "未知场景 " + id);
    await api.login();
    const stock = (await api.get("/inventory/batches")).map((b) => ({
      batchId: b.code,
      inNursery: b.on_hand,
      reserved: b.reserved,
      available: b.available,
    }));
    assert.deepEqual(
      stock,
      data.inventory.map(({ batchId, inNursery, reserved, available }) => ({
        batchId,
        inNursery,
        reserved,
        available,
      })),
    );
    const advance = async (timestamp) => {
      await db.query("UPDATE scenario_clock SET instant=$1", [timestamp]);
      // Advancing several days naturally expires application sessions.
      await api.login();
    };
    const actual = await cases[id]({ api, advance, scenario });
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          id,
          customerGroup: scenario.customerGroup,
          initialInventory: stock,
          actual,
        },
        null,
        2,
      ) + "\n",
    );
    console.log(id + " ✓ " + JSON.stringify(actual));
  }
} finally {
  await app.close();
  await db.end();
}
