/**
 * The household's own details, which live on the server rather than in the synced collections:
 * its name, its owner and its invitation. Every call needs the network.
 */
import { encode } from 'uqr';

import type { MemberId } from '../../shared/records.ts';
import { AccountError } from './session.ts';

export interface Invite {
  code: string;
  expiresAt: number;
}

export interface HouseholdInfo {
  name: string;
  ownerId: MemberId;
  timeZone: string;
  invite: Invite | null;
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/household${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new AccountError(data.error ?? 'failed');
  return data;
}

export const loadHousehold = () => call<HouseholdInfo>('');

/** The household's invitation, made on first ask and shown again after that. */
export const invite = async () => (await call<{ invite: Invite }>('/invite', {})).invite;

export const revokeInvite = () => call<{ ok: true }>('/invite/revoke', {});

export const renameHousehold = async (name: string) =>
  (await call<{ name: string }>('/rename', { name })).name;

export const removeMember = (memberId: MemberId) => call<{ ok: true }>('/remove', { memberId });

/** The address that opens the join form with the code already filled in. */
export function inviteLink(code: string): string {
  return new URL(`/rejoindre/${encodeURIComponent(code)}`, location.origin).href;
}

/**
 * The QR code of `text` as an SVG image URL: black on white in every theme, which phone cameras
 * read best, with the standard four-module margin.
 */
export function qrImage(text: string): string {
  const { size, data } = encode(text, { ecc: 'M', border: 4 });
  let path = '';
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    }),
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
