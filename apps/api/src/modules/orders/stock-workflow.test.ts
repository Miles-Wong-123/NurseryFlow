import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { User } from "@nurseryflow/contracts";
import { db } from "../../common/db";
import { InventoryController } from "../inventory/inventory.controller";
import { OrdersController } from "./orders.controller";
import { FulfillmentController } from "../fulfillment/fulfillment.controller";
import { InquiryController } from "../sales/inquiry.controller";
import { QuotesController } from "../sales/quotes.controller";
import { cleanupReservations } from "./reservations";
import { seedInventory } from "../inventory/seed";

const testDb =
  process.env.DATABASE_URL &&
  /test/i.test(new URL(process.env.DATABASE_URL).pathname);
const inventory = new InventoryController(),
  orders = new OrdersController(),
  field = new FulfillmentController();
const unique = () => randomUUID(),
  one = async (sql: string, args: unknown[] = []) =>
    (await db.query(sql, args)).rows[0];
async function actor(role: User["role"]) {
  const username = "stock-" + unique().slice(0, 8);
  const row = await one(
    "INSERT INTO app_user(username,display_name,role,password_hash) VALUES($1,$1,$2,'fixture') RETURNING id",
    [username, role],
  );
  return {
    user: {
      id: row.id,
      username,
      displayName: username,
      role,
      mustChangePassword: false,
    },
  };
}
async function fixture() {
  const sales = await actor("sales"),
    nursery = await actor("nursery"),
    admin = await actor("admin");
  const customer = await one(
    "INSERT INTO customers(name,owner_id) VALUES($1,$2) RETURNING id",
    ["客户", sales.user.id],
  );
  const project = await one(
    "INSERT INTO projects(customer_id,name,owner_id,source,delivery_location) VALUES($1,'项目',$2,'现场','工地') RETURNING id",
    [customer.id, sales.user.id],
  );
  const { today, delivery } = await one(
    "SELECT timezone('Asia/Shanghai',now())::date::text AS today,(timezone('Asia/Shanghai',now())::date+30)::text AS delivery",
  );
  const plot = await inventory.createPlot(nursery, {
    name: "并发现场",
    location: "北区",
    manager: "张工",
  });
  async function batch(qty: number, basis = "dbh", cost = 30000) {
    const b = await inventory.create(
      admin,
      {
        species: "朴树",
        source: "自种",
        plotId: plot.id,
        plantedOn: today,
        readyDate: today,
        onHand: qty,
        manager: "张工",
        unitCostCents: cost,
      },
      unique(),
    );
    await inventory.measure(
      nursery,
      b.id,
      {
        version: 1,
        measuredOn: today,
        observedQuantity: qty,
        qualified: qty,
        diameter: 12,
        diameterBasis: basis,
        unit: "cm",
        treeShape: "全冠",
      },
      unique(),
    );
    return b;
  }
  async function demand(qty: number) {
    return one(
      `INSERT INTO inquiry_lines(project_id,raw_text,species,measurement,unit,min_size,max_size,quantity,quantity_unit,delivery_date,confirmed)
      VALUES($1,'朴树12cm','朴树','dbh','cm',12,12,$2,'株',$3,true) RETURNING id`,
      [project.id, qty, delivery],
    );
  }
  async function quote(lineId: string, qty: number) {
    const q = await one(
      `INSERT INTO quotes(project_id,customer_name,project_name,delivery_location,version,status,valid_until,terms,service_scope,term_days,total_cents,net_cents,estimated_cost_cents,rule_snapshot,exceptions,author_id)
     VALUES($1,'客户','现场','工地',1,'published',$2,'合同','全程',0,$3,$3,0,'{}','{}',$4) RETURNING id`,
      [project.id, delivery, qty * 50000, sales.user.id],
    );
    const l = await one(
      `INSERT INTO quote_lines(quote_id,position,inquiry_line_id,kind,description,spec,quantity,unit_price_cents,tax_bps,total_cents,net_cents,estimated_cost_cents,cost_basis)
       VALUES($1,1,$2,'tree','朴树 胸径12 cm',$3,$4,50000,0,$5,$5,0,'批次快照') RETURNING id`,
      [
        q.id,
        lineId,
        {
          species: "朴树",
          measurement: "dbh",
          unit: "cm",
          min_size: 12,
          max_size: 12,
          tree_shape: "",
        },
        qty,
        qty * 50000,
      ],
    );
    return { q, l };
  }
  return {
    nursery,
    sales,
    admin,
    project,
    plot,
    today,
    delivery,
    batch,
    demand,
    quote,
  };
}
const balance = (id: string) =>
  one(
    "SELECT on_hand,qualified,available,reserved,locked,shortfall FROM inventory_available WHERE id=$1",
    [id],
  );
