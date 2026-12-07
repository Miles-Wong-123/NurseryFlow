import type { ProjectProfit } from "@nurseryflow/contracts";
import { Link } from "react-router-dom";
const money = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
});
export function ProjectProfits({ projects }: { projects: ProjectProfit[] }) {
  return (
    <section className="work-list">
      <div className="list-heading">
        <h2>项目毛利</h2>
        <Link to="/finance">查看财务明细</Link>
      </div>
      {projects.length === 0 ? (
        <p>确认订单后可查看项目毛利。</p>
      ) : (
        projects.map((project) => (
          <article className="project-profit" key={project.id}>
            <b>{project.name}</b> <small>{project.code}</small>
            <dl>
              <div>
                <dt>预计毛利</dt>
                <dd>{money.format(project.estimatedCents / 100)}</dd>
              </div>
              <div>
                <dt>当前毛利</dt>
                <dd>
                  {project.currentCents === null
                    ? "待确认苗木成本"
                    : money.format(project.currentCents / 100)}
                </dd>
              </div>
              <div>
                <dt>结算毛利</dt>
                <dd>
                  {project.settledCents === null
                    ? "待结算"
                    : money.format(project.settledCents / 100)}
                </dd>
              </div>
            </dl>
            <div className="profit-orders">
              {project.orders.map((order) => (
                <Link key={order.id} to={"/finance/" + order.id}>
                  {order.code}
                </Link>
              ))}
            </div>
          </article>
        ))
      )}
    </section>
  );
}
