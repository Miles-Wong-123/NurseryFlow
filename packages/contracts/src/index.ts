export type Role = "admin" | "boss" | "sales" | "nursery" | "finance";
export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  mustChangePassword: boolean;
}
export interface Session {
  user: User;
  csrfToken: string;
}
export interface SummaryMetric {
  label: string;
  value: number;
  unit: string;
  href: string;
}
export interface WorkItem {
  id: string;
  title: string;
  category: string;
  detail: string;
  href: string;
}
export interface ProjectProfit {
  id: string;
  code: string;
  name: string;
  estimatedCents: number;
  currentCents: number | null;
  settledCents: number | null;
  orders: { id: string; code: string }[];
}
export interface Overview {
  projects?: ProjectProfit[];
  metrics: SummaryMetric[];
  tasks: WorkItem[];
}
export type { PublicQuoteV1, PublicQuoteLineV1 } from "./quote";
