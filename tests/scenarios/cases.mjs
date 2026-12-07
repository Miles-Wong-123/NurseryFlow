import assert from "node:assert/strict";
import {
  budget,
  cents,
  createDemand,
  createProject,
  matches,
} from "./fixtures.mjs";
import { contractor } from "./contractor.mjs";

function allocations(rows) {
  return rows
    .map(({ code, quantity }) => ({ batchId: code, quantity }))
    .sort((a, b) => a.batchId.localeCompare(b.batchId));
}
async function oneLine(api, scenario) {
  const project = await createProject(api, scenario);
  return createDemand(api, project, scenario.items[0], scenario.inquiry);
}

// The source gives ex-tax prices but no rate. These draft cases explicitly
// use an illustrative 9% rate as the additional input to the gross-price API.
const illustrativeTaxBps = 900;
function draftTreeLine(line, quantity, exTaxPrice, batch) {
  return {
    kind: "tree",
    inquiry_line_id: line.id,
    quantity,
    unit_price_cents: Math.round(
      (cents(exTaxPrice) * (10000 + illustrativeTaxBps)) / 10000,
    ),
    tax_bps: illustrativeTaxBps,
    unit_cost_cents: Number(batch.unit_cost_cents),
    cost_basis: "模拟期初批次苗木成本",
  };
}

async function government({ api, scenario }) {
  const { expected, pricing } = scenario;
  const line = await oneLine(api, scenario);
  const supply = await matches(api, line);
  assert.deepEqual(
    supply.candidates.map((r) => [r.code, r.available]),
    expected.preliminaryMatches.map((r) => [r.batchId, r.quantity]),
  );
  assert.equal(supply.gap, expected.shortage);
  const excluded = supply.alternatives.find(
    (r) => r.code === expected.excluded[0].batchId,
  );
  assert.equal(excluded.available, expected.excluded[0].available);
  assert.match(excluded.exclusion_reasons.join(" "), /株高/);
  assert.match(excluded.exclusion_reasons.join(" "), /土球/);
  const candidate = supply.candidates[0];
  assert.equal(
    Number(candidate.min_root_ball_cm),
    scenario.items[0].minRootBallCm,
  );
  assert.ok(
    Number(candidate.planned_root_ball_cm) >=
      Number(candidate.min_root_ball_cm),
  );
  const limits = await budget(api, line, {
    sale_unit_cents: cents(pricing.nurseryUnitPriceExTax),
    delivered_cap_unit_cents: cents(pricing.deliveredUnitCapInclTax),
  });
  assert.equal(limits.order_cap_cents, cents(expected.orderCapInclTax));
  assert.equal(limits.cap_status, "exceeds_lower_bound");
  const quote = await api.post(
    "/sales/projects/" + line.project_id + "/quotes",
    {
      valid_until: line.delivery_date,
      terms: "按现场验收合格数量结算",
      service_scope: "自有苗初步预算，含起挖装车，运输另计",
      term_days: 0,
      lines: [
        draftTreeLine(
          line,
          limits.own_quantity,
          pricing.nurseryUnitPriceExTax,
          candidate,
        ),
      ],
    },
  );
  const submitted = await api.post("/sales/quotes/" + quote.id + "/submit");
  assert.equal(submitted.status, "pending");
  await assert.rejects(
    api.post("/sales/quotes/" + quote.id + "/publish"),
    /409 .*审批/,
  );
  const saved = await api.get("/sales/quotes/" + quote.id);
  assert.equal(saved.status, "pending");
  assert.equal(saved.lines[0].quantity, limits.own_quantity);
  assert.ok(saved.exceptions.includes("delivered_cap"));
  return {
    allocations: allocations(limits.allocations),
    gap: supply.gap,
    orderCapInclTaxCents: limits.order_cap_cents,
    capStatus: limits.cap_status,
    formalQuote: {
      quantity: saved.lines[0].quantity,
      unitPriceInclTaxCents: Number(saved.lines[0].unit_price_cents),
      illustrativeTaxBps: saved.lines[0].tax_bps,
      status: saved.status,
      exceptions: saved.exceptions,
    },
    excludedBatch: excluded.code,
    exclusionReasons: excluded.exclusion_reasons,
    dispatchRootBallMinimumCm: Number(candidate.min_root_ball_cm),
  };
}

