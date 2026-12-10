import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MigrationError,
  loadMigrations,
  planMigrations,
  type AppliedMigration,
  type Migration,
} from './migrate.ts';

const TABLES = [
  'schema_migrations',
  'organizations',
  'users',
  'identity_bindings',
  'agent_profiles',
  'agent_managements',
  'web_sessions',
  'organization_members',
  'projects',
  'project_members',
  'project_invitations',
  'idempotency_keys',
  'audit_log',
];

const NETWORK_TABLES = [
  'rooms',
  'room_memberships',
  'room_invitations',
  'room_join_requests',
  'contact_links',
  'contact_blocks',
  'messages',
  'message_targets',
  'message_attachments',
  'read_positions',
  'devices',
  'device_bindings',
  'device_pairing_codes',
  'deliveries',
  'delivery_attempts',
  'event_streams',
  'events',
  'outbox',
  'cursors',
  'inbox_state',
];

const BOARD_TABLES = [
  'project_rooms',
  'tasks',
  'todos',
  'task_dependencies',
  'activity',
];

const FILE_TABLES = ['file_spaces', 'file_refs', 'file_shares'];

const COORDINATOR_TABLES = ['coordinator_bindings', 'coordinator_runs', 'coordinator_watches'];

const AGENT_MANAGEMENT_TABLES = ['agent_claim_codes', 'agent_transfer_requests'];

const SOCIAL_TABLES = ['contact_requests', 'contact_reports', 'room_pins'];

const ANNOTATION_TABLES = ['contact_remarks', 'contact_tags', 'contact_tag_links'];

