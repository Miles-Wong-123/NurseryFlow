import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import type { User } from "@nurseryflow/contracts";

const url = process.env.TEST_DATABASE_URL;
test(
  "报价快照、库存口径、应收核销竞争与结算成本复核",
  { skip: !url },
  async (t) => {
    const schema = "ledger_test_" + randomUUID().replaceAll("-", "");
    const admin = new Pool({ connectionString: url });
    await admin.query("CREATE SCHEMA " + schema);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", "-csearch_path=" + schema);
    process.env.DATABASE_URL = scoped.href;
    const { db } = await import("../../common/db");
    t.after(async () => {
      await db.end();
      await admin.query("DROP SCHEMA " + schema + " CASCADE");
      await admin.end();
    });
    const path = resolve(__dirname, "../../../prisma/migrations");
    for (const m of (await readdir(path, { withFileTypes: true }))
      .filter((f) => f.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name)))
      await db.query(
        await readFile(join(path, m.name, "migration.sql"), "utf8"),
      );
    const { SalesController, InquiryController, QuotesController } =
      await import("../sales/sales.controller");
    const { FinanceController, PaymentController, CostsController } =
      await import("./finance.controller");
    const parties = new SalesController(),
      inquiries = new InquiryController(),
      quotes = new QuotesController(),
      finance = new FinanceController(),
      payments = new PaymentController(),
      costs = new CostsController();
    const one = async (sql: string, args: unknown[] = []) =>
      (await db.query(sql, args)).rows[0];
    const actor = async (role: User["role"], username: string) => {
      const r = await one(
        "INSERT INTO app_user(username,display_name,role,password_hash) VALUES($1,$1,$2,'fixture') RETURNING id",
        [username, role],
      );
      return {
        user: {
          id: r.id,
          username,
          role,
          displayName: username,
          mustChangePassword: false,
        },
      };
    };
    const salesperson = await actor("sales", "salesperson"),
      outsider = await actor("sales", "outsider"),
      boss = await actor("boss", "boss"),
      accountant = await actor("finance", "finance");
    const customer = await parties.addCustomer(salesperson, {
      name: "工程客户",
      contact: "项目经理",
    });
    const project = await parties.createProject(salesperson, {
      customer_id: customer.id,
      name: "公园",
      source: "客户清单",
      delivery_location: "南门",
    });
    const dates = await one(
      "SELECT timezone('Asia/Shanghai',now())::date AS today,(timezone('Asia/Shanghai',now())::date-1) AS yesterday,(timezone('Asia/Shanghai',now())::date+7) AS future",
    );
    const followups = await Promise.allSettled(
      ["初次确认", "并发跟进"].map((note) =>
        parties.follow(salesperson, project.id, {
          followup_count: 0,
          note,
          next_date: dates.future,
        }),
      ),
    );
    assert.equal(followups.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      (await parties.detail(salesperson, project.id)).followups.length,
      1,
    );
    const template = inquiries.template(salesperson).split("\n")[0];
    const csv =
      template +
      "\n朴树,,12,12,cm,,20,株," +
      dates.future +
      "\n朴树,胸径,12,12,cm,,,株," +
      dates.future +
      "\n朴树,胸径,12,12,cm,,50,株," +
      dates.future +
      "\n";
    const preview = await inquiries.preview(salesperson, project.id, { csv });
    assert.deepEqual(
      preview.map((r) => r.invalid),
      [["测量口径"], ["数量"], []],
    );
    assert.deepEqual(
      preview.map((r) => r.source_row),
      [2, 3, 4],
    );
    const [missing, , valid] = await inquiries.addLines(
      salesperson,
      project.id,
      { csv },
    );
    await assert.rejects(
      inquiries.confirm(salesperson, missing.id, {}),
      /测量口径/,
    );
    await assert.rejects(inquiries.confirm(outsider, valid.id, {}), /未找到/);
    await inquiries.confirm(salesperson, valid.id, {});
    const plot = await one(
      "INSERT INTO plots(code,name,location,manager) VALUES('P','地块','东区','马工') RETURNING id",
    );
    async function batch(code: string, n: number, basis: string) {
      const b = await one(
        `INSERT INTO batches(code,plot_id,species,source,planted_on,manager,ready_date,on_hand,qualified,unit_cost_cents)
      VALUES($1,$2,'朴树','自种',$3,'马工',$3,$4,$4,12000) RETURNING id`,
        [code, plot.id, dates.today, n],
      );
      await db.query(
        `INSERT INTO measurements(batch_id,measured_on,observed_quantity,qualified,diameter,diameter_basis,unit,tree_shape)
      VALUES($1,$2,$3,$3,12,$4,'cm','全冠')`,
        [b.id, dates.today, n, basis],
      );
      return b.id;
    }
    const a = await batch("A", 12, "dbh"),
      b = await batch("B", 18, "dbh");
    const ground = await batch("C", 50, "ground");
    const matches = await inquiries.match(salesperson, valid.id);
    assert.deepEqual(
      [
        matches.available,
        matches.gap,
        matches.candidates.map((r) => r.code).sort(),
      ],
      [30, 20, ["A", "B"]],
    );
    assert.equal(matches.alternatives[0].code, "C");
    assert.equal(matches.candidates[0].unit_cost_cents, undefined);
    await inquiries.substitute(salesperson, valid.id, {
      batch_id: ground,
      customer_confirmation: "客户同意地径12",
    });
    assert.equal((await inquiries.match(salesperson, valid.id)).gap, 0);
    await db.query(
      `INSERT INTO measurements(batch_id,measured_on,observed_quantity,qualified,diameter,diameter_basis,unit,tree_shape)
      VALUES($1,$2,50,50,16,'ground','cm','全冠')`,
      [ground, dates.today],
    );
    assert.equal((await inquiries.match(salesperson, valid.id)).gap, 20);
    for (const [batchId, qty] of [
      [a, 12],
      [b, 18],
    ])
      await db.query(
        "INSERT INTO reservations(inquiry_line_id,batch_id,quantity,expires_at,created_by) VALUES($1,$2,$3,now()+interval '1 hour',$4)",
        [valid.id, batchId, qty, salesperson.user.id],
      );
    const held = await inquiries.match(salesperson, valid.id);
    assert.deepEqual(
      [
        held.available,
        held.reserved_quantity,
        held.remaining_quantity,
        held.gap,
      ],
      [0, 30, 20, 20],
    );
    await db.query(
      "UPDATE reservations SET status='cancelled' WHERE inquiry_line_id=$1",
      [valid.id],
    );
    const tree = {
      kind: "tree",
      inquiry_line_id: valid.id,
      unit_price_cents: 20000,
      unit_cost_cents: 12000,
      tax_bps: 0,
      cost_basis: "批次成本快照",
    };
    const payload = {
      valid_until: dates.future,
      terms: "内部付款条款",
      service_scope: "苗木交付",
      term_days: 70,
      lines: [tree],
    };
    const v1 = await quotes.createQuote(salesperson, project.id, payload);
    assert.deepEqual(v1.exceptions, ["term"]);
    await quotes.submit(salesperson, v1.id);
    await assert.rejects(quotes.publish(salesperson, v1.id), /审批/);
    await quotes.approve(boss, v1.id, { approve: true, note: "审批私密内容" });
    await quotes.publish(salesperson, v1.id);
    const v2 = await quotes.createQuote(salesperson, project.id, {
      ...payload,
      term_days: 0,
      lines: [{ ...tree, unit_price_cents: 23000, unit_cost_cents: 15500 }],
    });
    await quotes.submit(salesperson, v2.id);
    await quotes.publish(salesperson, v2.id);
    assert.equal(
      (await quotes.quotation(salesperson, v1.id)).estimated_cost_cents,
      "600000",
    );
    const print = await quotes.print(salesperson, v1.id);
    assert.match(print, /10000\.00/);
    assert.match(print, /50 株/);
    assert.doesNotMatch(print, /批次成本快照|审批私密内容|cost|approval|毛利/);
    await assert.rejects(quotes.print(outsider, v1.id), /无可打印/);
    const order = await one(
      `INSERT INTO orders(code,project_id,quote_id,customer_confirmation,contract_ref,delivery_date,created_by) VALUES('O1',$1,$2,'客户确认','合同01',$3,$4) RETURNING id`,
      [project.id, v1.id, dates.future, salesperson.user.id],
    );
    const line = await one(
      `INSERT INTO order_lines(order_id,quote_line_id,quantity,unit_price_cents,tax_bps) SELECT $1,id,50,20000,0 FROM quote_lines WHERE quote_id=$2 RETURNING id`,
      [order.id, v1.id],
    );
    for (const [n, batchId] of [
      [20, a],
      [30, b],
    ]) {
      const alloc = await one(
        "INSERT INTO allocations(order_line_id,batch_id,quantity,shipped,unit_cost_cents,cost_confirmed) VALUES($1,$2,$3,$3,$4,$5) RETURNING id",
        [line.id, batchId, n, batchId === a ? 0 : 20000, batchId !== a],
      );
      const ship = await one(
        "INSERT INTO shipments(order_id,code,vehicle,ship_date,documents,created_by) VALUES($1,$2,'车',$3,'送货单',$4) RETURNING id",
        [order.id, "S" + n, dates.today, salesperson.user.id],
      );
      await db.query(
        "INSERT INTO shipment_lines(shipment_id,allocation_id,quantity,received,accepted) VALUES($1,$2,$3,$3,$3)",
        [ship.id, alloc.id, n],
      );
    }
    const fulfilled = await inquiries.match(salesperson, valid.id);
    assert.deepEqual(
      [
        fulfilled.remaining_quantity,
        fulfilled.allocated_quantity,
        fulfilled.gap,
      ],
      [0, 50, 0],
    );
    async function node(name: string, value: number, due: string) {
      return (
        await one(
          `INSERT INTO milestones(order_id,name,amount_cents,due_date,trigger_condition,triggered_at) VALUES($1,$2,$3,$4,'contract',now()) RETURNING id`,
          [order.id, name, value, due],
        )
      ).id;
    }
    const node1 = await node("验收", 600000, dates.yesterday),
      node2 = await node("尾款", 400000, dates.future);
    await finance.invoice(accountant, node1, {
      number: "INV1",
      issued_on: dates.today,
      amount_cents: 600000,
    });
    let detail = await finance.detail(accountant, order.id);
    assert.equal(detail.nodes[0].balance_cents, "600000");
    assert.equal(detail.nodes[0].overdue, true);
    assert.equal(detail.nodes[1].due_soon, true);
    const receipt = await payments.payment(accountant, {
      customer_id: customer.id,
      reference: "TX1",
      received_on: dates.today,
      amount_cents: 700000,
    });
    const allocation = {
      lines: [
        { milestone_id: node1, amount_cents: 500000 },
        { milestone_id: node2, amount_cents: 150000 },
      ],
    };
    const requestKey = randomUUID();
    const result = await payments.allocate(
      accountant,
      receipt.id,
      allocation,
      requestKey,
    );
    const retry = await payments.allocate(
      accountant,
      receipt.id,
      allocation,
      requestKey,
    );
    assert.deepEqual(
      retry.entries.map((e) => e.id),
      result.entries.map((e) => e.id),
    );
    await assert.rejects(
      payments.allocate(
        accountant,
        receipt.id,
        { lines: [{ milestone_id: node1, amount_cents: 1000 }] },
        requestKey,
      ),
      /提交内容不同/,
    );
    assert.equal(result.unallocated_cents, 50000);
    const deposit = async (ref: string) =>
      (
        await payments.payment(accountant, {
          customer_id: customer.id,
          reference: ref,
          received_on: dates.today,
          amount_cents: 100000,
        })
      ).id;
    const p1 = await deposit("TX2"),
      p2 = await deposit("TX3");
    const attempts = await Promise.allSettled(
      [p1, p2].map((key) =>
        payments.allocate(accountant, key, {
          lines: [{ milestone_id: node1, amount_cents: 100000 }],
        }),
      ),
    );
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
    const winner = attempts.find((a) => a.status === "fulfilled");
    assert.ok(winner?.status === "fulfilled");
    const reversal = await payments.reverse(
      accountant,
      winner.value.entries[0].id,
      { reason: "错误匹配" },
    );
    assert.equal(reversal.amount_cents, "-100000");
    await assert.rejects(
      payments.reverse(accountant, winner.value.entries[0].id, {
        reason: "重复冲销",
      }),
      /已被冲销/,
    );
    detail = await finance.detail(accountant, order.id);
    assert.equal(detail.allocations.length, 4);
    assert.equal(detail.nodes[0].balance_cents, "100000");
    assert.equal(detail.current_profit_cents, null);
    assert.equal(detail.pending_stock_batches, 1);
    for (const [category, gross] of [
      ["digging", 50000],
      ["transport", 80000],
    ])
      await costs.cost(accountant, order.id, {
        category,
        gross_cents: gross,
        tax_bps: 0,
        deductible_cents: 0,
        reference: "费用凭证",
        reason: "直接费用",
      });
    await assert.rejects(
      costs.settle(accountant, order.id, {
        net_revenue_cents: 1000000,
        customer_confirmation: "签字",
        cost_confirmation: "直接成本",
      }),
      /批次成本尚未确认/,
    );
    // A documented zero-cost lot may settle. An unconfirmed placeholder previously had the same numeric amount.
    await db.query(
      "UPDATE allocations SET cost_confirmed=true WHERE order_line_id=$1 AND batch_id=$2",
      [line.id, a],
    );
    const settled = await costs.settle(accountant, order.id, {
      net_revenue_cents: 1000000,
      customer_confirmation: "双方签字结算单",
      cost_confirmation: "财务确认全部直接成本",
    });
    assert.equal(settled.settled_profit_cents, 270000);
    const overview = await finance.overview(accountant);
    assert.equal(overview.orders[0].overdue_cents, "100000");
    assert.equal(overview.orders[0].settled_profit_cents, "270000");
    assert.equal(overview.orders[0].estimated_profit_cents, "400000");
    assert.equal(overview.orders[0].current_profit_cents, "270000");
    const second = await one(
      `INSERT INTO orders(code,project_id,quote_id,customer_confirmation,contract_ref,delivery_date,created_by)
      VALUES('O2',$1,$2,'客户确认','合同02',$3,$4) RETURNING id`,
      [project.id, v2.id, dates.future, salesperson.user.id],
    );
    const secondNode = await one(
      `INSERT INTO milestones(order_id,name,amount_cents,due_date,trigger_condition,triggered_at)
      VALUES($1,'预付',200000,$2,'contract',now()) RETURNING id`,
      [second.id, dates.today],
    );
    const split = await payments.allocate(accountant, receipt.id, {
      lines: [
        { milestone_id: node2, amount_cents: 10000 },
        { milestone_id: secondNode.id, amount_cents: 40000 },
      ],
    });
    assert.equal(split.unallocated_cents, 0);
    assert.equal(
      (await finance.detail(accountant, second.id)).nodes[0].balance_cents,
      "160000",
    );
    assert.equal(
      (await finance.detail(accountant, order.id)).settled_profit_cents,
      "270000",
    );
    const foreignCustomer = await parties.addCustomer(outsider, {
      name: "另一付款人",
    });
    const foreignReceipt = await payments.payment(accountant, {
      customer_id: foreignCustomer.id,
      reference: "TXOTHER",
      received_on: dates.today,
      amount_cents: 10000,
    });
    await assert.rejects(
      payments.allocate(accountant, foreignReceipt.id, {
        lines: [{ milestone_id: node2, amount_cents: 10000 }],
      }),
      /到账客户/,
    );
  },
);