async function enterprise({ api, scenario }) {
  const { expected, pricing } = scenario;
  const line = await oneLine(api, scenario);
  const plans = await budget(api, line, {
    sale_unit_cents: cents(pricing.saleUnitPriceExTax),
    dig_load_unit_cents: cents(pricing.ownDiggingAndLoadingCostExTaxPerTree),
    own_freight_revenue_cents: cents(pricing.ownOnlyOutboundFreightExTax),
    own_freight_cost_cents: cents(pricing.ownOnlyOutboundFreightExTax),
    full_freight_revenue_cents: cents(pricing.fullSupplyOutboundFreightExTax),
    full_freight_cost_cents: cents(pricing.fullSupplyOutboundFreightExTax),
    outside_quantity: pricing.outsideOffer.quantity,
    outside_unit_cents: cents(
      pricing.outsideOffer.unitCostExTaxDeliveredToNursery,
    ),
    outside_confirmed: pricing.outsideOffer.qualityAndDeliveryConfirmed,
  });
  assert.equal(plans.own_quantity, expected.ownQuantity);
  assert.equal(plans.gap, expected.shortage);
  assert.deepEqual(allocations(plans.allocations), expected.allocations);
  assert.equal(plans.own.revenue_cents, cents(expected.ownOnlyQuoteExTax));
  assert.equal(
    plans.own.profit_cents,
    cents(expected.ownOnlyEstimatedGrossProfitExTax),
  );
  assert.equal(plans.full.quantity, scenario.items[0].quantity);
  assert.equal(
    plans.full.revenue_cents,
    cents(expected.fullSupplyEstimateExTax),
  );
  assert.equal(
    plans.full.profit_cents,
    cents(expected.fullSupplyEstimatedGrossProfitExTax),
  );
  assert.equal(
    plans.profit_difference_cents,
    cents(expected.fullSupplyProfitDifferenceExTax),
  );
  assert.equal(
    plans.full_conditional,
    expected.fullSupplyConditionalOnSupplier,
  );
  return {
    allocations: allocations(plans.allocations),
    gap: plans.gap,
    own: plans.own,
    full: plans.full,
    conditional: plans.full_conditional,
    profitDifferenceCents: plans.profit_difference_cents,
  };
}

async function property({ api, scenario }) {
  const { expected, pricing } = scenario;
  const line = await oneLine(api, scenario);
  const supply = await matches(api, line);
  assert.equal(supply.gap, expected.shortage);
  const [batch] = supply.candidates;
  const detail = await api.get("/inventory/batches/" + batch.batch_id);
  const [measurement] = detail.measurements;
  assert.equal(batch.photo_id, measurement.photo_id);
  assert.equal(measurement.photo_taken_on, measurement.measured_on);
  const batchPhotos = await api.get(
    "/attachments/batch-photo/" + batch.batch_id,
  );
  const measuredPhotos = await api.get(
    "/attachments/measurement-photo/" + measurement.id,
  );
  assert.ok(batchPhotos.some((p) => p.id === batch.photo_id));
  assert.ok(measuredPhotos.length > 0);
  await api.checkPhoto(batch.photo_id);
  await api.checkPhoto(measuredPhotos[0].id);
  const summary = await budget(api, line, {
    sale_unit_cents: cents(pricing.saleUnitPriceExTax),
    own_freight_revenue_cents:
      cents(pricing.freightExTaxPerTruck) * pricing.truckCount,
  });
  assert.deepEqual(allocations(summary.allocations), expected.allocations);
  assert.equal(summary.own.plants_cents, cents(expected.plantsSubtotalExTax));
  assert.equal(summary.own.freight_revenue_cents, cents(expected.freightExTax));
  assert.equal(summary.own.revenue_cents, cents(expected.quoteExTax));
  assert.equal(
    summary.own.delivered_unit_cents,
    cents(expected.deliveredUnitPriceExTax),
  );
  return {
    allocations: allocations(summary.allocations),
    photoBatch: batch.code,
    photoTakenOn: measurement.photo_taken_on,
    photoFiles: [
      batchPhotos.find((p) => p.id === batch.photo_id).filename,
      measuredPhotos[0].filename,
    ],
    plantsCents: summary.own.plants_cents,
    freightCents: summary.own.freight_revenue_cents,
    quoteExTaxCents: summary.own.revenue_cents,
    deliveredUnitExTaxCents: summary.own.delivered_unit_cents,
  };
}