async function receiptProof(owner: string, user: User) {
  return (
    await one(
      "INSERT INTO attachment(kind,owner_id,filename,mime_type,size_bytes,checksum,storage_key,uploaded_by) VALUES('acceptance-proof',$1,'signed.png','image/png',12,'fixture',$2,$3) RETURNING id",
      [owner, unique(), user.id],
    )
  ).id;
}
after(async () => {
  await db.end();
});

test("库存登记、复测时效、拆批守恒及重复种子", { skip: !testDb }, async () => {
  const f = await fixture(),
    b = await f.batch(30);
  const split = await inventory.move(
    f.nursery,
    b.id,
    {
      version: 2,
      action: "split",
      quantity: 12,
      qualifiedQuantity: 12,
      targetPlotId: f.plot.id,
      reason: "移场复核",
    },
    unique(),
  );
  assert.equal((await balance(b.id)).on_hand, 18);
  assert.equal((await balance(split.relatedBatchId)).on_hand, 12);
  assert.equal((await balance(split.relatedBatchId)).available, 12);
  await assert.rejects(
    inventory.move(
      f.nursery,
      b.id,
      {
        version: 2,
        action: "loss",
        quantity: 1,
        qualifiedQuantity: 1,
        reason: "冲突",
      },
      unique(),
    ),
    /数据已变化/,
  );
  const line = await f.demand(20),
    res = {
      inquiryLineId: line.id,
      batchId: b.id,
      quantity: 1,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    };
  await inventory.move(
    f.nursery,
    b.id,
    { version: 3, action: "pause", reason: "树形复查" },
    unique(),
  );
  await assert.rejects(orders.reserve(f.sales, res, unique()), /暂停/);
  await inventory.move(
    f.nursery,
    b.id,
    { version: 4, action: "resume", reason: "恢复" },
    unique(),
  );
  await db.query(
    "UPDATE measurements SET measured_on=measured_on-800 WHERE batch_id=$1",
    [b.id],
  );
  await assert.rejects(orders.reserve(f.sales, res, unique()), /复测/);
  await seedInventory();
  const demo = await one("SELECT id FROM batches WHERE code='PC-DEMO-01'");
  const old = await balance(demo.id);
  assert.equal(old.on_hand, 120);
  assert.equal(old.qualified, 45);
  const count = await one(
    "SELECT count(*)::int AS count FROM measurements WHERE batch_id=$1",
    [demo.id],
  );
  await seedInventory();
  assert.equal(
    (
      await one(
        "SELECT count(*)::int AS count FROM measurements WHERE batch_id=$1",
        [demo.id],
      )
    ).count,
    count.count,
  );
});

test(
  "并行两笔预留争抢十株、到期释放且仅记一笔",
  { skip: !testDb },
  async () => {
    const f = await fixture(),
      b = await f.batch(10),
      d1 = await f.demand(10),
      d2 = await f.demand(10);
    const requests = [d1, d2].map((d) => ({
        inquiryLineId: d.id,
        batchId: b.id,
        quantity: 8,
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })),
      keys = [unique(), unique()];
    const results = await Promise.allSettled(
      requests.map((r, i) => orders.reserve(f.sales, r, keys[i])),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await balance(b.id)).available, 2);
    const index = results.findIndex((r) => r.status === "fulfilled"),
      result = await orders.reserve(f.sales, requests[index], keys[index]);
    assert.equal(
      result.id,
      (results[index] as PromiseFulfilledResult<any>).value.id,
    );
    await assert.rejects(
      orders.reserve(f.sales, { ...requests[index], quantity: 2 }, keys[index]),
      /内容不同/,
    );
    await db.query(
      "UPDATE reservations SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [result.id],
    );
    assert.equal((await balance(b.id)).available, 10);
    const { q, l } = await f.quote(requests[index].inquiryLineId, 10);
    const expired = {
      quoteId: q.id,
      customerConfirmation: "签章",
      contractRef: "HT",
      deliveryDate: f.delivery,
      allocations: [
        {
          quoteLineId: l.id,
          batchId: b.id,
          quantity: 8,
          reservationId: result.id,
        },
        { quoteLineId: l.id, batchId: b.id, quantity: 2 },
      ],
      milestones: [
        {
          name: "预付",
          amountCents: 500000,
          dueDate: f.delivery,
          triggerCondition: "contract",
        },
      ],
    };
    const raced = await Promise.allSettled([
      orders.create(f.sales, expired, unique()),
      cleanupReservations(),
    ]);
    assert.equal(raced[0].status, "rejected");
    await cleanupReservations();
    assert.equal(
      (
        await one(
          "SELECT count(*)::int AS count FROM inventory_ledger WHERE action='expire' AND reference_id=$1",
          [result.id],
        )
      ).count,
      1,
    );
    assert.equal((await balance(b.id)).on_hand, 10);
  },
);

