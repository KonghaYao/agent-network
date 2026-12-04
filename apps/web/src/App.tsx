export function App() {
  return (
    <main className="shell">
      <section className="card" aria-labelledby="title">
        <p className="eyebrow">M1-01 · 骨架</p>
        <h1 id="title">WeBots V2 骨架</h1>
        <p className="lede">
          新的单仓、单进程外壳已经就位。身份、项目与隔离部署将在后续里程碑接入。
        </p>
        <dl className="facts">
          <div>
            <dt>服务端</dt>
            <dd>Bun + Hono · 127.0.0.1:18090</dd>
          </div>
          <div>
            <dt>健康检查</dt>
            <dd>/healthz · /readyz</dd>
          </div>
          <div>
            <dt>数据</dt>
            <dd>PostgreSQL 17（尚未连接）</dd>
          </div>
        </dl>
      </section>
    </main>
  );
}
