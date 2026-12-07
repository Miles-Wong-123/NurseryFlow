import { test, expect, Browser } from "@playwright/test";
import { verifyMobileInventory } from "./mobile-inventory";
import { randomUUID, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const origin = process.env.TEST_ORIGIN ?? "http://127.0.0.1:8087";
const initial = process.env.TEST_INITIAL_PASSWORD;
const date = (offset = 0) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() + offset * 86400000));

async function login(browser: Browser, role: string, path: string = "/") {
  if (!initial) throw new Error("使用 scripts/test-e2e 创建独立测试环境");
  const context = await browser.newContext({
    baseURL: origin,
    viewport:
      role === "nursery"
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(path);
  await page.getByLabel("账号", { exact: true }).fill(role);
  await page.getByLabel("密码", { exact: true }).fill(initial);
  await page.getByLabel("密码", { exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "设置新密码" })).toBeVisible();
  const changed = randomBytes(16).toString("hex");
  await page.getByLabel("当前临时密码", { exact: true }).fill(initial);
  await page.getByLabel("新密码", { exact: true }).fill(changed);
  await page.getByLabel("确认新密码", { exact: true }).fill(changed);
  await page.getByRole("button", { name: "保存并进入工作台" }).click();
  await expect(page.locator(".topbar")).toBeVisible();
  const me = await (await context.request.get("/api/v1/auth/me")).json();
  return {
    page,
    request: context.request,
    csrf: me.csrfToken as string,
    context,
  };
}
type Actor = Awaited<ReturnType<typeof login>>;
async function call(
  actor: Actor,
  path: string,
  body?: object,
  method?: string,
  key = randomUUID(),
) {
  const response = await actor.request.fetch("/api/v1" + path, {
    method: method ?? (body ? "POST" : "GET"),
    data: body,
    headers: { "x-csrf-token": actor.csrf, origin, "idempotency-key": key },
  });
  const result = await response.text();
  expect(response.ok(), path + " " + result).toBeTruthy();
  return JSON.parse(result);
}
async function document(actor: Actor, line: string) {
  // A synthetic signed delivery note; no customer file is used in this suite.
  const response = await actor.request.post(
    "/api/v1/attachments/acceptance-proof/" + line,
    {
      headers: { origin, "x-csrf-token": actor.csrf },
      multipart: {
        file: {
          name: "验收凭证.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVR4nGNwzU3AgxhGpXOxBAsAyEJrCWpFiFkAAAAASUVORK5CYII=",
            "base64",
          ),
        },
      },
    },
  );
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).id;
}
test("五岗真实登录、分车交付、单笔到账跨节点、订单毛利与地块追溯", async ({
  browser,
}, info) => {
  const admin = await login(browser, "admin", "/accounts");
  await expect(admin.page.getByText("销售专员").first()).toBeVisible();
  await admin.page.reload();
  await expect(admin.page.locator(".topbar")).toBeVisible();
  const sales = await login(browser, "sales", "/sales");
  const boss = await login(browser, "boss");
  const nursery = await login(browser, "nursery", "/inventory");
  const finance = await login(browser, "finance", "/finance");
  const project = (await call(sales, "/sales/projects")).find(
    (p: any) => p.code === "P-DEMO",
  );
  await sales.page
    .getByRole("link", { name: /滨河园区春季补植/ })
    .first()
    .click();
  await expect(
    sales.page.getByRole("heading", { name: project.name }),
  ).toBeVisible();
  await sales.page.getByRole("tab", { name: "报前测算" }).click();
  await sales.page.getByRole("button", { name: "填写预算参数" }).click();
  await sales.page.getByLabel("除税苗木售价（元/株，含起挖装车）").fill("680");
  await sales.page.getByLabel("自供方案 · 对客运费（除税元）").fill("0");
  await sales.page.getByLabel("采购限价（含税到场元/株）").fill("470");
  await sales.page.getByRole("button", { name: "保存并计算" }).click();
  await expect(
    sales.page.getByText(/除税出圃苗价已高于含税到场上限/),
  ).toBeVisible();
  await expect(
    sales.page.getByRole("row").filter({ hasText: "除税预算合计" }),
  ).toContainText("13,600.00");
  await expect(
    sales.page.getByRole("row").filter({ hasText: "预计毛利" }),
  ).toContainText("待确认");
  await sales.page.getByRole("tab", { name: "报价版本" }).click();
  await sales.page.getByRole("button", { name: "新建报价" }).click();
  const editor = sales.page.getByRole("dialog");
  await editor.getByLabel("报价有效期").fill(date(21));
  await editor.getByLabel("付款及交付条款").fill("模拟现货自提");
  await editor.getByLabel("服务范围").fill("含起挖装车");
  await editor.getByLabel("本次报价株数").fill("15");
  await editor.getByLabel("含税单价（元）").fill("600");
  await editor.getByLabel("预计单位直接成本（元）").fill("300");
  await editor.getByLabel("成本依据").fill("模拟批次成本");
  await editor.getByRole("button", { name: "保存" }).click();
  await expect(editor).toBeHidden();
  await sales.page.getByRole("button", { name: "查看" }).click();
  const snapshot = sales.page.getByRole("dialog");
  await expect(
    snapshot.getByRole("cell", { name: "15", exact: true }),
  ).toBeVisible();
  await expect(
    snapshot.getByRole("cell", { name: "¥470.00", exact: true }),
  ).toBeVisible();
  await snapshot.getByRole("button", { name: "复制为新版本" }).click();
  await expect(sales.page.getByLabel("本次报价株数")).toHaveValue("15");
  await sales.page
    .getByRole("dialog")
    .getByRole("button", { name: "取消" })
    .click();
  const template = await (
    await sales.request.get("/api/v1/sales/inquiry-template")
  ).text();
  const header = template.trim().split("\n")[0];
  const sample = [
    "朴树",
    "胸径",
    "12",
    "13",
    "cm",
    "完整树冠".repeat(14),
    "20",
    "株",
    date(14),
  ].join(",");
  const csv = [header, ...Array(800).fill(sample)].join("\n");
  expect(Buffer.byteLength(csv)).toBeGreaterThan(102400);
  expect(
    await call(sales, "/sales/projects/" + project.id + "/csv-preview", {
      csv,
    }),
  ).toHaveLength(800);
  const options = await call(sales, "/orders/options");
  const demand = options.inquiries.find(
    (i: any) => i.project_id === project.id,
  );
  const batch = (await call(sales, "/inventory/batches")).find(
    (b: any) => b.code === "PC-DEMO-01",
  );
  expect([batch.on_hand, batch.available]).toEqual([120, 45]);
  const terms = {
    valid_until: date(21),
    terms: "合同预付，验收后支付尾款",
    service_scope: "自有苗圃供苗",
    term_days: 40,
    lines: [
      {
        kind: "tree",
        inquiry_line_id: demand.id,
        unit_price_cents: 50000,
        tax_bps: 0,
        unit_cost_cents: 30000,
        cost_basis: "批次成本",
      },
    ],
  };
  const quotation = await call(
    sales,
    "/sales/projects/" + project.id + "/quotes",
    terms,
  );
  await call(sales, "/sales/quotes/" + quotation.id + "/submit", {});
  await call(boss, "/sales/quotes/" + quotation.id + "/approval", {
    approve: true,
    note: "确认项目账期",
  });
  await call(sales, "/sales/quotes/" + quotation.id + "/publish", {});
  const printed = await sales.request.get(
    "/api/v1/sales/quotes/" + quotation.id + "/print",
  );
  expect(printed.ok()).toBeTruthy();
  expect(await printed.text()).not.toMatch(/预计毛利|直接成本|审批意见/);
  const line = (await call(sales, "/sales/quotes/" + quotation.id)).lines[0];
  const hold = await call(sales, "/orders/reservations", {
    inquiryLineId: demand.id,
    batchId: batch.id,
    quantity: 20,
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  });
  const order = await call(sales, "/orders", {
    quoteId: quotation.id,
    customerConfirmation: "客户已确认版本",
    contractRef: "TEST-001",
    deliveryDate: date(1),
    allocations: [
      {
        quoteLineId: line.id,
        batchId: batch.id,
        quantity: 20,
        reservationId: hold.id,
      },
    ],
    milestones: [
      {
        name: "预付款",
        dueDate: date(),
        amountCents: 500000,
        triggerCondition: "contract",
      },
      {
        name: "验收款",
        dueDate: date(-1),
        amountCents: 500000,
        triggerCondition: "acceptance",
      },
    ],
  });
  const base = "/fulfillment/orders/" + order.id;
  await nursery.page.goto("/fulfillment/" + order.id);
  await expect(
    nursery.page.getByText(order.code, { exact: false }).first(),
  ).toBeVisible();
  const notes = [];
  for (const quantity of [12, 8]) {
    const detail = await call(nursery, base);
    const payload = {
      orderId: order.id,
      version: detail.order.version,
      shipDate: date(),
      vehicle: "测试车 " + quantity,
      documents: "检疫与挖装清单",
      lines: [{ allocationId: detail.allocations[0].id, quantity }],
    };
    const key = randomUUID();
    const shipment = await call(
      nursery,
      "/fulfillment/shipments",
      payload,
      undefined,
      key,
    );
    expect(
      (await call(nursery, "/fulfillment/shipments", payload, undefined, key))
        .id,
    ).toBe(shipment.id);
    const shipped = await call(nursery, base);
    const sent = shipped.lines.find((s: any) => s.shipment_id === shipment.id);
    const proofId = await document(nursery, sent.id);
    await call(nursery, "/fulfillment/lines/" + sent.id + "/receive", {
      version: shipped.order.version,
      quantity,
      date: date(),
      person: "现场签收人",
      proofId,
    });
    const received = await call(nursery, base);
    await call(nursery, "/fulfillment/lines/" + sent.id + "/accept", {
      version: received.order.version,
      quantity,
      date: date(),
      person: "项目验收人",
      proofId,
    });
    notes.push({ shipment: shipment.code, quantity, proofId });
  }
  const incoming = await call(finance, "/finance/payments", {
    customer_id: project.customer_id,
    reference: "流水-" + randomUUID(),
    received_on: date(),
    amount_cents: 700000,
  });
  const before = await call(finance, "/finance/orders/" + order.id);
  const due = before.nodes.sort((a: any, b: any) =>
    a.label === "预付款" ? -1 : b.label === "预付款" ? 1 : 0,
  );
  await call(finance, "/finance/payments/" + incoming.id + "/allocate", {
    lines: [
      { milestone_id: due[0].id, amount_cents: 500000 },
      { milestone_id: due[1].id, amount_cents: 150000 },
    ],
  });
  for (const [category, gross_cents] of [
    ["digging", 50000],
    ["transport", 80000],
  ] as const)
    await call(finance, "/finance/orders/" + order.id + "/costs", {
      category,
      gross_cents,
      tax_bps: 0,
      deductible_cents: 0,
      reference: "凭证-" + category,
      reason: "车次实付",
    });
  const settled = await call(
    finance,
    "/finance/orders/" + order.id + "/settle",
    {
      net_revenue_cents: 1000000,
      customer_confirmation: "验收确认",
      cost_confirmation: "全部费用已归集",
    },
  );
  const detail = await call(boss, "/orders/" + order.id),
    ledger = await call(boss, "/finance/orders/" + order.id);
  expect(detail.allocations[0].plot_name).toBe("东圃一号地");
  expect(Number(settled.settled_profit_cents)).toBe(270000);
  expect(
    ledger.nodes.reduce((s: number, n: any) => s + Number(n.balance_cents), 0),
  ).toBe(350000);
  await boss.page.goto("/finance/" + order.id);
  await expect(
    boss.page.getByRole("cell", { name: "¥3,500.00" }),
  ).toBeVisible();
  await boss.page.getByRole("tab", { name: "成本与毛利" }).click();
  await expect(boss.page.getByText(/2,700\.00|2700\.00/).first()).toBeVisible();
  const dashboard = await call(boss, "/workbench/overview");
  expect(dashboard.metrics.find((m: any) => m.label === "逾期应收").value).toBe(
    3500,
  );
  expect(
    dashboard.projects.find((p: any) => p.id === project.id).settledCents,
  ).toBe(270000);
  expect((await call(nursery, "/workbench/overview")).projects).toBeUndefined();
  const other = (await call(nursery, "/inventory/batches")).find(
    (b: any) => b.code === "PC-DEMO-03",
  );
  await verifyMobileInventory(nursery.page, other.id);
  const evidence = {
    project: project.code,
    quotation: quotation.code,
    order: order.code,
    plot: detail.allocations[0].plot_name,
    shipments: notes,
    receivedCents: 700000,
    allocatedCents: 650000,
    outstandingCents: 350000,
    profitCents: 270000,
  };
  await info.attach("订单验收记录", {
    body: JSON.stringify(evidence, null, 2),
    contentType: "application/json",
  });
  if (process.env.TEST_EVIDENCE_PATH)
    writeFileSync(
      process.env.TEST_EVIDENCE_PATH,
      JSON.stringify(evidence, null, 2),
    );
  for (const actor of [admin, sales, boss, nursery, finance])
    await actor.context.close();
});
