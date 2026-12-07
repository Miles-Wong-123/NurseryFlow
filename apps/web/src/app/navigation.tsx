import {
  AppstoreOutlined,
  BranchesOutlined,
  ShopOutlined,
  FileDoneOutlined,
  CarOutlined,
  AccountBookOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import type { Role } from "./api";
export const roleNames: Record<Role, string> = {
  admin: "管理员",
  boss: "负责人",
  sales: "销售",
  nursery: "苗圃",
  finance: "财务",
};
export const navigation = [
  {
    path: "/",
    title: "工作概览",
    Icon: AppstoreOutlined,
    roles: ["admin", "boss", "sales", "nursery", "finance"],
  },
  {
    path: "/inventory",
    title: "苗圃库存",
    Icon: BranchesOutlined,
    roles: ["admin", "boss", "sales", "nursery", "finance"],
  },
  {
    path: "/sales",
    title: "客户与报价",
    Icon: ShopOutlined,
    roles: ["admin", "boss", "sales"],
  },
  {
    path: "/orders",
    title: "订单与锁苗",
    Icon: FileDoneOutlined,
    roles: ["admin", "boss", "sales", "finance"],
  },
  {
    path: "/fulfillment",
    title: "出圃与交付",
    Icon: CarOutlined,
    roles: ["admin", "boss", "sales", "nursery", "finance"],
  },
  {
    path: "/finance",
    title: "应收与回款",
    Icon: AccountBookOutlined,
    roles: ["admin", "boss", "finance"],
  },
  {
    path: "/accounts",
    title: "账户管理",
    Icon: TeamOutlined,
    roles: ["admin"],
  },
];
