import assert from "node:assert/strict";
import { cents, createProject, createDemand, matches } from "./fixtures.mjs";

export async function contractor({ api, advance, scenario }) {
  const project = await createProject(api, scenario);
  const { expected, items, terms } = scenario;
  const lines = [],
    selected = [];
  let exclusions;
  for (const item of items) {
    const line = await createDemand(api, project, item, scenario.inquiry);
    const supply = await matches(api, line);
    assert.equal(supply.gap, expected.shortage);
    assert.equal(supply.candidates.length, 1, item.species);
    const [batch] = supply.candidates;
    if (item.shipmentNumber === 2) {
      const b07 = supply.alternatives.find((a) => a.code === "B07");
      assert.match(b07.exclusion_reasons.join(" "), /冠幅/);
      exclusions = b07.exclusion_reasons;
    }
    selected.push(batch);
    lines.push({
      kind: "tree",
      inquiry_line_id: line.id,
      unit_price_cents: cents(item.deliveredUnitPriceInclTax),
      // The source specifies only gross prices. A synthetic tax input exercises the
      // gross-price route; the test makes no assertion about actual tax or net profit.
      tax_bps: 900,
      unit_cost_cents: Number(batch.unit_cost_cents),
      cost_basis: "模拟批次苗木成本（不含其他费用）",
    });
  }
  const delivery = items.at(-1).deliveryOn;
  const quote = await api.post("/sales/projects/" + project.id + "/quotes", {
    valid_until: delivery,
    terms: "两批分别签收",
    service_scope:
      terms.priceIncludes.join("、") + "；栽植由" + terms.plantingBy + "负责",
    term_days: 0,
    lines,
  });
  const snapshot = await api.get("/sales/quotes/" + quote.id);
  assert.equal(Number(snapshot.total_cents), cents(expected.quoteInclTax));
  assert.equal(snapshot.lines.length, items.length);
  for (const [index, row] of snapshot.lines.entries()) {
    const item = items[index];
    assert.equal(row.description, item.species);
    assert.equal(row.spec.delivery_date, item.deliveryOn);
    assert.equal(Number(row.spec.min_crown_m), item.minCrownM);
    assert.equal(Number(row.quantity), item.quantity);
    assert.equal(
      Number(row.total_cents),
      cents(expected.allocations[index].subtotalInclTax),
    );
  }
  await api.post("/sales/quotes/" + quote.id + "/submit");
  await api.post("/sales/quotes/" + quote.id + "/publish");
  const order = await api.post("/orders", {
    quoteId: quote.id,
    customerConfirmation: "模拟客户确认分批供货",
    contractRef: "模拟公园改造确认单",
    deliveryDate: delivery,
    allocations: snapshot.lines.map((row, index) => ({
      quoteLineId: row.id,
      batchId: selected[index].batch_id,
      quantity: row.quantity,
    })),
    milestones: [
      {
        name: "到场验收",
        amountCents: Number(snapshot.total_cents),
        dueDate: delivery,
        triggerCondition: "acceptance",
      },
    ],
  });
  const detail = await api.get("/orders/" + order.id);
  const legs = [];
  for (const [index, item] of items.entries()) {
    const line = detail.lines.find(
      (l) => l.quote_line_id === snapshot.lines[index].id,
    );
    const allocated = detail.allocations.find(
      (a) => a.order_line_id === line.id,
    );
    assert.equal(line.planned_arrival_on, item.deliveryOn);
    assert.equal(allocated.batch_code, expected.allocations[index].batchId);
    assert.equal(allocated.quantity, expected.allocations[index].quantity);
    await advance(item.deliveryOn + "T10:00:00+08:00");
    const overview = await api.get("/workbench/overview");
    assert.equal(
      overview.metrics.find((m) => m.label === "本周交付订单").value,
      1,
    );
    const week = overview.tasks.find(
      (t) => t.id === order.id && t.title === order.code,
    );
    assert.equal(week.detail, project.name + " · " + item.deliveryOn);
    const detailsPath = "/fulfillment/orders/" + order.id;
    const plan = await api.get(detailsPath);
    assert.equal(
      plan.allocations.find((a) => a.id === allocated.id).planned_arrival_on,
      item.deliveryOn,
    );
    const ship = await api.post("/fulfillment/shipments", {
      orderId: order.id,
      version: plan.order.version,
      vehicle: "模拟第" + item.shipmentNumber + "车",
      shipDate: item.deliveryOn,
      documents: "项目要求的随车资料",
      lines: [{ allocationId: allocated.id, quantity: allocated.quantity }],
    });
    const shipped = await api.get(detailsPath);
    const shipment = shipped.shipments.find((s) => s.id === ship.id);
    const shipmentLine = shipped.lines.find((l) => l.shipment_id === ship.id);
    const proof = await api.upload(
      "acceptance-proof",
      shipmentLine.id,
      "第" + item.shipmentNumber + "车-模拟签收.png",
    );
    await api.post("/fulfillment/lines/" + shipmentLine.id + "/receive", {
      version: shipped.order.version,
      quantity: shipmentLine.quantity,
      date: item.deliveryOn,
      person: "模拟工地收货员",
      proofId: proof.id,
    });
    const signed = (await api.get(detailsPath)).lines.find(
      (l) => l.id === shipmentLine.id,
    );
    assert.equal(signed.received, expected.allocations[index].quantity);
    assert.equal(signed.received_on, item.deliveryOn);
    assert.equal(signed.receipt_proof, proof.id);
    legs.push({
      species: line.description,
      batch: allocated.batch_code,
      quantity: allocated.quantity,
      subtotalInclTaxCents: Number(snapshot.lines[index].total_cents),
      plannedArrival: line.planned_arrival_on,
      shipDate: shipment.ship_date,
      receivedOn: signed.received_on,
      receiptId: signed.receipt_proof,
    });
  }
  assert.equal(new Set(legs.map((l) => l.receiptId)).size, 2);
  return {
    quoteInclTaxCents: Number(snapshot.total_cents),
    illustrativeTaxBps: snapshot.lines[0].tax_bps,
    b07Exclusion: exclusions,
    legs,
  };
}
