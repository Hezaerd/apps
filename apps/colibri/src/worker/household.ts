import { and, count, eq, gt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { z } from 'zod';

import { memberIdSchema } from '../shared/records.ts';
import type { Homes, SignedInUser } from './auth.ts';
import { HttpError, answering, newCode, normalizeCode, readJson } from './http.ts';
import {
  agentGrants,
  credentials,
  households,
  invites,
  oauthCodes,
  sessions,
  users,
} from './schema.ts';

/** Members one household can hold. */
export const HOUSEHOLD_SIZE = 6;

/** How long an invitation stays valid after it is made. */
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;

type Database = DrizzleD1Database;
type Invite = typeof invites.$inferSelect;

export async function householdIsFull(db: Database, householdId: string): Promise<boolean> {
  const row = await db
    .select({ members: count() })
    .from(users)
    .where(eq(users.householdId, householdId))
    .get();
  return (row?.members ?? 0) >= HOUSEHOLD_SIZE;
}

/** The invitation a typed or scanned code names, while it is still valid. */
export async function liveInvite(db: Database, code: string): Promise<Invite | undefined> {
  return db
    .select()
    .from(invites)
    .where(and(eq(invites.code, normalizeCode(code)), gt(invites.expiresAt, Date.now())))
    .get();
}

export async function liveInviteOf(db: Database, householdId: string): Promise<Invite | undefined> {
  return db
    .select()
    .from(invites)
    .where(and(eq(invites.householdId, householdId), gt(invites.expiresAt, Date.now())))
    .get();
}

/** Stored without its dash, shown with it. */
function shown(invite: Invite): { code: string; expiresAt: number } {
  return {
    code: `${invite.code.slice(0, 4)}-${invite.code.slice(4)}`,
    expiresAt: invite.expiresAt,
  };
}

const renameSchema = z.object({ name: z.string().trim().min(1).max(40) });
const removeSchema = z.object({ memberId: memberIdSchema });

/**
 * Handles `/api/household*` for a signed-in member: reading the household, inviting, and the
 * owner's own powers (revoking the invitation, renaming, removing a member).
 */
export async function handleHousehold(
  request: Request,
  env: Env,
  user: SignedInUser,
  homes: Homes,
  route: string,
): Promise<Response> {
  const db = drizzle(env.DB);
  return answering(async () => {
    const household = await db
      .select()
      .from(households)
      .where(eq(households.id, user.householdId))
      .get();
    if (!household) throw new HttpError(404, 'no_household');
    const ownerOnly = () => {
      if (household.ownerId !== user.userId) throw new HttpError(403, 'owner_only');
    };

    switch (route) {
      case 'GET /api/household': {
        const invite = await liveInviteOf(db, household.id);
        return Response.json({
          name: household.name,
          ownerId: household.ownerId,
          timeZone: await homes(household.id).getTimeZone(),
          invite: invite ? shown(invite) : null,
        });
      }

      // Every member may invite. A household has one invitation at a time, so asking again
      // shows the one already shared instead of making it stop working.
      case 'POST /api/household/invite': {
        if (await householdIsFull(db, household.id)) throw new HttpError(403, 'household_full');
        let invite = await liveInviteOf(db, household.id);
        if (!invite) {
          const fresh = {
            householdId: household.id,
            code: normalizeCode(newCode(2)),
            createdBy: user.userId,
            expiresAt: Date.now() + INVITE_MS,
          };
          await db
            .insert(invites)
            .values(fresh)
            .onConflictDoUpdate({ target: invites.householdId, set: fresh });
          invite = fresh;
        }
        return Response.json({ invite: shown(invite) });
      }

      case 'POST /api/household/invite/revoke': {
        ownerOnly();
        await db.delete(invites).where(eq(invites.householdId, household.id));
        return Response.json({ ok: true });
      }

      case 'POST /api/household/rename': {
        ownerOnly();
        const body = renameSchema.safeParse(await readJson(request));
        if (!body.success) throw new HttpError(400, 'bad_request');
        await db
          .update(households)
          .set({ name: body.data.name })
          .where(eq(households.id, household.id));
        return Response.json({ name: body.data.name });
      }

      case 'POST /api/household/remove': {
        ownerOnly();
        const body = removeSchema.safeParse(await readJson(request));
        if (!body.success) throw new HttpError(400, 'bad_request');
        const { memberId } = body.data;
        if (memberId === user.userId) throw new HttpError(403, 'owner_stays');
        const member = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, memberId), eq(users.householdId, household.id)))
          .get();
        if (!member) throw new HttpError(404, 'unknown_member');
        // The household lets go first: if that fails, the member is still whole and the owner can
        // try again. The other way round would leave a name on every device that nothing removes.
        await homes(household.id).removeMember(memberId);
        await db.batch([
          db.delete(sessions).where(eq(sessions.userId, memberId)),
          db.delete(credentials).where(eq(credentials.userId, memberId)),
          db.delete(agentGrants).where(eq(agentGrants.userId, memberId)),
          db.delete(oauthCodes).where(eq(oauthCodes.userId, memberId)),
          db.delete(users).where(eq(users.id, memberId)),
        ]);
        return Response.json({ ok: true });
      }

      default:
        throw new HttpError(404, 'not_found');
    }
  });
}
