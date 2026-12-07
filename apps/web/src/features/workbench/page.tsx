import { useEffect, useState } from "react";
import { Alert, Button, Empty, Select, Skeleton } from "antd";
import {
  ArrowRightOutlined,
  ReloadOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { Link } from "react-router-dom";
import type { Overview } from "@nurseryflow/contracts";
import { ProjectProfits } from "./project-profit";
import { api } from "../../app/api";
export default function Workbench() {
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [kind, setKind] = useState("全部");
  useEffect(() => {
    let live = true;
    setError("");
    api<Overview>("/workbench/overview")
      .then((data) => live && setOverview(data))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [reload]);
  const tasks =
    overview?.tasks.filter((t) => kind === "全部" || kind === t.category) ?? [];
  return (
    <section className="overview">
      <header className="page-heading">
        <div>
          <span className="date-label">
            {new Intl.DateTimeFormat("zh-CN", {
              dateStyle: "full",
              timeZone: "Asia/Shanghai",
            }).format(new Date())}
          </span>
          <h1>工作概览</h1>
        </div>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => setReload((r) => r + 1)}
        >
          刷新
        </Button>
      </header>
      {error ? (
        <Alert type="error" showIcon message={error} />
      ) : !overview ? (
        <Skeleton active />
      ) : (
        <>
          <div className="metric-grid">
            {overview.metrics.map((metric, index) => (
              <Link
                key={metric.label}
                className={"metric " + (index === 0 ? "metric-primary" : "")}
                to={metric.href}
              >
                <span>
                  {metric.label}
                  <ArrowRightOutlined />
                </span>
                <strong>
                  {metric.value.toLocaleString("zh-CN", {
                    minimumFractionDigits: metric.unit === "元" ? 2 : 0,
                  })}
                  <small>{metric.unit}</small>
                </strong>
              </Link>
            ))}
          </div>
          <section className="work-list">
            <div className="list-heading">
              <h2>岗位待办</h2>
              <Select
                aria-label="筛选待办类型"
                value={kind}
                onChange={setKind}
                options={[
                  "全部",
                  ...new Set(overview.tasks.map((t) => t.category)),
                ].map((value) => ({ value, label: value }))}
              />
            </div>
            {tasks.length === 0 ? (
              <Empty
                description="当前没有待处理事项"
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            ) : (
              tasks.map((task, i) => (
                <Link
                  key={task.id + task.category + i}
                  className="work-row"
                  to={task.href}
                >
                  <span className="task-category">{task.category}</span>
                  <span>
                    <b>{task.title}</b>
                    <small>{task.detail}</small>
                  </span>
                  <RightOutlined />
                </Link>
              ))
            )}
          </section>
          {overview.projects && <ProjectProfits projects={overview.projects} />}
        </>
      )}
    </section>
  );
}
