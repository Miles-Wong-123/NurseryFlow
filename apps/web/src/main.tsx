import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App as AntApp, ConfigProvider, Alert, Button, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { BrowserRouter, useNavigate } from "react-router-dom";
import Login from "./features/identity/login";
import { Workspace } from "./app/workspace";
import { api, ApiError, setSession, Session } from "./app/api";
import "./app/workspace.css";
function App() {
  const navigate = useNavigate();
  const [session, update] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState("");
  const apply = (s: Session | null) => {
    setSession(s);
    update(s);
  };
  const load = () => {
    setError("");
    api<Session>("/auth/me")
      .then(apply)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) apply(null);
        else setError(e.message);
      });
  };
  useEffect(() => {
    load();
    const expired = () => apply(null);
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  if (error)
    return (
      <div className="session-loading">
        <Alert
          type="error"
          message={error}
          action={<Button onClick={load}>重试</Button>}
        />
      </div>
    );
  if (session === undefined)
    return (
      <div className="session-loading">
        <Spin size="large" aria-label="正在读取登录状态" />
      </div>
    );
  if (!session || session.user.mustChangePassword)
    return (
      <Login
        user={session?.user}
        onSession={(s) => {
          apply(s);
          if (
            !s.user.mustChangePassword &&
            ["/", "/login"].includes(window.location.pathname)
          ) {
            const home =
              s.user.role === "finance"
                ? "/finance"
                : s.user.role === "sales"
                  ? "/sales"
                  : s.user.role === "nursery"
                    ? "/inventory"
                    : "/";
            navigate(home, { replace: true });
          }
        }}
      />
    );
  return <Workspace user={session.user} onExit={() => apply(null)} />;
}
createRoot(document.getElementById("root")!).render(
  <ConfigProvider
    button={{ autoInsertSpace: false }}
    locale={zhCN}
    theme={{
      token: {
        colorPrimary: "#227359",
        borderRadius: 8,
        colorText: "#20352d",
        fontFamily:
          'Inter, system-ui, -apple-system, "PingFang SC", sans-serif',
      },
    }}
  >
    <AntApp>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </AntApp>
  </ConfigProvider>,
);