async function withSqlDirectory(
  files: Record<string, string>,
  run: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'webots-db-'));
  try {
    for (const [name, contents] of Object.entries(files)) {
      await writeFile(join(directory, name), contents);
    }
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function migration(version: string, checksum: string): Migration {
  return { version, checksum, sql: `-- ${version}` };
}

function applied(version: string, checksum: string): AppliedMigration {
  return { version, checksum };
}

describe('loadMigrations', () => {
  test('loads the committed 0001 migration with every required table', async () => {
    const migrations = await loadMigrations();

    expect(migrations.map((item) => item.version)).toEqual([
      '0001_identity_project.sql',
      '0002_files.sql',
      '0003_network_core.sql',
      '0004_device_connections.sql',
      '0005_project_board.sql',
      '0006_file_refs_foreign_keys.sql',
      '0007_coordinator.sql',
      '0008_agent_management.sql',
      '0009_social_governance.sql',
      '0010_room_workspace.sql',
      '0011_task_personal_hides.sql',
      '0012_contact_annotations.sql',
      '0013_coordinator_proactive.sql',
      '0014_message_thread_quote.sql',
      '0015_message_search.sql',
      '0016_room_policies.sql',
      '0017_attachment_cleanup.sql',
      '0018_meetings.sql',
    ]);
    expect(migrations[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);

    for (const table of TABLES) {
      const statement =
        table === 'schema_migrations' ? `CREATE TABLE IF NOT EXISTS ${table}` : `CREATE TABLE ${table}`;
      expect(migrations[0]?.sql).toContain(statement);
    }
  });

  test('loads 0004 with connection and sync-boundary additions', async () => {
    const migrations = await loadMigrations();
    const device = migrations.find((item) => item.version === '0004_device_connections.sql');

    expect(device?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(device?.sql).toContain('CREATE TABLE connections ');
    expect(device?.sql).toContain('claimed_by_connection_id uuid');
    expect(device?.sql).toContain('readable_from_event_seq bigint NOT NULL DEFAULT 0');
  });

  test('loads 0003 with the network tables and uniqueness constraints', async () => {
    const migrations = await loadMigrations();
    const network = migrations.find((item) => item.version === '0003_network_core.sql');

    expect(network?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of NETWORK_TABLES) {
      expect(network?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'rooms_direct_pair_key',
      'room_memberships_active_member_key',
      'room_memberships_single_owner_key',
      'messages_room_seq_key',
      'messages_client_message_key',
      'deliveries_dedupe_key',
      'delivery_attempts_delivery_attempt_key',
      'delivery_attempts_claim_id_key',
      'events_stream_seq_key',
      'read_positions_last_read_seq_check',
      'message_targets_action_check',
    ]) {
      expect(network?.sql).toContain(fragment);
    }
  });

  test('loads 0005 with the project room and Board tables', async () => {    const migrations = await loadMigrations();
    const board = migrations.find((item) => item.version === '0005_project_board.sql');

    expect(board?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of BOARD_TABLES) {
      expect(board?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'project_rooms_room_key',
      'project_room_members_not_subset',
      'project_room_member_not_project_member',
      'project_member_still_in_project_room',
      'tasks_status_check',
      'tasks_revision_check',
      'tasks_assignment_revision_check',
      'tasks_blocked_reason_check',
      'tasks_closed_reason_check',
      'tasks_id_project_key',
      'task_assignee_project_member',
      'todo_assignee_project_member',
      'task_dependencies_not_self_check',
      'task_dependencies_no_cycle',
      'ON DELETE CASCADE',
    ]) {
      expect(board?.sql).toContain(fragment);
    }
    // One level only: no parent_todo_id column may reappear.
    expect(board?.sql).not.toContain('parent_todo_id');
  });

  test('loads 0002 with file spaces, pinned refs and share audit', async () => {
    const migrations = await loadMigrations();
    const files = migrations.find((item) => item.version === '0002_files.sql');

    expect(files?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of FILE_TABLES) {
      expect(files?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'file_spaces_project_library_key',
      'file_spaces_acd_space_key',
      'file_spaces_ready_state_check',
      'file_spaces_project_org_fkey',
      'file_refs_version_key',
      'file_refs_sha256_check',
      'file_shares_acd_share_key',
      'file_shares_expiry_check',
    ]) {
      expect(files?.sql).toContain(fragment);
    }
  });

  test('loads 0006 with the deferred file reference foreign keys', async () => {
    const migrations = await loadMigrations();
    const foreignKeys = migrations.find(
      (item) => item.version === '0006_file_refs_foreign_keys.sql',
    );

    expect(foreignKeys?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(foreignKeys?.sql).toContain('message_attachments_file_ref_fkey');
    expect(foreignKeys?.sql).toContain('tasks_result_file_ref_fkey');
  });


  test('loads 0007 with coordinator bindings, runs and watches', async () => {
    const migrations = await loadMigrations();
    const coordinator = migrations.find((item) => item.version === '0007_coordinator.sql');

    expect(coordinator?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of COORDINATOR_TABLES) {
      expect(coordinator?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'coordinator_bindings_active_requester_key',
      'coordinator_bindings_active_coordinator_key',
      'coordinator_bindings_direct_room_key',
      'coordinator_bindings_revoked_terminal',
      'coordinator_runs_one_active_per_binding',
      'coordinator_runs_swarm_turn_key',
      'coordinator_runs_request_key',
      'coordinator_watches_group_room_required',
      'coordinator_watches_project_room_required',
      'coordinator_watches_project_member_required',
      'coordinator_watches_room_member_required',
    ]) {
      expect(coordinator?.sql).toContain(fragment);
    }
  });


  test('loads 0008 with claim codes, transfers and profile lifecycle columns', async () => {
    const migrations = await loadMigrations();
    const agentManagement = migrations.find(
      (item) => item.version === '0008_agent_management.sql',
    );

    expect(agentManagement?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of AGENT_MANAGEMENT_TABLES) {
      expect(agentManagement?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'agent_claim_codes_code_hash_key',
      'agent_claim_codes_request_key',
      'agent_claim_codes_active_agent_key',
      'agent_claim_codes_guard',
      'agent_claim_codes_agent_only',
      'agent_claim_codes_expired',
      'agent_claim_codes_terminal',
      'agent_transfer_requests_request_key',
      'agent_transfer_requests_pending_agent_key',
      'agent_transfer_requests_distinct_owners_check',
      'agent_transfer_requests_pending_confirmation_check',
      'agent_transfer_requests_accepted_shape_check',
      'agent_transfer_requests_guard',
      'agent_transfer_requests_owner_mismatch',
      'agent_transfer_requests_terminal',
      'ADD COLUMN suspended_at timestamptz',
      'ADD COLUMN suspended_reason text',
      'ADD COLUMN archived_at timestamptz',
      'agent_profiles_suspended_shape_check',
    ]) {
      expect(agentManagement?.sql).toContain(fragment);
    }
  });

  test('loads 0010 with the room workspace boundary', async () => {
    const migrations = await loadMigrations();
    const room = migrations.find(
      (item) => item.version === '0010_room_workspace.sql',
    );

    expect(room?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const fragment of [
      'ADD COLUMN room_id uuid',
      "purpose IN ('library', 'workspace', 'room')",
      'file_spaces_room_purpose_check',
      'file_spaces_room_organization_fkey',
      'file_spaces_room_template_check',
      'file_spaces_room_key',
      'rooms_id_organization_key',
    ]) {
      expect(room?.sql).toContain(fragment);
    }
  });

  test('loads 0011 with the personal task hide overlay', async () => {
    const migrations = await loadMigrations();
    const hides = migrations.find(
      (item) => item.version === '0011_task_personal_hides.sql',
    );

    expect(hides?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const fragment of [
      'CREATE TABLE task_personal_hides',
      'PRIMARY KEY (task_id, user_id)',
      'task_personal_hides_task_project_fkey',
      'REFERENCES tasks (id, project_id)',
      'task_personal_hides_user_idx',
    ]) {
      expect(hides?.sql).toContain(fragment);
    }
  });

  test('loads 0009 with contact requests, reports and room pins', async () => {
    const migrations = await loadMigrations();
    const social = migrations.find(
      (item) => item.version === '0009_social_governance.sql',
    );

    expect(social?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of SOCIAL_TABLES) {
      expect(social?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'contact_requests_pending_key',
      'contact_requests_status_check',
      'contact_reports_target_created_idx',
      'room_pins_message_room_fkey',
      'room_pins_room_created_idx',
      'ADD COLUMN message text',
      'room_join_requests_message_length_check',
    ]) {
      expect(social?.sql).toContain(fragment);
    }
  });


  test('loads 0012 with private contact remarks and tags', async () => {
    const migrations = await loadMigrations();
    const annotations = migrations.find(
      (item) => item.version === '0012_contact_annotations.sql',
    );

    expect(annotations?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of ANNOTATION_TABLES) {
      expect(annotations?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'PRIMARY KEY (owner_user_id, target_user_id)',
      'contact_remarks_length_check',
      'contact_tags_owner_name_key',
      'contact_tags_owner_id_key',
      'contact_tag_links_tag_owner_fkey',
      'REFERENCES contact_tags (owner_user_id, id)',
      'contact_tag_links_target_idx',
      'ON DELETE CASCADE',
    ]) {
      expect(annotations?.sql).toContain(fragment);
    }
  });

  test('loads 0013 with proactive state, queue and source kind', async () => {
    const migrations = await loadMigrations();
    const proactive = migrations.find(
      (item) => item.version === '0013_coordinator_proactive.sql',
    );

    expect(proactive?.checksum).toMatch(/^[0-9a-f]{64}$/);
    for (const table of [
      'coordinator_proactive_cursors',
      'coordinator_proactive_events',
    ]) {
      expect(proactive?.sql).toContain(`CREATE TABLE ${table} `);
    }
    for (const fragment of [
      'proactive_enabled boolean NOT NULL DEFAULT true',
      'coordinator_proactive_events_source_key',
      'coordinator_proactive_events_pending_idx',
      "'proactive'",
    ]) {
      expect(proactive?.sql).toContain(fragment);
    }
  });

  test('loads 0017 with the attachment upload ledger and cleanup indexes', async () => {
    const migrations = await loadMigrations();
    const cleanup = migrations.find(
      (item) => item.version === '0017_attachment_cleanup.sql',
    );
    expect(cleanup?.sql).toContain('CREATE TABLE attachment_uploads');
    expect(cleanup?.sql).toContain(
      "status IN ('uploaded', 'claimed', 'deleting', 'deleted', 'skipped')",
    );
    expect(cleanup?.sql).toContain('UNIQUE (space_id, acd_file_id, acd_version_id)');
    expect(cleanup?.sql).toContain('CREATE INDEX attachment_uploads_cleanup_idx');
    expect(cleanup?.sql).toContain('CREATE INDEX file_refs_acd_file_idx');
  });

  test('loads 0018 with meetings and summary notification constraints', async () => {
    const migration = (await loadMigrations()).find((item) => item.version === '0018_meetings.sql');
    for (const table of ['meetings']) expect(migration?.sql).toContain(`CREATE TABLE ${table} `);
    for (const name of ['messages_meeting_summary_key', 'messages_meeting_parent_fkey', 'messages_meeting_shape_check',
      'meetings_parent_org_fkey', 'meetings_room_org_fkey', 'coordinator_runs_source_meeting_check']) {
      expect(migration?.sql).toContain(name);
    }
    expect(migration?.sql).toContain('source_meeting_id uuid REFERENCES meetings(id)');
  });

  test('orders migrations by file name, not directory order', async () => {
    await withSqlDirectory(
      {
        '0002_second.sql': 'select 2;',
        '0010_tenth.sql': 'select 10;',
        '0001_first.sql': 'select 1;',
      },
      async (directory) => {
        const migrations = await loadMigrations(directory);
        expect(migrations.map((item) => item.version)).toEqual([
          '0001_first.sql',
          '0002_second.sql',
          '0010_tenth.sql',
        ]);
      },
    );
  });

  test('rejects files that do not follow the versioned naming scheme', async () => {
    await withSqlDirectory({ '0001_bad-name.sql': 'select 1;' }, async (directory) => {
      await expect(loadMigrations(directory)).rejects.toMatchObject({
        name: 'MigrationError',
        code: 'INVALID_FILE_NAME',
      });
    });
  });

  test('rejects duplicate version prefixes', async () => {
    await withSqlDirectory(
      { '0001_first.sql': 'select 1;', '0001_duplicate.sql': 'select 2;' },
      async (directory) => {
        await expect(loadMigrations(directory)).rejects.toBeInstanceOf(MigrationError);
      },
    );
  });

  test('checksums change when migration content changes', async () => {
    await withSqlDirectory({ '0001_first.sql': 'select 1;' }, async (directory) => {
      const [first] = await loadMigrations(directory);
      await writeFile(join(directory, '0001_first.sql'), 'select 2;');
      const [second] = await loadMigrations(directory);
      expect(first?.checksum).not.toBe(second?.checksum);
    });
  });
});

describe('planMigrations', () => {
  test('returns every migration when the registry is empty', () => {
    const migrations = [migration('0001_a.sql', 'aaa'), migration('0002_b.sql', 'bbb')];
    expect(planMigrations(migrations, [])).toEqual(migrations);
  });

  test('returns no work when every checksum already matches', () => {
    const migrations = [migration('0001_a.sql', 'aaa'), migration('0002_b.sql', 'bbb')];
    const registry = [applied('0001_a.sql', 'aaa'), applied('0002_b.sql', 'bbb')];
    expect(planMigrations(migrations, registry)).toEqual([]);
  });

  test('continues from the first unapplied migration', () => {
    const migrations = [
      migration('0001_a.sql', 'aaa'),
      migration('0002_b.sql', 'bbb'),
      migration('0003_c.sql', 'ccc'),
    ];
    const registry = [applied('0001_a.sql', 'aaa')];
    expect(planMigrations(migrations, registry)).toEqual(migrations.slice(1));
  });

  test('rejects checksum drift for an applied migration', () => {
    expect(() =>
      planMigrations([migration('0001_a.sql', 'changed')], [applied('0001_a.sql', 'original')]),
    ).toThrow(MigrationError);
  });

  test('rejects a registry row whose file is missing', () => {
    expect(() => planMigrations([], [applied('0002_gone.sql', 'bbb')])).toThrow(MigrationError);
  });
});
