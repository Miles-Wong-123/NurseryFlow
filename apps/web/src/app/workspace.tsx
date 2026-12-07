import { lazy, Suspense, useState } from "react";
import { Alert, Button, Drawer, Result, Spin } from "antd";
import {
  LogoutOutlined,
  MenuOutlined,
  BranchesOutlined,
} from "@ant-design/icons";
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { navigation, roleNames } from "./navigation";
import { api, User } from "./api";
import Workbench from "../features/workbench/page";
const pages = {
  "/inventory": lazy(() => import("../features/inventory/page")),
  "/sales": lazy(() => import("../features/sales/page")),
  "/orders": lazy(() => import("../features/orders/page")),
  "/fulfillment": lazy(() => import("../features/fulfillment/page")),
  "/finance": lazy(() => import("../features/finance/page")),
  "/accounts": lazy(() => import("../features/identity/accounts")),
};
export function Workspace({
  user,
  onExit,
}: {
  user: User;
  onExit: () => void;
}) {
  const [drawer, setDrawer] = useState(false),
    [error, setError] = useState("");
  const location = useLocation();
  const menus = navigation.filter((n) => n.roles.includes(user.role));
  const current =
    menus.find(
      (n) =>
        n.path === location.pathname ||
        (n.path !== "/" && location.pathname.startsWith(n.path + "/")),
    )?.title ?? "工作台";
  const nav = (
    <>
      <div className="brand">
        <span className="brand-icon">
          <BranchesOutlined />
        </span>
        NurseryFlow
      </div>
      <nav aria-label="工作台导航">
        {menus.map(({ path, title, Icon }) => (
          <NavLink
            end={path === "/"}
            key={path}
            to={path}
            onClick={() => setDrawer(false)}
          >
            <Icon />
            {title}
          </NavLink>
        ))}
      </nav>
    </>
  );
  return (
    <div className="workspace">
      <aside className="sidebar">{nav}</aside>
      <Drawer
        placement="left"
        width={240}
        open={drawer}
        onClose={() => setDrawer(false)}
        styles={{ body: { padding: 0, background: "#123b31", color: "white" } }}
        title="工作台导航"
      >
        {nav}
      </Drawer>
      <div className="canvas">
        <header className="topbar">
          <Button
            aria-label="打开导航"
            className="mobile-menu"
            icon={<MenuOutlined />}
            onClick={() => setDrawer(true)}
          />
          <span className="crumb">
            苗圃管理 <i>/</i> {current}
          </span>
          <span className="user-badge">
            {user.displayName} · {roleNames[user.role]}
          </span>
          <Button
            type="text"
            aria-label="退出登录"
            title="退出登录"
            icon={<LogoutOutlined />}
            onClick={async () => {
              try {
                await api("/auth/logout", { method: "POST" });
                onExit();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          />
        </header>
        <main className="content">
          {error && <Alert type="error" message={error} closable />}
          <Suspense fallback={<Spin />}>
            <Routes>
              <Route path="/" element={<Workbench />} />
              <Route
                path="/login"
                element={
                  <Navigate
                    replace
                    to={
                      user.role === "finance"
                        ? "/finance"
                        : user.role === "sales"
                          ? "/sales"
                          : "/"
                    }
                  />
                }
              />
              {Object.entries(pages)
                .filter(([path]) => menus.some((n) => n.path === path))
                .map(([path, Page]) => (
                  <Route
                    key={path}
                    path={path + "/:id?"}
                    element={<Page user={user} />}
                  />
                ))}
              <Route
                path="*"
                element={
                  <Result
                    status="403"
                    title="页面不可访问"
                    extra={<Link to="/">返回工作概览</Link>}
                  />
                }
              />
            </Routes>
          </Suspense>
        </main>
      </div>
    </div>
  );
}