async function peer({ api, advance, scenario }) {
  const {
    expected,
    pricing,
    items: [item],
    events: [a, b, release],
  } = scenario;
  await advance(a.timestamp);
  const projectA = await createProject(api, scenario, a.customer);
  const first = await createDemand(
    api,
    projectA,
    { ...item, quantity: a.quantity, deliveryBy: a.expiresAt.slice(0, 10) },
    a.inquiry,
  );
  const before = await matches(api, first);
  const free = (rows) => rows.reduce((n, r) => n + r.available, 0);
  assert.equal(free(before.candidates), expected.initialAvailable);
  const batch = before.candidates.find((r) => r.code === a.reserveFromBatch);
  const reserved = await api.post("/orders/reservations", {
    inquiryLineId: first.id,
    batchId: batch.batch_id,
    quantity: a.quantity,
    expiresAt: a.expiresAt,
  });
  assert.equal(reserved.quantity, expected.firstReservation);
  assert.equal(Date.parse(reserved.expires_at), Date.parse(a.expiresAt));
  const inputs = {
    sale_unit_cents: cents(pricing.saleUnitPriceExTax),
    own_freight_revenue_cents: cents(pricing.sellerFreight),
    own_freight_cost_cents: cents(pricing.sellerFreight),
  };
  const firstPlan = await budget(api, first, inputs);
  assert.equal(firstPlan.reserved_quantity, expected.firstReservation);
  assert.equal(firstPlan.own.revenue_cents, cents(expected.firstQuoteExTax));
  await advance(b.timestamp);
  const projectB = await createProject(api, scenario, b.customer);
  assert.notEqual(projectA.customer_id, projectB.customer_id);
  const second = await createDemand(
    api,
    projectB,
    { ...item, quantity: b.quantity, deliveryBy: b.requestedPickupOn },
    b.inquiry,
  );
  const secondPlan = await budget(api, second, inputs);
  assert.equal(secondPlan.requested_quantity, b.quantity);
  assert.deepEqual(
    allocations(secondPlan.allocations),
    expected.secondAvailableByBatch,
  );
  assert.equal(secondPlan.own_quantity, expected.secondAvailable);
  assert.equal(secondPlan.gap, expected.secondShortage);
  assert.equal(
    secondPlan.own.revenue_cents,
    cents(expected.secondPartialQuoteExTax),
  );
  assert.equal(secondPlan.reserved_quantity, 0);
  assert.equal(secondPlan.allocated_quantity, 0);
  const projectPath = "/sales/projects/" + projectB.id;
  const quoteBody = {
    valid_until: b.requestedPickupOn,
    terms: "现货部分自提",
    service_scope: "起挖装车，买方自提",
    term_days: 0,
    lines: [
      draftTreeLine(
        second,
        secondPlan.own_quantity,
        pricing.saleUnitPriceExTax,
        batch,
      ),
    ],
  };
  const partialQuote = await api.post(projectPath + "/quotes", quoteBody);
  const draft = await api.get("/sales/quotes/" + partialQuote.id);
  assert.equal(draft.status, "draft");
  assert.equal(draft.lines.length, 1);
  assert.equal(draft.lines[0].quantity, expected.secondAvailable);
  assert.equal(
    Number(draft.net_cents),
    cents(expected.secondPartialQuoteExTax),
  );
  await assert.rejects(
    api.post(projectPath + "/quotes", {
      ...quoteBody,
      lines: [{ ...quoteBody.lines[0], quantity: b.quantity + 1 }],
    }),
    /400 .*本次报价株数/,
  );
  assert.deepEqual(
    (await api.get(projectPath)).quotes.map((q) => [q.id, q.version]),
    [[draft.id, draft.version]],
  );
  assert.equal((await api.get(projectPath)).lines[0].quantity, b.quantity);
  await advance(new Date(Date.parse(release.timestamp) - 1000).toISOString());
  assert.equal((await api.post("/orders/reservations/cleanup")).released, 0);
  assert.equal(
    free((await matches(api, second)).candidates),
    expected.secondAvailable,
  );
  await advance(release.timestamp);
  await api.post("/orders/reservations/cleanup");
  assert.equal((await api.post("/orders/reservations/cleanup")).released, 0);
  const held = (await api.get("/orders/reservations")).find(
    (r) => r.id === reserved.id,
  );
  assert.equal(held.status, "expired");
  const history = await api.get("/inventory/batches/" + batch.batch_id);
  assert.equal(
    history.ledger.filter(
      (l) => l.action === "expire" && l.reference_id === reserved.id,
    ).length,
    1,
  );
  const after = await matches(api, second);
  assert.equal(
    free(after.candidates),
    expected.availableAfterConditionalRelease,
  );
  assert.equal(after.reserved_quantity, 0);
  assert.equal(after.allocated_quantity, 0);
  for (const [project, event] of [
    [projectA, a],
    [projectB, b],
  ]) {
    const saved = await api.get("/sales/projects/" + project.id);
    assert.equal(saved.customer_name, event.customer);
    assert.equal(saved.lines[0].quantity, event.quantity);
    assert.equal(saved.lines[0].raw_text, event.inquiry);
  }
  return {
    firstHeld: reserved.quantity,
    firstQuoteExTaxCents: firstPlan.own.revenue_cents,
    secondRequested: secondPlan.requested_quantity,
    secondAvailableByBatch: allocations(secondPlan.allocations),
    secondShortage: secondPlan.gap,
    secondPartialExTaxCents: secondPlan.own.revenue_cents,
    partialQuote: {
      status: draft.status,
      quantity: draft.lines[0].quantity,
      unitPriceInclTaxCents: Number(draft.lines[0].unit_price_cents),
      illustrativeTaxBps: draft.lines[0].tax_bps,
      netCents: Number(draft.net_cents),
    },
    expiresAt: held.expires_at,
    statusAfterDeadline: held.status,
    availableAfterRelease: free(after.candidates),
  };
}

export const cases = {
  "01-government": government,
  "02-enterprise": enterprise,
  "03-property": property,
  "04-contractor": contractor,
  "05-peer": peer,
};
