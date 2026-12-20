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

const invitation = pgTable('Invitation', {
  guestId: text().notNull(),
  invitedBy: text().notNull(),
  ownerId: text().notNull(),
});
const membershipRelations = relations(membership, ({ one }) => ({
  member: one(member, { fields: [membership.memberId], references: [member.id] }),
  team: one(team, { fields: [membership.teamId], references: [team.id] }),
}));
const invitationRelations = relations(invitation, ({ one }) => ({
  guest: one(member, { fields: [invitation.guestId], references: [member.id] }),
  team: one(team, { fields: [invitation.ownerId], references: [team.id] }),
}));

test.each([true, false])(
  'Drizzle requires a unique join table regardless of schema order (%s)',
  (reverse) => {
    const first = { invitation };
    const second = { membership };
    const schema = {
      ...(reverse ? { ...second, ...first } : { ...first, ...second }),
      invitationRelations,
      member,
      membershipRelations,
      team,
    };
    expect(() => createDrizzleSourceAdapter({ db, schema, views: [members, memberView] })).toThrow(
      /Team\.members.*(?=.*invitation)(?=.*membership)/i,
    );
    const adapter = createDrizzleSourceAdapter({
      db,
      schema,
      views: [{ manyToMany: { members: invitation }, table: team, view: members }, memberView],
    });
    expect(adapter.getSource(members).relations?.members).toMatchObject({
      kind: 'manyToMany',
      through: { foreignKey: 'guestId', localKey: 'ownerId' },
    });
  },
);

test('Drizzle resolves multiple roles on one join table only with explicit columns', () => {
  const schema = {
    invitation,
    invitationRelations: relations(invitation, ({ one }) => ({
      guest: one(member, { fields: [invitation.guestId], references: [member.id] }),
      inviter: one(member, { fields: [invitation.invitedBy], references: [member.id] }),
      team: one(team, { fields: [invitation.ownerId], references: [team.id] }),
    })),
    member,
    team,
  };
  expect(() => createDrizzleSourceAdapter({ db, schema, views: [members, memberView] })).toThrow(
    /Team\.members.*guest.*inviter/,
  );
  const adapter = createDrizzleSourceAdapter({
    db,
    schema,
    views: [
      {
        manyToMany: {
          members: {
            foreignColumn: invitation.guestId,
            localColumn: invitation.ownerId,
            table: invitation,
          },
        },
        table: team,
        view: members,
      },
      memberView,
    ],
  });
  expect(adapter.getSource(members).relations?.members).toMatchObject({
    through: { foreignKey: 'guestId', localKey: 'ownerId' },
  });
});

test('an explicit direct relation takes priority over unrelated through tables', () => {
  const adapter = createDrizzleSourceAdapter({
    db,
    schema: { member, membership, membershipRelations, team },
    views: [
      {
        relations: { members: { foreignKey: 'teamId', localKey: 'id' } },
        table: team,
        view: members,
      },
      memberView,
    ],
  });
  expect(adapter.getSource(members).relations?.members).toMatchObject({
    foreignKey: 'teamId',
    kind: 'many',
    localKey: 'id',
  });
});

test('a missing configured join cannot fall back to a different table or a direct relation', () => {
  expect(() =>
    createDrizzleSourceAdapter({
      db,
      schema: { member, membership, membershipRelations, team },
      views: [
        {
          manyToMany: { members: invitation },
          relations: { members: { foreignKey: 'id', localKey: 'id' } },
          table: team,
          view: members,
        },
        memberView,
      ],
    }),
  ).toThrow(/No matching Drizzle join found for Team.members/);
});

test('Drizzle still infers a unique join when a different table has an unrelated composite key', () => {
  const adapter = createDrizzleSourceAdapter({
    db,
    schema: {
      invitation,
      invitationRelations: relations(invitation, ({ one }) => ({
        team: one(team, {
          fields: [invitation.ownerId, invitation.guestId],
          references: [team.id, team.tenantId],
        }),
      })),
      member,
      membership,
      membershipRelations,
      team,
    },
    views: [members, memberView],
  });
  expect(adapter.getSource(members).relations?.members).toMatchObject({
    kind: 'manyToMany',
    through: { foreignKey: 'memberId', localKey: 'teamId' },
  });
});

test('a shared parent with inverse relations is not a join table', () => {
  const tenant = pgTable('Tenant', { id: text().notNull() });
  const schema = {
    member,
    memberRelations: relations(member, ({ one }) => ({
      tenant: one(tenant, { fields: [member.tenantId], references: [tenant.id] }),
    })),
    membership,
    membershipRelations,
    team,
    teamRelations: relations(team, ({ one }) => ({
      tenant: one(tenant, { fields: [team.tenantId], references: [tenant.id] }),
    })),
    tenant,
    tenantRelations: relations(tenant, ({ many }) => ({
      members: many(member),
      teams: many(team),
    })),
  };
  const adapter = createDrizzleSourceAdapter({ db, schema, views: [members, memberView] });
  expect(adapter.getSource(members).relations?.members).toMatchObject({
    through: { foreignKey: 'memberId', localKey: 'teamId' },
  });
});
