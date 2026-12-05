export function ProjectPlaceholder({
  eyebrow,
  title,
  description,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <section className="placeholder-panel" aria-labelledby="placeholder-title">
      <p className="eyebrow">{eyebrow}</p>
      <h2 id="placeholder-title">{title}</h2>
      <p className="muted">{description}</p>
      <p className="placeholder-note">
        当前里程碑只交付 Board、Activity 与成员管理；不会用禁用按钮或假数据冒充未实现的功能。
      </p>
    </section>
  );
}
