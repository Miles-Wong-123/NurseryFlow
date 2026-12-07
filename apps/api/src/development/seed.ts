import { db, transaction } from "../common/db";
import { seedInventory } from "../modules/inventory/seed";

async function seed() {
  if (!["development", "test"].includes(process.env.NODE_ENV ?? ""))
    throw new Error("演示数据仅限开发或测试环境");
  await seedInventory();
  await transaction(async (c) => {
    const {
      rows: [sales],
    } = await c.query(
      "SELECT id FROM app_user WHERE username='sales' AND role='sales'",
    );
    if (!sales) throw new Error("请先初始化开发账号");
    await c.query(
      "INSERT INTO customers(code,name,contact,owner_id) VALUES('C-DEMO','青禾园林工程','许经理',$1) ON CONFLICT(code) DO NOTHING",
      [sales.id],
    );
    const {
      rows: [project],
    } = await c.query(
      `INSERT INTO projects(code,customer_id,name,owner_id,source,delivery_location,next_follow_up)
      SELECT 'P-DEMO',id,'滨河园区春季补植',$1,'工程询价','滨河园区北门',current_date FROM customers WHERE code='C-DEMO'
      ON CONFLICT(code) DO NOTHING RETURNING id`,
      [sales.id],
    );
    if (project)
      await c.query(
        `INSERT INTO inquiry_lines(project_id,raw_text,species,measurement,unit,min_size,max_size,quantity,quantity_unit,delivery_date,confirmed)
      VALUES($1,'朴树，胸径 12–13 cm，20 株，交付滨河园区北门','朴树','dbh','cm',12,13,20,'株',current_date+14,true)`,
        [project.id],
      );
  });
}
seed()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.end());
