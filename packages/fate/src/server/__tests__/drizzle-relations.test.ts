import { relations } from 'drizzle-orm';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, test } from 'vite-plus/test';
import { count, dataView, list, memo } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';

const db = {
  select: () => {
    throw new Error('Unexpected query during registration.');
  },
};
const team = pgTable('Team', { id: text().notNull(), tenantId: text().notNull() });
const member = pgTable('Member', {
  id: text().notNull(),
  teamId: text().notNull(),
  tenantId: text().notNull(),
});
type Row = { id: string };
const teamView = dataView<Row>('Team')({ id: true });
const memberView = dataView<Row>('Member')({ id: true });
const members = dataView<Row & { members: Array<Row> }>('Team')({
  id: true,
  members: list(memberView),
});

const membership = pgTable('Membership', {
  memberId: text().notNull(),
  teamId: text().notNull(),
  tenantId: text().notNull(),
});

test('Drizzle rejects composite keys for both directions of a relation and hidden counts', () => {
  const schema = {
    member,
    memberRelations: relations(member, ({ one }) => ({
      team: one(team, {
        fields: [member.tenantId, member.teamId],
        references: [team.tenantId, team.id],
      }),
    })),
    team,
    teamRelations: relations(team, ({ many }) => ({ members: many(member) })),
  };
  const owner = dataView<Row & { team: Row }>('Member')({ id: true, team: teamView });
  const summary = dataView<Row & { total: number }>('Team')({
    id: true,
    total: memo({ resolve: () => 0, select: { total: count('members') } }),
  });

  expect(() => createDrizzleSourceAdapter({ db, schema, views: [owner, teamView] })).toThrow(
    /Member.team.*single-column/,
  );
  for (const view of [members, summary]) {
    expect(() => createDrizzleSourceAdapter({ db, schema, views: [view, memberView] })).toThrow(
      /Team.members.*single-column/,
    );
  }
});

test.each(['team', 'member'])('Drizzle rejects a composite %s key on a join table', (side) => {
  const schema = {
    member,
    membership,
    membershipRelations: relations(membership, ({ one }) => ({
      member:
        side === 'member'
          ? one(member, {
              fields: [membership.tenantId, membership.memberId],
              references: [member.tenantId, member.id],
            })
          : one(member, { fields: [membership.memberId], references: [member.id] }),
      team:
        side === 'team'
          ? one(team, {
              fields: [membership.tenantId, membership.teamId],
              references: [team.tenantId, team.id],
            })
          : one(team, { fields: [membership.teamId], references: [team.id] }),
    })),
    team,
  };
  expect(() => createDrizzleSourceAdapter({ db, schema, views: [members, memberView] })).toThrow(
    /Membership\.(member|team).*single-column/,
  );
});
