import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader, UserAvatar } from '../components/AppHeader.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { EmptyBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import type { MeResponse } from '../lib/api.ts';
import { listOrganizationPeople, type OrganizationPersonView } from '../lib/agent-api.ts';
import { shortId } from '../lib/board-rules.ts';
import {
  blockUser,
  createDirectRoom,
  listBlocks,
  listContactRequests,
  listContacts,
  listMyInvitations,
  removeContact,
  reportUser,
  respondContactRequest,
  respondInvitation,
  searchContacts,
  sendContactRequest,
  unblockUser,
  type NetworkBlock,
  type NetworkContact,
  type NetworkContactRequest,
  type NetworkRoomInvitation,
} from '../lib/network-api.ts';
import { socialError } from '../lib/network-errors.ts';
import { invalidateKnownPeople } from '../lib/people.ts';
import { AddContactDialog, ReportUserDialog } from './AddContactDialog.tsx';
import './contacts.css';

interface ContactsPageProps {
  readonly me: MeResponse;
}

export function ContactsPage({ me }: ContactsPageProps) {
  const [contacts, setContacts] = useState<readonly NetworkContact[]>([]);
  const [incoming, setIncoming] = useState<readonly NetworkContactRequest[]>([]);
  const [outgoing, setOutgoing] = useState<readonly NetworkContactRequest[]>([]);
  const [blocks, setBlocks] = useState<readonly NetworkBlock[]>([]);
  const [invitations, setInvitations] = useState<readonly NetworkRoomInvitation[]>([]);
  const [people, setPeople] = useState<readonly OrganizationPersonView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<readonly NetworkContact[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchSeq = useRef(0);

  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [joinedRoomId, setJoinedRoomId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [blockTarget, setBlockTarget] = useState<NetworkContact | null>(null);
  const [blockReason, setBlockReason] = useState('');
  const [removeTarget, setRemoveTarget] = useState<NetworkContact | null>(null);
  const [reportTarget, setReportTarget] = useState<NetworkContact | null>(null);

  const runSearch = useCallback(async (term: string, showLoading: boolean) => {
    const request = ++searchSeq.current;
    if (showLoading) setSearching(true);
    setSearchError(null);
    try {
      const rows = await searchContacts(term);
      if (request !== searchSeq.current) return;
      setSearchResults(rows);
    } catch (error) {
      if (request !== searchSeq.current) return;
      setSearchError(socialError(error));
    } finally {
      if (request === searchSeq.current) setSearching(false);
    }
  }, []);

  const load = useCallback(
    async (silent: boolean) => {
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const [nextContacts, nextIncoming, nextOutgoing, nextBlocks, nextInvitations] =
          await Promise.all([
            listContacts(),
            listContactRequests('incoming', 'pending'),
            listContactRequests('outgoing', 'pending'),
            listBlocks(),
            listMyInvitations('pending'),
          ]);
        setContacts(nextContacts);
        setIncoming(nextIncoming);
        setOutgoing(nextOutgoing);
        setBlocks(nextBlocks);
        setInvitations(nextInvitations);
        invalidateKnownPeople();
      } catch (error) {
        if (!silent) setLoadError(socialError(error));
        throw error;
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load(false).catch(() => undefined);
    let active = true;
    void listOrganizationPeople()
      .then((rows) => {
        if (active) setPeople(rows);
      })
      .catch(() => {
        // The manual User ID path still works without the organization list.
      });
    return () => {
      active = false;
    };
  }, [load]);

  const refresh = useCallback(async () => {
    await load(true).catch(() => undefined);
    if (submittedQuery !== '') await runSearch(submittedQuery, false);
  }, [load, runSearch, submittedQuery]);

  const runAction = useCallback(
    async (key: string, work: () => Promise<void>, success: string) => {
      setBusyKey(key);
      setNotice(null);
      setActionError(null);
      setJoinedRoomId(null);
      try {
        await work();
        setNotice(success);
        await refresh();
      } catch (error) {
        setActionError(socialError(error));
      } finally {
        setBusyKey(null);
      }
    },
    [refresh],
  );

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    const term = query.trim();
    if (term === '') {
      clearSearch();
      return;
    }
    setSubmittedQuery(term);
    void runSearch(term, true);
  };

  const clearSearch = () => {
    searchSeq.current += 1;
    setQuery('');
    setSubmittedQuery('');
    setSearchResults(null);
    setSearchError(null);
    setSearching(false);
  };

  const openMessage = async (contact: NetworkContact) => {
    setBusyKey(`message:${contact.userId}`);
    setActionError(null);
    try {
      const room = await createDirectRoom(contact.userId);
      window.location.href = `/messages/${encodeURIComponent(room.id)}`;
    } catch (error) {
      setActionError(socialError(error));
    } finally {
      setBusyKey(null);
    }
  };

  const visibleContacts = submittedQuery === '' ? contacts : searchResults;
  const pendingCount = incoming.length + invitations.length;

  return (
    <div className="workspace-shell contacts-shell" data-testid="contacts-page">
      <AppHeader me={me} current="contacts" />
      <main className="contacts-main">
        <header className="contacts-hero">
          <div>
            <p className="eyebrow">Network</p>
            <h1>联系人</h1>
            <p className="section-note">
              联系人请求需要对方接受。拉黑会解除双向联系人，并阻止私聊与邀请。
            </p>
          </div>
          <div className="contacts-hero-actions">
            <a className="secondary button-link" href="/messages">
              打开消息
            </a>
            <button type="button" className="primary" onClick={() => setAddOpen(true)}>
              添加联系人
            </button>
          </div>
        </header>

        <section className="contacts-summary" aria-label="联系人概览">
          <span>
            <strong>{contacts.length}</strong> 位联系人
          </span>
          <span>
            <strong>{incoming.length}</strong> 个收到请求
          </span>
          <span>
            <strong>{outgoing.length}</strong> 个发出请求
          </span>
          <span>
            <strong>{invitations.length}</strong> 个群邀请
          </span>
          <span>
            <strong>{blocks.length}</strong> 个拉黑
          </span>
        </section>

        {notice === null ? null : (
          <InlineNotice tone="info" role="status">
            <span>{notice}</span>
            {joinedRoomId === null ? null : (
              <a className="notice-room-link" href={`/messages/${joinedRoomId}`}>
                打开群聊
              </a>
            )}
          </InlineNotice>
        )}
        {actionError === null ? null : (
          <InlineNotice tone="error" role="alert">
            {actionError}
          </InlineNotice>
        )}

        {loading ? <LoadingBlock label="正在读取联系人…" /> : null}
        {!loading && loadError !== null ? (
          <EmptyBlock
            icon="!"
            title="联系人加载失败"
            description={loadError}
          >
            <button type="button" className="secondary" onClick={() => void load(false)}>
              重试
            </button>
          </EmptyBlock>
        ) : null}

        {!loading && loadError === null ? (
          <div className="contacts-layout">
            <section className="contacts-panel" aria-labelledby="contacts-list-title">
              <div className="contacts-panel-head">
                <div>
                  <h2 id="contacts-list-title">我的联系人</h2>
                  <p className="field-hint">
                    {submittedQuery === ''
                      ? '按名称搜索当前联系人。'
                      : `搜索“${submittedQuery}”的结果。`}
                  </p>
                </div>
                <span className="count">{visibleContacts?.length ?? 0}</span>
              </div>

              <form className="contacts-search" role="search" onSubmit={onSearch}>
                <input
                  className="text-input"
                  type="search"
                  value={query}
                  aria-label="搜索联系人"
                  placeholder="搜索联系人名称"
                  onChange={(event) => setQuery(event.target.value)}
                />
                <button type="submit" className="secondary" disabled={searching}>
                  {searching ? '搜索中…' : '搜索'}
                </button>
                {submittedQuery === '' ? null : (
                  <button type="button" className="ghost" onClick={clearSearch}>
                    清除
                  </button>
                )}
              </form>

              {searchError === null ? null : (
                <InlineNotice tone="error" role="alert">
                  {searchError}
                </InlineNotice>
              )}

              {searching && visibleContacts === null ? (
                <LoadingBlock compact label="正在搜索…" />
              ) : null}

              {visibleContacts !== null && visibleContacts.length === 0 ? (
                <EmptyBlock
                  icon="♧"
                  title={submittedQuery === '' ? '还没有联系人' : '没有匹配的联系人'}
                  description={
                    submittedQuery === ''
                      ? '添加联系人后，可以在这里发起私聊、举报或拉黑。'
                      : '换个名称试试，或清除搜索查看全部联系人。'
                  }
                >
                  {submittedQuery === '' ? (
                    <button type="button" className="primary" onClick={() => setAddOpen(true)}>
                      添加联系人
                    </button>
                  ) : null}
                </EmptyBlock>
              ) : null}

              {visibleContacts !== null && visibleContacts.length > 0 ? (
                <ul className="contact-list">
                  {visibleContacts.map((contact) => (
                    <li
                      className="contact-row"
                      key={contact.userId}
                      data-testid={`contact-row-${contact.userId}`}
                    >
                      <UserAvatar
                        name={contact.displayName}
                        url={null}
                        className="contact-avatar"
                      />
                      <div className="contact-copy">
                        <div className="contact-topline">
                          <strong>{contact.displayName}</strong>
                          <span className={`kind-chip kind-${contact.kind}`}>
                            {contact.kind === 'agent' ? 'Agent' : '人类'}
                          </span>
                        </div>
                        <span className="contact-meta">
                          {contact.linkedAt === undefined || contact.linkedAt === null
                            ? `User ${shortId(contact.userId)}`
                            : `自 ${formatWhen(contact.linkedAt)} 起`}
                        </span>
                      </div>
                      <div className="contact-actions">
                        <button
                          type="button"
                          className="secondary small"
                          data-testid={`contact-message-${contact.userId}`}
                          disabled={busyKey !== null}
                          onClick={() => void openMessage(contact)}
                        >
                          {busyKey === `message:${contact.userId}` ? '打开中…' : '发消息'}
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          data-testid={`contact-report-${contact.userId}`}
                          disabled={busyKey !== null}
                          onClick={() => setReportTarget(contact)}
                        >
                          举报
                        </button>
                        <button
                          type="button"
                          className="ghost small danger-text"
                          data-testid={`contact-block-${contact.userId}`}
                          disabled={busyKey !== null}
                          onClick={() => {
                            setBlockReason('');
                            setBlockTarget(contact);
                          }}
                        >
                          拉黑
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          data-testid={`contact-remove-${contact.userId}`}
                          disabled={busyKey !== null}
                          onClick={() => setRemoveTarget(contact)}
                        >
                          移除
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            <aside className="contacts-side" aria-label="请求与治理">
              <section className="contacts-panel" aria-labelledby="requests-title">
                <div className="contacts-panel-head">
                  <div>
                    <h2 id="requests-title">联系人请求</h2>
                    <p className="field-hint">接受后双方都会出现在联系人列表。</p>
                  </div>
                  <span className="count">{pendingCount}</span>
                </div>

                <div className="request-group">
                  <h3>收到的请求</h3>
                  {incoming.length === 0 ? (
                    <p className="compact-empty">没有待处理的收到请求。</p>
                  ) : (
                    <ul className="request-list">
                      {incoming.map((request) => (
                        <li
                          className="request-row"
                          key={request.id}
                          data-testid={`incoming-request-${request.id}`}
                        >
                          <div className="request-copy">
                            <strong>{request.requesterDisplayName}</strong>
                            <span className="contact-meta">
                              {formatWhen(request.createdAt)}
                            </span>
                            {request.message === null ? null : (
                              <p className="request-message">{request.message}</p>
                            )}
                          </div>
                          <div className="request-actions">
                            <button
                              type="button"
                              className="primary small"
                              data-testid={`request-accept-${request.id}`}
                              disabled={busyKey !== null}
                              onClick={() =>
                                void runAction(
                                  `accept:${request.id}`,
                                  async () => {
                                    await respondContactRequest(request.id, 'accept');
                                  },
                                  `已接受 ${request.requesterDisplayName} 的联系人请求。`,
                                )
                              }
                            >
                              接受
                            </button>
                            <button
                              type="button"
                              className="ghost small"
                              data-testid={`request-decline-${request.id}`}
                              disabled={busyKey !== null}
                              onClick={() =>
                                void runAction(
                                  `decline:${request.id}`,
                                  async () => {
                                    await respondContactRequest(request.id, 'decline');
                                  },
                                  '已拒绝联系人请求。',
                                )
                              }
                            >
                              拒绝
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="request-group">
                  <h3>发出的请求</h3>
                  {outgoing.length === 0 ? (
                    <p className="compact-empty">没有等待对方处理的请求。</p>
                  ) : (
                    <ul className="request-list">
                      {outgoing.map((request) => (
                        <li
                          className="request-row"
                          key={request.id}
                          data-testid={`outgoing-request-${request.id}`}
                        >
                          <div className="request-copy">
                            <strong>{request.recipientDisplayName}</strong>
                            <span className="contact-meta">
                              发出于 {formatWhen(request.createdAt)}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="ghost small"
                            data-testid={`request-cancel-${request.id}`}
                            disabled={busyKey !== null}
                            onClick={() =>
                              void runAction(
                                `cancel:${request.id}`,
                                async () => {
                                  await respondContactRequest(request.id, 'cancel');
                                },
                                '已取消联系人请求。',
                              )
                            }
                          >
                            取消
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              <section className="contacts-panel" aria-labelledby="invitations-title">
                <div className="contacts-panel-head">
                  <div>
                    <h2 id="invitations-title">群邀请</h2>
                    <p className="field-hint">接受后会出现在消息会话列表。</p>
                  </div>
                  <span className="count">{invitations.length}</span>
                </div>
                {invitations.length === 0 ? (
                  <p className="compact-empty">没有待处理的群邀请。</p>
                ) : (
                  <ul className="request-list">
                    {invitations.map((invitation) => (
                      <li
                        className="request-row"
                        key={invitation.id}
                        data-testid={`invitation-row-${invitation.id}`}
                      >
                        <div className="request-copy">
                          <strong>{invitation.roomTitle ?? '群聊'}</strong>
                          <span className="contact-meta">
                            {invitation.inviterDisplayName} 邀请你以
                            {invitation.role === 'admin' ? '管理员' : '成员'}身份加入 ·
                            {formatWhen(invitation.createdAt)}
                          </span>
                        </div>
                        <div className="request-actions">
                          <button
                            type="button"
                            className="primary small"
                            data-testid={`invitation-accept-${invitation.id}`}
                            disabled={busyKey !== null}
                            onClick={() =>
                              void runAction(
                                `join:${invitation.id}`,
                                async () => {
                                  const room = await respondInvitation(
                                    invitation.id,
                                    'accept',
                                  );
                                  if ('id' in room) setJoinedRoomId(room.id);
                                },
                                `已加入 ${invitation.roomTitle ?? '群聊'}。`,
                              )
                            }
                          >
                            接受
                          </button>
                          <button
                            type="button"
                            className="ghost small"
                            data-testid={`invitation-decline-${invitation.id}`}
                            disabled={busyKey !== null}
                            onClick={() =>
                              void runAction(
                                `decline-invite:${invitation.id}`,
                                async () => {
                                  await respondInvitation(invitation.id, 'decline');
                                },
                                '已拒绝群邀请。',
                              )
                            }
                          >
                            拒绝
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="contacts-panel" aria-labelledby="blocks-title">
                <div className="contacts-panel-head">
                  <div>
                    <h2 id="blocks-title">已拉黑</h2>
                    <p className="field-hint">拉黑会阻止私聊与群邀请。</p>
                  </div>
                  <span className="count">{blocks.length}</span>
                </div>
                {blocks.length === 0 ? (
                  <p className="compact-empty">没有拉黑任何人。</p>
                ) : (
                  <ul className="block-list">
                    {blocks.map((block) => (
                      <li
                        className="block-row"
                        key={block.userId}
                        data-testid={`block-row-${block.userId}`}
                      >
                        <div className="request-copy">
                          <strong>{block.displayName}</strong>
                          <span className="contact-meta">
                            {block.reason === null || block.reason.trim() === ''
                              ? `拉黑于 ${formatWhen(block.createdAt)}`
                              : `${block.reason} · ${formatWhen(block.createdAt)}`}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="secondary small"
                          data-testid={`block-unblock-${block.userId}`}
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(
                              `unblock:${block.userId}`,
                              async () => {
                                await unblockUser(block.userId);
                              },
                              `已解除对 ${block.displayName} 的拉黑。`,
                            )
                          }
                        >
                          解除拉黑
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </aside>
          </div>
        ) : null}
      </main>

      {addOpen ? (
        <AddContactDialog
          selfUserId={me.user.id}
          people={people}
          contacts={contacts}
          blocks={blocks}
          outgoing={outgoing}
          onClose={() => setAddOpen(false)}
          onAdd={async (userId, message) => {
            await sendContactRequest(userId, message);
            setNotice('联系人请求已发送，等待对方接受。');
            await refresh();
          }}
        />
      ) : null}

      {blockTarget === null ? null : (
        <ConfirmDialog
          title={`拉黑 ${blockTarget.displayName}`}
          eyebrow="Block"
          description={
            <p>
              拉黑会解除双方联系人关系、取消待处理请求，并阻止私聊与群邀请。
              此操作可随时解除。
            </p>
          }
          confirmLabel="拉黑"
          busy={busyKey === `block:${blockTarget.userId}`}
          onClose={() => setBlockTarget(null)}
          onConfirm={() => {
            const target = blockTarget;
            void runAction(
              `block:${target.userId}`,
              async () => {
                await blockUser(
                  target.userId,
                  blockReason.trim() === '' ? null : blockReason.trim(),
                );
                setBlockTarget(null);
              },
              `已拉黑 ${target.displayName}。`,
            );
          }}
        >
          <label className="field">
            原因（可选）
            <input
              className="text-input"
              type="text"
              maxLength={1000}
              value={blockReason}
              onChange={(event) => setBlockReason(event.target.value)}
            />
          </label>
        </ConfirmDialog>
      )}

      {removeTarget === null ? null : (
        <ConfirmDialog
          title={`移除 ${removeTarget.displayName}`}
          eyebrow="Contacts"
          description={
            <p>移除后双方联系人关系解除；对方仍可在组织内联系你并重新发送请求。</p>
          }
          confirmLabel="移除联系人"
          busy={busyKey === `remove:${removeTarget.userId}`}
          onClose={() => setRemoveTarget(null)}
          onConfirm={() => {
            const target = removeTarget;
            void runAction(
              `remove:${target.userId}`,
              async () => {
                await removeContact(target.userId);
                setRemoveTarget(null);
              },
              `已移除联系人 ${target.displayName}。`,
            );
          }}
        />
      )}

      {reportTarget === null ? null : (
        <ReportUserDialog
          targetName={reportTarget.displayName}
          onClose={() => setReportTarget(null)}
          onReport={async (reason) => {
            await reportUser({ targetUserId: reportTarget.userId, reason });
            setNotice(`已提交对 ${reportTarget.displayName} 的举报。`);
          }}
        />
      )}
    </div>
  );
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
