/** Customer-facing quotation V1. Monetary values are integer cents represented as decimal strings. */
export interface PublicQuoteLineV1 {
  description: string;
  specification: string;
  quantity: number;
  quantity_unit: "株" | "项";
  unit_price_cents: string;
  tax_bps: number;
  net_cents: string;
  total_cents: string;
}

export interface PublicQuoteV1 {
  code: string;
  version: number;
  customer_name: string;
  project_name: string;
  delivery_location: string;
  valid_until: string;
  terms: string;
  service_scope: string;
  term_days: number;
  total_cents: string;
  net_cents: string;
  lines: PublicQuoteLineV1[];
}
