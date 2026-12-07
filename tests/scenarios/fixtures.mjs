import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

export const data = JSON.parse(
  readFileSync(
    new URL("../../docs/nursery-demo-scenarios.json", import.meta.url),
    "utf8",
  ),
);
export const cents = (yuan) => Math.round(yuan * 100);

// Synthetic attachment bytes exercise upload validation, custody and download.
const exampleImage = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVR4nGNwzU3AgxhGpXOxBAsAyEJrCWpFiFkAAAAASUVORK5CYII=",
  "base64",
);

export function apiClient(origin, password) {
  let cookie, csrf;
  async function request(method, path, body, binary = false) {
    const upload = body instanceof FormData;
    const response = await fetch(origin + "/api/v1" + path, {
      method,
      headers: {
        origin,
        "idempotency-key": randomUUID(),
        ...(cookie && { cookie, "x-csrf-token": csrf }),
        ...(body && !upload && { "content-type": "application/json" }),
      },
      body: upload ? body : JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        method +
          " " +
          path +
          " " +
          response.status +
          " " +
          (await response.text()),
      );
    if (binary) return Buffer.from(await response.arrayBuffer());
    const result = await response.json();
    if (response.headers.has("set-cookie")) {
      cookie = response.headers.get("set-cookie").split(";")[0];
      csrf = result.csrfToken;
    }
    return result;
  }
  return {
    login: () =>
      request("POST", "/auth/login", { username: "admin", password }),
    get: (path) => request("GET", path),
    post: (path, body = {}) => request("POST", path, body),
    patch: (path, body) => request("PATCH", path, body),
    put: (path, body) => request("PUT", path, body),
    async upload(kind, ownerId, filename) {
      const form = new FormData();
      form.append(
        "file",
        new Blob([exampleImage], { type: "image/png" }),
        filename,
      );
      return request("POST", "/attachments/" + kind + "/" + ownerId, form);
    },
    async checkPhoto(id) {
      assert.deepEqual(
        await request(
          "GET",
          "/attachments/" + id + "/download",
          undefined,
          true,
        ),
        exampleImage,
      );
    },
  };
}

export async function createProject(api, scenario, name = scenario.customer) {
  const customer = await api.post("/sales/customers", { name });
  return api.post("/sales/projects", {
    customer_id: customer.id,
    name: scenario.operation,
    source: scenario.customerGroup,
    delivery_location:
      scenario.terms?.deliveryAddressLabel ??
      (scenario.pricing?.buyerPickup ? "苗圃自提" : scenario.operation),
  });
}

export async function createDemand(api, project, item, rawText) {
  const fields = {
    species: item.species,
    measurement: "dbh",
    unit: "cm",
    min_size: item.dbhCm.min,
    max_size: item.dbhCm.max,
    min_crown_m: item.minCrownM,
    min_height_m: item.minHeightM,
    min_root_ball_cm: item.minRootBallCm,
    tree_shape: item.requireFullCrown ? "全冠" : "",
    quantity: item.quantity,
    quantity_unit: "株",
    delivery_date: item.deliveryOn ?? item.deliveryBy,
    raw_text: rawText,
  };
  const [line] = await api.post(
    "/sales/projects/" + project.id + "/inquiries",
    fields,
  );
  return api.patch("/sales/inquiries/" + line.id, {});
}

export async function startInventory(api, db, source = data) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.deepEqual(
    await api.get("/inventory/batches"),
    [],
    "场景需要独立的空库存",
  );
  const plot = await api.post("/inventory/plots", {
    name: source.nursery,
    location: "华东",
    manager: "模拟苗圃负责人",
  });
  const historical = await createProject(api, {
    customer: "期初预留客户",
    operation: "盘点日既有预留",
    customerGroup: "库存期初",
    terms: { deliveryAddressLabel: "苗圃" },
  });
  for (const row of source.inventory) {
    const batch = await api.post("/inventory/batches", {
      plotId: plot.id,
      species: row.species,
      source: "模拟盘点",
      plantedOn: source.inventoryAsOf,
      manager: "模拟苗圃负责人",
      readyDate: source.inventoryAsOf,
      onHand: row.inNursery,
      unitCostCents: cents(row.ownCostExTaxPerTree),
    });
    // Batch registration generates its own code. Give fixture records the labels on the original count sheet.
    await db.query("UPDATE batches SET code=$1 WHERE id=$2", [
      row.batchId,
      batch.id,
    ]);
    const photo = await api.upload(
      "batch-photo",
      batch.id,
      row.batchId + "-整株-模拟.png",
    );
    const measurement = await api.post(
      "/inventory/batches/" + batch.id + "/measurements",
      {
        version: 1,
        measuredOn: source.inventoryAsOf,
        observedQuantity: row.inNursery,
        qualified: row.inNursery,
        diameter: row.dbhCm.min,
        diameterMax: row.dbhCm.max,
        diameterBasis: "dbh",
        unit: "cm",
        treeShape: row.fullCrown ? "全冠" : "非全冠",
        crownMinM: row.crownM.min,
        crownMaxM: row.crownM.max,
        heightMinM: row.minHeightM,
        plannedRootBallCm: row.plannedRootBallCm,
        photoId: photo.id,
        photoTakenOn: source.inventoryAsOf,
      },
    );
    await api.upload(
      "measurement-photo",
      measurement.id,
      row.batchId + "-测量-模拟.png",
    );
    if (row.reserved) {
      const expiry = new Date(
        Date.parse(source.asOf + "T12:00:00+08:00") + 365 * 86400000,
      ).toISOString();
      const demand = await createDemand(
        api,
        historical,
        { ...row, quantity: row.reserved, deliveryBy: expiry.slice(0, 10) },
        "盘点前已有的客户占用 " + row.batchId,
      );
      await api.post("/orders/reservations", {
        inquiryLineId: demand.id,
        batchId: batch.id,
        quantity: row.reserved,
        expiresAt: expiry,
      });
    }
  }
}

export async function matches(api, line) {
  return api.get("/sales/inquiries/" + line.id + "/matches");
}

export async function budget(api, line, inputs) {
  await api.put("/sales/inquiries/" + line.id + "/budget", inputs);
  return (await api.get("/sales/inquiries/" + line.id + "/budget")).comparison;
}
