import { useState, type FormEvent } from "react";
import {
  ArrowRightOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  SafetyOutlined,
} from "@ant-design/icons";
import { api, setSession, type Session, type User } from "../../app/api";
import "./identity.css";

function SecretInput({
  id,
  label,
  value,
  onChange,
  newPassword = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  newPassword?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="nf-login-field">
      <label htmlFor={id}>{label}</label>
      <div className="nf-secret">
        <input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={newPassword ? "new-password" : "current-password"}
          minLength={newPassword ? 12 : undefined}
          maxLength={128}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={newPassword ? "至少 12 个字符" : "请输入密码"}
        />
        <button
          type="button"
          className="nf-reveal"
          aria-label={visible ? "隐藏" + label : "显示" + label}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
        </button>
      </div>
    </div>
  );
}

export default function Login({
  onSession,
  user,
}: {
  onSession: (session: Session) => void;
  user?: User;
}) {
  const change = Boolean(user?.mustChangePassword);
  const [username, setUsername] = useState("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (change && next !== confirm) {
      setError("两次输入的新密码不一致");
      return;
    }
    setBusy(true);
    try {
      const session = await api<Session>(
        change ? "/auth/password" : "/auth/login",
        {
          method: "POST",
          body: JSON.stringify(
            change
              ? { currentPassword: current, newPassword: next }
              : { username, password: current },
          ),
        },
      );
      setCurrent("");
      setNext("");
      setConfirm("");
      setSession(session);
      onSession(session);
    } catch (e) {
      setError(e instanceof Error ? e.message : "暂时无法登录，请重试");
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    try {
      await api("/auth/logout", { method: "POST" });
      setSession(null);
      location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "暂时无法退出");
      setBusy(false);
    }
  }
  return (
    <main className="nf-login">
      <aside className="nf-login-visual" aria-label="NurseryFlow 苗圃工作台">
        <div className="nf-login-brand">
          <span className="nf-brand-mark" aria-hidden="true">
            <i />
            <b />
          </span>
          NurseryFlow
        </div>
        <div className="nf-visual-title">
          苗圃工作台<span>Nursery operations</span>
        </div>
      </aside>
      <section className="nf-login-panel" aria-labelledby="nf-login-title">
        <form onSubmit={submit} className="nf-login-form">
          <h1 id="nf-login-title">{change ? "设置新密码" : "登录工作台"}</h1>
          <p className="nf-login-hint">
            {change
              ? user?.displayName + "，请更换临时密码后继续。"
              : "使用管理员分配的账号登录。"}
          </p>
          {change ? (
            <div className="nf-account-chip">
              <SafetyOutlined /> 首次登录 · {user?.username}
            </div>
          ) : (
            <div className="nf-login-field">
              <label htmlFor="nf-login-name">账号</label>
              <input
                id="nf-login-name"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={64}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="请输入账号"
              />
            </div>
          )}
          <SecretInput
            id="nf-password"
            label={change ? "当前临时密码" : "密码"}
            value={current}
            onChange={setCurrent}
          />
          {change && (
            <>
              <SecretInput
                id="nf-new"
                label="新密码"
                value={next}
                onChange={setNext}
                newPassword
              />
              <SecretInput
                id="nf-confirm"
                label="确认新密码"
                value={confirm}
                onChange={setConfirm}
                newPassword
              />
            </>
          )}
          {error && (
            <p role="alert" className="nf-login-error">
              {error}
            </p>
          )}
          <button className="nf-login-submit" type="submit" disabled={busy}>
            {busy ? "正在提交…" : change ? "保存并进入工作台" : "登录"}
            <ArrowRightOutlined />
          </button>
          {change ? (
            <button
              type="button"
              className="nf-login-switch"
              onClick={logout}
              disabled={busy}
            >
              退出并切换账号
            </button>
          ) : (
            <p className="nf-login-help">忘记密码？请联系管理员重置。</p>
          )}
        </form>
      </section>
    </main>
  );
}
