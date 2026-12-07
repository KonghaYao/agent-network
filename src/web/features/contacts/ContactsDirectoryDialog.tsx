import { Button, SearchInput } from '../../app/lenso-controls';
import { useEffect, useMemo, useState, type RefObject } from 'react';

import { useContacts } from '../../hooks/useContacts';
import { useRemarkMutations, useTagList } from '../../hooks/useRemarks';
import { useWebSession } from '../../hooks/useWebSession';
import { actorDisplayName, matchesRemarkQuery, originalNameHint } from '../../lib/remarks';
import { ActorAvatar } from '../avatar/ActorAvatar';
import { confirmDialog } from '../overlays/confirm';
import { Modal } from '../overlays/Modal';
import { RemarkTagsDialog } from '../remarks/RemarkTagsDialog';

/**
 * 通讯录：好友 + 私有备注 + 标签。
 *
 * 标签筛选走服务端 `network_contacts_list.tag_id`（单选）；名称/备注搜索
 * 只过滤已加载页，保留“加载更多”。备注编辑关闭后由 `['contacts']` 失效
 * 自动刷新当前页。
 */
export function ContactsDirectoryDialog({
  open,
  onOpenChange,
  returnFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const session = useWebSession();
  const token = session.session?.token ?? null;
  const [query, setQuery] = useState('');
  const [tagId, setTagId] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<{ actor_id: string; name: string } | null>(null);
  const [tagError, setTagError] = useState('');
  const contacts = useContacts(open, tagId);
  const tagList = useTagList(open);
  const { deleteTag } = useRemarkMutations();

  useEffect(() => {
    if (!open) {
      setTagError('');
      setQuery('');
      setTagId(null);
    }
  }, [open]);

  const removeTag = async (tagIdToRemove: string, name: string) => {
    const confirmed = await confirmDialog({
      title: '删除标签',
      message: `删除标签「${name}」？该标签会从所有联系人上移除，备注不会删除。`,
      confirmText: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setTagError('');
    try {
      await deleteTag.mutateAsync({ tag_id: tagIdToRemove });
      if (tagId === tagIdToRemove) setTagId(null);
    } catch (error) {
      setTagError((error as Error).message || '删除标签失败');
    }
  };

  const visible = useMemo(
    () =>
      contacts.contacts.filter((contact) =>
        matchesRemarkQuery(contact.name, contact.remark, query),
      ),
    [contacts.contacts, query],
  );

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title="通讯录"
        titleId="contacts-directory-title"
        contentId="contacts-directory-dialog"
        closeId="contacts-directory-close"
        className="contacts-directory-card"
        returnFocusRef={returnFocusRef}
        footer={
          contacts.hasMore ? (
            <div className="row modal-actions">
              <Button
                id="contacts-directory-more"
                type="button"
                disabled={contacts.loadingMore}
                onClick={() => void contacts.loadMore()}
              >
                {contacts.loadingMore ? '正在加载…' : '加载更多'}
              </Button>
            </div>
          ) : null
        }
      >
        <div className="contacts-directory-body">
          <div className="contacts-directory-toolbar">
            <SearchInput
              id="contacts-directory-search"
              placeholder="搜索名称或备注"
              aria-label="搜索联系人"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="contacts-directory-tags" role="group" aria-label="按标签筛选">
              <button
                type="button"
                className={`contacts-directory-tag${tagId === null ? ' active' : ''}`}
                aria-pressed={tagId === null}
                onClick={() => setTagId(null)}
              >
                全部
              </button>
              {tagList.tags.map((tag) => (
                <span className="contacts-directory-tag-wrap" key={tag.tag_id}>
                  <button
                    type="button"
                    className={`contacts-directory-tag${tagId === tag.tag_id ? ' active' : ''}`}
                    data-tag-id={tag.tag_id}
                    aria-pressed={tagId === tag.tag_id}
                    onClick={() => setTagId(tagId === tag.tag_id ? null : tag.tag_id)}
                  >
                    {tag.name}
                    <span className="contacts-directory-count">{tag.contact_count}</span>
                  </button>
                  <button
                    type="button"
                    className="contacts-directory-tag-delete"
                    aria-label={`删除标签 ${tag.name}`}
                    title="删除标签"
                    disabled={deleteTag.isPending}
                    onClick={() => void removeTag(tag.tag_id, tag.name)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          {tagError ? (
            <p className="contacts-directory-empty" role="alert">
              删除标签失败：{tagError}
            </p>
          ) : null}
          {contacts.error ? (
            <p className="contacts-directory-empty" role="alert">
              读取联系人失败：{contacts.error}
            </p>
          ) : null}
          {contacts.loading && visible.length === 0 ? (
            <p className="contacts-directory-empty">正在读取联系人…</p>
          ) : null}
          {!contacts.loading && !contacts.error && visible.length === 0 ? (
            <p className="contacts-directory-empty">
              {query.trim()
                ? '没有匹配的联系人。'
                : tagId
                  ? '这个标签下还没有联系人。'
                  : '还没有好友。通过好友申请或好友链接添加后即可在这里管理备注。'}
            </p>
          ) : null}

          <ul className="contacts-directory-list" aria-label="联系人">
            {visible.map((contact) => {
              const display = actorDisplayName(contact.name, contact.remark);
              const original = originalNameHint(contact.name, contact.remark);
              return (
                <li
                  className="contacts-directory-item"
                  key={contact.actor_id}
                  data-actor-id={contact.actor_id}
                >
                  <ActorAvatar
                    className="avatar contacts-directory-avatar"
                    name={contact.name}
                    avatarUrl={contact.avatar_url}
                    kind={contact.kind}
                  />
                  <span className="contacts-directory-main">
                    <span className="contacts-directory-name">{display}</span>
                    {original ? (
                      <span className="contacts-directory-original">原名：{original}</span>
                    ) : null}
                    {contact.tags && contact.tags.length > 0 ? (
                      <span className="remark-chips">
                        {contact.tags.map((tag) => (
                          <span className="remark-chip small" key={tag.tag_id}>
                            {tag.name}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                  <Button
                    className="contacts-directory-edit"
                    type="button"
                    disabled={!token}
                    aria-label={`编辑 ${contact.name} 的备注与标签`}
                    onClick={() =>
                      setEditTarget({ actor_id: contact.actor_id, name: contact.name })
                    }
                  >
                    备注
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      </Modal>
      {editTarget && token ? (
        <RemarkTagsDialog
          open
          onOpenChange={(next) => {
            if (!next) setEditTarget(null);
          }}
          target={editTarget}
          token={token}
        />
      ) : null}
    </>
  );
}
