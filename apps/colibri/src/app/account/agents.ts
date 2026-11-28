import { AccountError } from './session.ts';

export interface AgentGrant {
  id: string;
  name: string;
  kind: 'oauth' | 'token';
  createdAt: number;
  lastUsedAt: number | null;
}

interface Consent {
  clientName: string;
  householdName: string;
  memberName: string;
}

async function call<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(
    `/api${path}`,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new AccountError(data.error ?? 'failed');
  return data;
}

export const loadConsent = (query: string) => call<Consent>(`/oauth/request${query}`);
export const answerConsent = (query: string, approve: boolean) =>
  call<{ redirect: string }>('/oauth/approve', {
    ...Object.fromEntries(new URLSearchParams(query)),
    approve,
  });
export const listAgents = () => call<AgentGrant[]>('/agents');
export const createAgentToken = (name: string) =>
  call<{ token: string; url: string }>('/agents/token', { name });
export const revokeAgent = (id: string) => call<{ ok: true }>('/agents/revoke', { id });
