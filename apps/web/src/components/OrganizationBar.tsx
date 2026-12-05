import { useState } from 'react';
import { roleLabel } from '../lib/board-rules.ts';
import { switchOrganization, type MeResponse } from '../lib/api.ts';
import { describeApiError } from '../lib/project-api.ts';
import { InlineNotice } from './Feedback.tsx';

export function OrganizationBar({
  me,
  onSwitched,
}: {
  readonly me: MeResponse;
  readonly onSwitched?: (next: MeResponse) => void;
}) {
  const [switching, setSwitching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const roleNames = me.organization?.roles ?? [];
  const onlyOne = me.organizations.length <= 1;

  const onSwitch = async (organizationId: string) => {
    setSwitching(true);
    setNotice(null);
    try {
      const next = await switchOrganization(organizationId);
      if (onSwitched === undefined) {
        // A full reload drops stale project/task requests for the old org.
        window.location.reload();
        return;
      }
      onSwitched(next);
    } catch (error) {
      setNotice(describeApiError(error));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <section className="org-bar" aria-labelledby="org-title">
      <div className="org-main">
        <div>
          <p className="eyebrow" id="org-title">
            当前组织
          </p>
          <div className="org-name-row">
            <strong>{me.organization?.name ?? '尚未加入组织'}</strong>
            {roleNames.map((role) => (
              <span key={role} className="role">
                {roleLabel(role)}
              </span>
            ))}
          </div>
        </div>
        <label className="org-switcher">
          <span className="sr-only">切换组织</span>
          <select
            value={me.organization?.id ?? ''}
            disabled={switching || onlyOne}
            onChange={(event) => {
              if (event.target.value !== '' && event.target.value !== me.organization?.id) {
                void onSwitch(event.target.value);
              }
            }}
          >
            {me.organization === null ? <option value="">未选择组织</option> : null}
            {me.organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.name}
              </option>
            ))}
          </select>
          {switching ? <span className="switching">切换中…</span> : null}
        </label>
      </div>

      {notice === null ? null : (
        <InlineNotice tone="error" role="alert">
          {notice}
        </InlineNotice>
      )}

      <div className="org-foot">
        <span>
          {me.organizations.length === 0
            ? '当前账号尚未加入任何组织。请联系组织管理员邀请后再试。'
            : onlyOne
              ? '当前账号仅加入 1 个组织，邀请或加入更多组织后可在这里切换。'
              : `可切换 ${String(me.organizations.length)} 个组织。`}
        </span>
        <ScopeSummary scopes={me.scopes} />
      </div>
    </section>
  );
}

function ScopeSummary({ scopes }: { readonly scopes: readonly string[] }) {
  if (scopes.length === 0) {
    return <span className="scope-summary">当前组织没有可用 API scope</span>;
  }
  return (
    <details className="scope-summary">
      <summary>{String(scopes.length)} 项组织权限</summary>
      <div className="scope-list">
        {scopes.map((scope) => (
          <code key={scope}>{scope}</code>
        ))}
      </div>
    </details>
  );
}
