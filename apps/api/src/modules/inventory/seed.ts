import { transaction } from "../../common/db";
export async function seedInventory() {
  if (process.env.NODE_ENV === "production")
    throw new Error("生产环境不能加载演示库存");
  await transaction(async (c) => {
    await c.query(
      "INSERT INTO plots(code,name,location,manager) VALUES('DK-DEMO-01','东圃一号地','东圃北区','苗圃负责人') ON CONFLICT(code) DO NOTHING",
    );
    for (const [batch, basis, size, physical, qualified] of [
      ["PC-DEMO-01", "dbh", 12, 120, 45],
      ["PC-DEMO-02", "ground", 12, 30, 20],
      ["PC-DEMO-03", "dbh", 14, 18, 12],
    ] as const) {
      const r = await c.query(
        `INSERT INTO batches(code,plot_id,species,source,planted_on,manager,ready_date,on_hand,qualified,unit_cost_cents,cost_confirmed)
        SELECT $1,id,'朴树','自育示范苗',timezone('Asia/Shanghai',now())::date-700,'苗圃负责人',timezone('Asia/Shanghai',now())::date-5,$2,$3,30000,true FROM plots WHERE code='DK-DEMO-01'
        ON CONFLICT(code) DO NOTHING RETURNING id`,
        [batch, physical, qualified],
      );
      if (!r.rowCount) continue;
      const key = r.rows[0].id;
      await c.query(
        `INSERT INTO measurements(batch_id,measured_on,observed_quantity,qualified,diameter,diameter_basis,unit,tree_shape)
        VALUES($1,timezone('Asia/Shanghai',now())::date,$2,$3,$4,$5,'cm','全冠')`,
        [key, physical, qualified, size, basis],
      );
      await c.query(
        "INSERT INTO inventory_ledger(batch_id,action,on_hand_delta,qualified_delta,reason) VALUES($1,'plant',$2,$3,'首次登记演示批次')",
        [key, physical, qualified],
      );
    }
  });
}