test(
  "整单转锁、两车签收、拒收退回和补苗、折让及只读岗位投影",
  { skip: !testDb },
  async () => {
    const f = await fixture(),
      a = await f.batch(16),
      b = await f.batch(8),
      line = await f.demand(20),
      { q, l } = await f.quote(line.id, 20);
    const wrong = await f.batch(10, "ground");
    await assert.rejects(
      orders.reserve(
        f.sales,
        {
          inquiryLineId: line.id,
          batchId: wrong.id,
          quantity: 1,
          expiresAt: new Date(Date.now() + 100000).toISOString(),
        },
        unique(),
      ),
      /规格不符/,
    );
    const res = async (batchId: string, quantity: number) =>
      orders.reserve(
        f.sales,
        {
          inquiryLineId: line.id,
          batchId,
          quantity,
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
        unique(),
      );
    const r = await res(a.id, 12),
      s = await res(b.id, 8);
    const plans = [
      { quoteLineId: l.id, batchId: a.id, quantity: 12, reservationId: r.id },
      { quoteLineId: l.id, batchId: b.id, quantity: 8, reservationId: s.id },
    ];
    const inputs = {
      quoteId: q.id,
      customerConfirmation: "签章",
      contractRef: "HT",
      deliveryDate: f.delivery,
      allocations: plans,
      milestones: [
        {
          name: "验收款",
          dueDate: f.delivery,
          amountCents: 1000000,
          triggerCondition: "acceptance",
        },
      ],
    };
    await assert.rejects(
      orders.create(
        f.sales,
        {
          ...inputs,
          allocations: [plans[0], { ...plans[1], reservationId: null }],
        },
        unique(),
      ),
      /可承诺/,
    );
    assert.equal((await balance(a.id)).reserved, 12);
    assert.equal((await balance(a.id)).locked, 0);
    const o = await orders.create(f.sales, inputs, unique());
    const ordered = await orders.detail(f.sales, o.id);
    assert.equal((await balance(a.id)).available, 4);
    assert.equal((await balance(a.id)).locked, 12);
    assert.equal((await balance(a.id)).reserved, 0);
    const foreignSales = await actor("sales");
    await assert.rejects(orders.detail(foreignSales, o.id), /无权/);
    const fieldData = await field.detail(f.nursery, o.id);
    assert(!/cost|price|cents|contract_ref/.test(JSON.stringify(fieldData)));
    await assert.rejects(orders.detail(f.nursery, o.id), /权限/);
    const [aa, ab] = [a, b].map((batch) =>
      ordered.allocations.find((al: any) => al.batch_id === batch.id)!,
    );
    async function version() {
      return (await one("SELECT version FROM orders WHERE id=$1", [o.id]))
        .version;
    }
    const truck = async (
      allocationId: string,
      quantity: number,
      vehicle: string,
    ) => {
      const k = unique(),
        body = {
          orderId: o.id,
          version: await version(),
          vehicle,
          shipDate: f.today,
          documents: "苗木单",
          lines: [{ allocationId, quantity }],
        };
      const result = await field.ship(f.nursery, body, k);
      assert.deepEqual(result, await field.ship(f.nursery, body, k));
      return one("SELECT id FROM shipment_lines WHERE shipment_id=$1", [
        result.id,
      ]);
    };
    const initial = await balance(a.id);
    await assert.rejects(
      field.ship(
        f.nursery,
        {
          orderId: o.id,
          version: await version(),
          vehicle: "测试",
          shipDate: f.today,
          documents: "凭证",
          lines: [
            { allocationId: aa.id, quantity: 12 },
            { allocationId: ab.id, quantity: 9 },
          ],
        },
        unique(),
      ),
      /不足/,
    );
    assert.deepEqual(await balance(a.id), initial);
    const first = await truck(aa.id, 12, "一车");
    await assert.rejects(
      orders.adjust(
        f.sales,
        o.id,
        {
          version: await version(),
          reason: "减少计划",
          allocations: [{ allocationId: aa.id, quantity: 8 }],
        },
        unique(),
      ),
      /低于已发量/,
    );
    const second = await truck(ab.id, 8, "二车");
    for (const [sl, received, accepted] of [
      [first, 12, 12],
      [second, 7, 6],
    ] as const) {
      const proofId = await receiptProof(sl.id, f.nursery.user),
        difference = {
          reason: "现场核对",
          responsible: "李工",
          dueDate: f.delivery,
        };
      await field.receive(
        f.nursery,
        sl.id,
        {
          version: await version(),
          date: f.today,
          person: "客户",
          quantity: received,
          proofId,
          difference,
        },
        unique(),
      );
      await field.accept(
        f.nursery,
        sl.id,
        {
          version: await version(),
          date: f.today,
          person: "验收方",
          quantity: accepted,
          proofId,
          difference,
        },
        unique(),
      );
    }
    const outcome = await field.detail(f.nursery, o.id),
      sum = (key: string) => outcome.lines.reduce((n, l) => n + l[key], 0);
    assert.deepEqual(
      [sum("quantity"), sum("received"), sum("accepted")],
      [20, 19, 18],
    );
    assert.equal(outcome.issues.length, 2);
    assert.equal((await balance(b.id)).locked, 0);
    assert.equal((await balance(b.id)).on_hand, 0);
    assert.equal((await balance(b.id)).qualified, 0);
    const rejected = outcome.issues.find((i) => i.kind === "rejected"),
      short = outcome.issues.find((i) => i.kind === "short");
    await field.handle(
      f.nursery,
      rejected.id,
      {
        version: await version(),
        action: "return",
        plotId: f.plot.id,
        quantity: 1,
        reason: "拒收苗退圃",
      },
      unique(),
    );
    const returned = await one(
      "SELECT related_id FROM issue_actions WHERE action='return' AND issue_id=$1",
      [rejected.id],
    );
    assert.equal((await balance(returned.related_id)).available, 0);
    await field.handle(
      f.nursery,
      rejected.id,
      {
        version: await version(),
        action: "replace",
        batchId: a.id,
        quantity: 1,
        deliveryDate: f.delivery,
        reason: "换苗",
      },
      unique(),
    );
    const repl = await one("SELECT id FROM allocations WHERE issue_id=$1", [
        rejected.id,
      ]),
      third = await truck(repl.id, 1, "补发一车"),
      photo = await receiptProof(third.id, f.nursery.user);
    await field.receive(
      f.nursery,
      third.id,
      {
        version: await version(),
        date: f.today,
        person: "客户",
        quantity: 1,
        proofId: photo,
      },
      unique(),
    );
    await field.accept(
      f.nursery,
      third.id,
      {
        version: await version(),
        date: f.today,
        person: "客户",
        quantity: 1,
        proofId: photo,
      },
      unique(),
    );
    assert.equal(
      (
        await one("SELECT credited FROM delivery_issues WHERE id=$1", [
          rejected.id,
        ])
      ).credited,
      1,
    );
    const milestone = ordered.milestones[0];
    assert.equal(
      Number(
        (
          await one(
            "SELECT balance_cents FROM finance_node_balances WHERE id=$1",
            [milestone.id],
          )
        ).balance_cents,
      ),
      1000000,
    );
    await field.handle(
      f.admin,
      short.id,
      {
        version: await version(),
        action: "discount",
        quantity: 1,
        discountCents: 50000,
        milestoneId: milestone.id,
        reason: "双方确认折让",
      },
      unique(),
    );
    assert.equal(
      Number(
        (
          await one(
            "SELECT balance_cents FROM finance_node_balances WHERE id=$1",
            [milestone.id],
          )
        ).balance_cents,
      ),
      950000,
    );
    await field.handle(
      f.nursery,
      rejected.id,
      { version: await version(), action: "close", reason: "换苗签收完成" },
      unique(),
    );
  },
);

test("现场复测任务、损耗缺口和双向订单追溯", { skip: !testDb }, async () => {
  const f = await fixture(),
    batch = await f.batch(8),
    line = await f.demand(8);
  await db.query("UPDATE inquiry_lines SET tree_shape='全冠' WHERE id=$1", [
    line.id,
  ]);
  const task = await one(
    "INSERT INTO sales_tasks(project_id,inquiry_line_id,kind,note) VALUES($1,$2,'remeasure','核对现场树形') RETURNING id",
    [f.project.id, line.id],
  );
  const listed = (await inventory.tasks(f.nursery)).find(
    (t) => t.id === task.id,
  )!;
  assert.equal(listed.species, "朴树");
  assert.equal(listed.tree_shape, "全冠");
  assert(!/cents|amount|cost|price|客户|note/.test(JSON.stringify(listed)));
  const measure = {
    version: 2,
    taskId: task.id,
    measuredOn: f.today,
    observedQuantity: 8,
    qualified: 8,
    diameter: 12,
    diameterBasis: "dbh",
    unit: "cm",
    treeShape: "全冠",
  };
  await assert.rejects(
    inventory.measure(f.nursery, batch.id, measure, unique()),
    /请附现场照片/,
  );
  assert.equal((await inventory.detail(f.nursery, batch.id)).batch.version, 2);
  const photo = await one(
    "INSERT INTO attachment(kind,owner_id,filename,mime_type,size_bytes,checksum,storage_key,uploaded_by) VALUES('batch-photo',$1,'tree.png','image/png',8,'fixture',$2,$3) RETURNING id",
    [batch.id, unique(), f.nursery.user.id],
  );
  await inventory.measure(
    f.nursery,
    batch.id,
    { ...measure, photoId: photo.id, photoTakenOn: f.today },
    unique(),
  );
  assert(!(await inventory.tasks(f.nursery)).some((t) => t.id === task.id));
  const { q, l } = await f.quote(line.id, 8);
  const order = await orders.create(
    f.sales,
    {
      quoteId: q.id,
      contractRef: "HT",
      customerConfirmation: "签字",
      deliveryDate: f.delivery,
      allocations: [{ quoteLineId: l.id, batchId: batch.id, quantity: 8 }],
      milestones: [
        {
          name: "预付",
          triggerCondition: "contract",
          dueDate: f.delivery,
          amountCents: 400000,
        },
      ],
    },
    unique(),
  );
  const allocated = await orders.detail(f.sales, order.id);
  assert.equal(allocated.allocations[0].batch_id, batch.id);
  assert(
    (await inventory.detail(f.nursery, batch.id)).orders.some(
      (o) => o.id === order.id,
    ),
  );
  await inventory.move(
    f.nursery,
    batch.id,
    {
      version: 3,
      action: "loss",
      quantity: 2,
      qualifiedQuantity: 2,
      reason: "风损",
    },
    unique(),
  );
  const affected = await inventory.detail(f.nursery, batch.id);
  assert.equal(affected.batch.shortfall, 2);
  assert.equal(affected.batch.available, 0);
  assert(affected.affectedOrders.some((o) => o.id === order.id));
  assert(
    !(await inventory.detail(await actor("sales"), batch.id)).orders.some(
      (o) => o.id === order.id,
    ),
  );
  await orders.adjust(
    f.sales,
    order.id,
    {
      version: 1,
      reason: "确认减少风损部分",
      allocations: [{ allocationId: allocated.allocations[0].id, quantity: 5 }],
    },
    unique(),
  );
  assert.equal((await balance(batch.id)).available, 1);
});

test(
  "成本待确认快照、发运时复核规格及数量调整后的验收触发",
  { skip: !testDb },
  async () => {
    const f = await fixture(),
      fin = await actor("finance");
    const b = await inventory.create(
      f.nursery,
      {
        plotId: f.plot.id,
        species: "朴树",
        source: "自种",
        plantedOn: f.today,
        readyDate: f.today,
        onHand: 8,
        manager: "工长",
      },
      unique(),
    );
    const measure = async (basis: string) => {
      const current = await inventory.detail(f.nursery, b.id);
      return inventory.measure(
        f.nursery,
        b.id,
        {
          version: current.batch.version,
          measuredOn: f.today,
          observedQuantity: 8,
          qualified: 8,
          diameter: 12,
          diameterBasis: basis,
          unit: "cm",
          treeShape: "全冠",
        },
        unique(),
      );
    };
    await measure("dbh");
    const line = await f.demand(5),
      { q, l } = await f.quote(line.id, 5);
    const order = await orders.create(
      f.sales,
      {
        quoteId: q.id,
        customerConfirmation: "确认",
        contractRef: "HT",
        deliveryDate: f.delivery,
        allocations: [{ quoteLineId: l.id, batchId: b.id, quantity: 5 }],
        milestones: [
          {
            name: "验收款",
            amountCents: 250000,
            dueDate: f.delivery,
            triggerCondition: "acceptance",
          },
        ],
      },
      unique(),
    );
    const detail = await orders.detail(fin, order.id),
      a = detail.allocations[0],
      m = detail.milestones[0];
    assert.equal(a.cost_confirmed, false);
    assert(
      !(
        "unit_cost_cents" in
        (await orders.detail(f.sales, order.id)).allocations[0]
      ),
    );
    await measure("ground");
    const ship = {
      version: 1,
      orderId: order.id,
      vehicle: "试点",
      shipDate: f.today,
      documents: "出圃单",
      lines: [{ allocationId: a.id, quantity: 3 }],
    };
    await assert.rejects(field.ship(f.nursery, ship, unique()), /规格不符/);
    assert.equal((await balance(b.id)).locked, 5);
    assert.equal((await balance(b.id)).on_hand, 8);
    assert.equal(
      (
        await one(
          "SELECT count(*)::int AS n FROM shipments WHERE order_id=$1",
          [order.id],
        )
      ).n,
      0,
    );
    await db.query(
      `INSERT INTO inquiry_substitutions(inquiry_line_id,batch_id,customer_confirmation,author_id,approved_spec)
    SELECT $1,id,'客户同意地径12 cm',$3,measured_spec(species,diameter_basis,diameter,unit,tree_shape) FROM inventory_available WHERE id=$2`,
      [line.id, b.id, f.sales.user.id],
    );
    await measure("crown");
    await assert.rejects(field.ship(f.nursery, ship, unique()), /规格不符/);
    assert.equal((await balance(b.id)).locked, 5);
    await measure("dbh");
    const truck = await field.ship(f.nursery, ship, unique()),
      sl = await one("SELECT id FROM shipment_lines WHERE shipment_id=$1", [
        truck.id,
      ]),
      photo = await receiptProof(sl.id, f.nursery.user);
    await field.receive(
      f.nursery,
      sl.id,
      {
        version: 2,
        date: f.today,
        person: "客户",
        quantity: 3,
        proofId: photo,
      },
      unique(),
    );
    await field.accept(
      f.nursery,
      sl.id,
      {
        version: 3,
        date: f.today,
        person: "客户",
        quantity: 3,
        proofId: photo,
      },
      unique(),
    );
    assert.equal(
      (await one("SELECT triggered_at FROM milestones WHERE id=$1", [m.id]))
        .triggered_at,
      null,
    );
    await orders.adjust(
      f.sales,
      order.id,
      {
        version: 4,
        reason: "双方确认三株全部合格",
        allocations: [{ allocationId: a.id, quantity: 3 }],
      },
      unique(),
    );
    assert.ok(
      (await one("SELECT triggered_at FROM milestones WHERE id=$1", [m.id]))
        .triggered_at,
    );
    await assert.rejects(
      orders.adjust(
        f.sales,
        order.id,
        {
          version: 5,
          reason: "增加",
          allocations: [{ allocationId: a.id, quantity: 4 }],
        },
        unique(),
      ),
      /验收款已触发/,
    );
    const cost = async (cents: number) => {
      const d = await inventory.detail(fin, b.id);
      return inventory.confirmCost(
        fin,
        b.id,
        { version: d.batch.version, unitCostCents: cents, basis: "育苗台账" },
        unique(),
      );
    };
    await assert.rejects(
      inventory.confirmCost(
        f.nursery,
        b.id,
        { version: 1, unitCostCents: 1, basis: "未授权" },
        unique(),
      ),
      /权限/,
    );
    await cost(30000);
    assert.equal(
      Number(
        (
          await one(
            "SELECT stock_cost_cents FROM order_profits WHERE order_id=$1",
            [order.id],
          )
        ).stock_cost_cents,
      ),
      90000,
    );
    await cost(32000);
    const snapshot = (await orders.detail(fin, order.id)).allocations[0];
    assert.equal(snapshot.cost_confirmed, true);
    assert.equal(Number(snapshot.unit_cost_cents), 30000);
    assert.equal(
      (await inventory.detail(fin, b.id)).batch.unit_cost_cents,
      32000,
    );
    assert(
      !("cost_confirmed" in (await inventory.detail(f.nursery, b.id)).batch),
    );
    const split = await inventory.move(
      f.nursery,
      b.id,
      {
        version: (await inventory.detail(fin, b.id)).batch.version,
        action: "split",
        quantity: 1,
        qualifiedQuantity: 1,
        targetPlotId: f.plot.id,
        reason: "独立养护",
      },
      unique(),
    );
    const child = (await inventory.detail(fin, split.relatedBatchId)).batch;
    assert.equal(child.unit_cost_cents, 32000);
    assert.equal(child.cost_confirmed, true);
    await cost(0);
    assert.equal(
      (await inventory.detail(fin, b.id)).batch.cost_confirmed,
      true,
    );
    assert.equal((await inventory.detail(fin, b.id)).batch.unit_cost_cents, 0);
  },
);

test("复合规格、替代复核与逐行出圃土球检查", { skip: !testDb }, async () => {
  const f = await fixture(),
    inquiry = new InquiryController();
  const a = await f.batch(6),
    b = await f.batch(6);
  const demand = {
    raw_text: "朴树全规格",
    species: "朴树",
    measurement: "dbh",
    min_size: 12,
    max_size: 14,
    unit: "cm",
    quantity: 4,
    quantity_unit: "株",
    delivery_date: f.delivery,
    min_crown_m: 2.5,
    min_height_m: 4.5,
    min_root_ball_cm: 80,
  };
  const [line] = await inquiry.addLines(f.sales, f.project.id, demand);
  await inquiry.confirm(f.sales, line.id, demand);
  async function measure(
    batchId: string,
    diameterMax: number,
    crownMinM: number,
    heightMinM: number,
    plannedRootBallCm: number,
  ) {
    const { batch } = await inventory.detail(f.nursery, batchId);
    await inventory.measure(
      f.nursery,
      batchId,
      {
        version: batch.version,
        diameter: 12,
        diameterMax,
        crownMinM,
        crownMaxM: 3,
        heightMinM,
        plannedRootBallCm,
        diameterBasis: "dbh",
        unit: "cm",
        treeShape: "全冠",
        measuredOn: f.today,
        observedQuantity: 6,
        qualified: 6,
      },
      unique(),
    );
  }
  const alternative = async (id: string) =>
    (await inquiry.match(f.sales, line.id)).alternatives.find(
      (r) => r.id === id,
    );
  const missing = await alternative(a.id);
  assert.equal(missing.can_substitute, false);
  assert.match(missing.exclusion_reasons.join(" "), /复测/);
  const approve = (id: string) =>
    inquiry.substitute(f.sales, line.id, {
      batch_id: id,
      customer_confirmation: "客户签认规格",
    });
  await assert.rejects(approve(a.id));
  await measure(a.id, 14, 2.5, 4.5, 80);
  await measure(b.id, 14.1, 2.4, 4.2, 70);
  const other = await alternative(b.id);
  for (const reason of ["规格", "冠幅", "株高", "土球"])
    assert.match(other.exclusion_reasons.join(" "), new RegExp(reason));
  await approve(b.id);
  assert(
    (await inquiry.match(f.sales, line.id)).candidates.some(
      (r) => r.batch_id === b.id && r.substitute,
    ),
  );
  await measure(b.id, 14.1, 2.4, 4.3, 70);
  const changed = await alternative(b.id);
  assert(changed.can_substitute);
  await assert.rejects(
    inquiry.substitute(f.sales, line.id, {
      batch_id: b.id,
      expected_spec: other.current_spec,
      customer_confirmation: "旧测量单",
    }),
    /重新载入/,
  );
  await inquiry.substitute(f.sales, line.id, {
    batch_id: b.id,
    expected_spec: changed.current_spec,
    customer_confirmation: "重新核对规格",
  });

  await measure(b.id, 13, 2.6, 4.5, 80);

  const q = await new QuotesController().createQuote(f.sales, f.project.id, {
    terms: "验收结算",
    service_scope: "到场",
    valid_until: f.delivery,
    term_days: 0,
    lines: [
      {
        inquiry_line_id: line.id,
        kind: "tree",
        unit_price_cents: 50000,
        tax_bps: 0,
        unit_cost_cents: 30000,
        cost_basis: "自有",
      },
    ],
  });
  const quoteLine = await one(
    "SELECT id,spec FROM quote_lines WHERE quote_id=$1",
    [q.id],
  );
  for (const key of [
    "min_crown_m",
    "min_height_m",
    "min_root_ball_cm",
  ] as const)
    assert.equal(Number(quoteLine.spec[key]), demand[key]);
  await db.query("UPDATE quotes SET status='published' WHERE id=$1", [q.id]);
  const order = await orders.create(
    f.sales,
    {
      quoteId: q.id,
      customerConfirmation: "签认",
      contractRef: "项目材料单",
      deliveryDate: f.delivery,
      milestones: [
        {
          name: "验收款",
          dueDate: f.delivery,
          amountCents: 200000,
          triggerCondition: "acceptance",
        },
      ],
      allocations: [a, b].map((batch) => ({
        quoteLineId: quoteLine.id,
        batchId: batch.id,
        quantity: 2,
      })),
    },
    unique(),
  );
  const allocations = (await orders.detail(f.sales, order.id)).allocations;
  const ship = (last?: number) =>
    field.ship(
      f.nursery,
      {
        version: 1,
        orderId: order.id,
        vehicle: "测试车",
        shipDate: f.today,
        documents: "实测单",
        lines: allocations.map((r, index) => ({
          allocationId: r.id,
          quantity: 2,
          actualRootBallCm: index === 0 ? 85 : last,
        })),
      },
      unique(),
    );
  await assert.rejects(ship(), /土球/);
  await assert.rejects(ship(79), /土球/);
  assert.equal((await balance(a.id)).on_hand, 6);
  assert.equal((await balance(b.id)).on_hand, 6);
  const truck = await ship(80);
  const actual = (
    await db.query(
      "SELECT actual_root_ball_cm FROM shipment_lines WHERE shipment_id=$1 ORDER BY actual_root_ball_cm",
      [truck.id],
    )
  ).rows;
  assert.deepEqual(
    actual.map((r) => Number(r.actual_root_ball_cm)),
    [80, 85],
  );
});

test(
  "登记多项实测范围、两种口径匹配、复测与拆批历史",
  { skip: !testDb },
  async () => {
    const f = await fixture();
    const inquiry = new InquiryController();
    const registration = {
      plotId: f.plot.id,
      species: "朴树",
      source: unique(),
      plantedOn: f.today,
      readyDate: f.today,
      onHand: 8,
      manager: "张工",
    };
    const initialMeasurement = {
      measuredOn: f.today,
      observedQuantity: 6,
      qualified: 4,
      treeShape: "全冠",
      dbhMinCm: 12,
      dbhMaxCm: 13,
      groundMinCm: 15,
      groundMaxCm: 16,
      crownMinM: 2,
      crownMaxM: 3,
      heightMinM: 4,
      heightMaxM: 5,
      plannedRootBallCm: 80,
    };
    const key = unique();
    for (const invalid of [
      { qualified: undefined },
      { dbhMaxCm: undefined },
      { groundMinCm: 0 },
      { groundMaxCm: 14 },
      { crownMinM: undefined },
      { heightMaxM: 3 },
    ]) {
      await assert.rejects(
        inventory.create(
          f.nursery,
          {
            ...registration,
            initialMeasurement: { ...initialMeasurement, ...invalid },
          },
          key,
        ),
      );
      assert.equal(
        (
          await one("SELECT count(*)::int AS n FROM batches WHERE source=$1", [
            registration.source,
          ])
        ).n,
        0,
      );
    }
    const body = { ...registration, initialMeasurement };
    const batch = await inventory.create(f.nursery, body, key);
    assert.deepEqual(await inventory.create(f.nursery, body, key), batch);
    const detail = await inventory.detail(f.nursery, batch.id);
    assert.equal(detail.measurements.length, 1);
    assert.equal(detail.batch.available, 4);
    assert.equal(detail.batch.version, 2);
    assert.equal(detail.batch.diameter_basis, "dbh");
    assert.equal(detail.batch.unit, "cm");
    const ranges = [
      "dbh_min_cm",
      "dbh_max_cm",
      "ground_min_cm",
      "ground_max_cm",
      "crown_min_m",
      "crown_max_m",
      "height_min_m",
      "height_max_m",
    ];
    const sizes = (row: Record<string, unknown>) =>
      ranges.map((k) => Number(row[k]));
    assert.deepEqual(
      sizes(detail.measurements[0]),
      [12, 13, 15, 16, 2, 3, 4, 5],
    );
    assert.deepEqual(sizes(detail.batch), sizes(detail.measurements[0]));
    async function demand(
      basis: string,
      unit: string,
      min: number,
      max: number,
    ) {
      const line = await f.demand(1);
      await db.query(
        "UPDATE inquiry_lines SET measurement=$2, unit=$3, min_size=$4, max_size=$5 WHERE id=$1",
        [line.id, basis, unit, min, max],
      );
      return line.id;
    }
    let groundLine = "";
    for (const [basis, unit, min, max] of [
      ["dbh", "cm", 12, 13],
      ["ground", "cm", 15, 16],
      ["height", "m", 4, 5],
      ["crown", "m", 2, 3],
    ] as const) {
      const line = await demand(basis, unit, min, max);
      const matches = await inquiry.match(f.sales, line);
      const candidate = matches.candidates.find((r) => r.batch_id === batch.id);
      assert(candidate);
      assert.equal(candidate.substitute, false);
      assert.deepEqual(sizes(candidate), sizes(detail.batch));
      assert(!("unit_cost_cents" in candidate));
      if (basis === "ground") groundLine = line;
      const tightLine = await demand(basis, unit, min, max - 0.1);
      const tight = await inquiry.match(f.sales, tightLine);
      assert(
        tight.alternatives.some((r) => r.id === batch.id && r.can_substitute),
      );
    }
    const convertedLine = await demand("height", "cm", 400, 500);
    assert(
      (await inquiry.match(f.sales, convertedLine)).candidates.some(
        (r) => r.batch_id === batch.id,
      ),
    );
    const substitutionLine = await demand("ground", "cm", 14, 15);
    await inquiry.substitute(f.sales, substitutionLine, {
      batch_id: batch.id,
      customer_confirmation: "客户核对整批实测规格后签认",
    });
    assert(
      (await inquiry.match(f.sales, substitutionLine)).candidates.some(
        (r) => r.batch_id === batch.id && r.substitute,
      ),
    );
    const task = await one(
      "INSERT INTO sales_tasks(project_id,inquiry_line_id,kind,note) VALUES($1,$2,'remeasure','核对地径') RETURNING id",
      [f.project.id, groundLine],
    );
    const remeasure = { ...initialMeasurement, version: 2, taskId: task.id };
    await assert.rejects(
      inventory.measure(
        f.nursery,
        batch.id,
        { ...remeasure, groundMinCm: undefined, groundMaxCm: undefined },
        unique(),
      ),
    );
    assert.equal(
      (await inventory.detail(f.nursery, batch.id)).measurements.length,
      1,
    );
    await inventory.measure(
      f.nursery,
      batch.id,
      { ...remeasure, heightMaxM: 6 },
      unique(),
    );
    assert(!(await inventory.tasks(f.nursery)).some((t) => t.id === task.id));
    const amended = await inquiry.match(f.sales, substitutionLine);
    assert(
      amended.alternatives.some((r) => r.id === batch.id && r.can_substitute),
    );
    const split = await inventory.move(
      f.nursery,
      batch.id,
      {
        version: 3,
        action: "split",
        quantity: 2,
        qualifiedQuantity: 1,
        targetPlotId: f.plot.id,
        reason: "拆批复核",
      },
      unique(),
    );
    const child = await inventory.detail(f.nursery, split.relatedBatchId);
    assert.deepEqual(sizes(child.batch), [12, 13, 15, 16, 2, 3, 4, 6]);
    assert.deepEqual(sizes(child.measurements[0]), sizes(child.batch));
    const history = (await inventory.detail(f.nursery, batch.id)).measurements;
    assert.deepEqual(
      history.map((m) => Number(m.height_max_m)),
      [6, 5],
    );
  },
);
