'use server';

import { refresh } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { api, ApiError, apiWithToken, SESSION, walletMode } from './api';
import { cleanAmount, isAmount } from './format';

// Every action goes through api(), which needs the owner's cookie, and the API checks ownership again.

export interface Result {
  error?: string;
  done?: string;
  /** A new agent's token. Shown once. */
  token?: string;
}

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

async function attempt(work: () => Promise<Result>): Promise<Result> {
  let result: Result;
  try {
    result = await work();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error; // includes the redirect to /login
    result = { error: error.message };
  }
  refresh();
  return result;
}

export async function signIn(form: FormData): Promise<Result> {
  const token = text(form, 'token');
  if (!/^awo_[\w-]{20,}$/.test(token)) return { error: 'That is not an owner token. It starts with awo_.' };
  const tokenMode = token.startsWith('awo_live_') ? 'live' : 'test';
  const mode = await walletMode();
  if (mode && mode !== tokenMode) return { error: `That is a ${tokenMode} token, but this dashboard is in ${mode} mode.` };
  try {
    if ((await apiWithToken(token, '/payees')) === 'unauthorized') return { error: 'This token was not recognised.' };
  } catch (error) {
    if (error instanceof ApiError) return { error: 'Purseline is not answering. Check that its API is running.' };
    throw error;
  }
  (await cookies()).set(SESSION, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: (await headers()).get('x-forwarded-proto') === 'https',
    path: '/',
    maxAge: 12 * 60 * 60,
  });
  redirect('/');
}

export async function signOut(): Promise<void> {
  (await cookies()).delete(SESSION);
  redirect('/login');
}

export async function decide(form: FormData): Promise<Result> {
  const decision = text(form, 'decision');
  return attempt(async () => {
    const result = await api<{ status: string; reasons: { message: string }[] }>(
      `/approvals/${encodeURIComponent(text(form, 'id'))}/decision`, 'POST', { decision },
    );
    if (decision === 'deny') return { done: 'Denied. The payment will not be made.' };
    if (result.status === 'processing' || result.status === 'succeeded') return { done: 'Approved and sent.' };
    return { error: `Not paid. ${result.reasons.map((r) => r.message).join(' ')}` };
  });
}

export async function createAgent(form: FormData): Promise<Result> {
  return attempt(async () => {
    const { token } = await api<{ token: string }>('/agents', 'POST', { name: text(form, 'name') });
    return { token };
  });
}

export async function setAgentStatus(form: FormData): Promise<Result> {
  const path = `/agents/${encodeURIComponent(text(form, 'id'))}`;
  const status = text(form, 'status');
  return attempt(async () => {
    if (status === 'revoked') await api(`${path}/revoke`, 'POST');
    else await api(path, 'PATCH', { status });
    return {};
  });
}

const AMOUNTS = {
  approval_threshold: 'Ask me above',
  per_payment_cap: 'Never pay more than',
  daily_budget: 'Daily budget',
  monthly_budget: 'Monthly budget',
};

export async function setPolicy(form: FormData): Promise<Result> {
  for (const [name, label] of Object.entries(AMOUNTS)) {
    if (!isAmount(cleanAmount(form.get(name)))) return { error: `"${label}" must be an amount, like 500,000.` };
  }
  return attempt(async () => {
    await api(`/agents/${encodeURIComponent(text(form, 'id'))}/policy`, 'PUT', {
      currency: 'NGN',
      per_payment_cap: cleanAmount(form.get('per_payment_cap')),
      approval_threshold: cleanAmount(form.get('approval_threshold')),
      daily_budget: cleanAmount(form.get('daily_budget')),
      monthly_budget: cleanAmount(form.get('monthly_budget')),
      max_payments_per_hour: Number(text(form, 'max_payments_per_hour')),
    });
    return { done: 'Limits saved.' };
  });
}

export async function addPayee(form: FormData): Promise<Result> {
  return attempt(async () => {
    const payee = await api<{ verified_name: string; provider_name: string }>('/payees', 'POST', {
      name: text(form, 'name'),
      bank_code: text(form, 'bank_code'),
      account_number: text(form, 'account_number'),
      currency: 'NGN',
      provider: text(form, 'provider') || undefined,
    });
    return { done: `${payee.provider_name} says this account belongs to ${payee.verified_name}. If that is right, allow it above.` };
  });
}

export async function setPayeeProvider(form: FormData): Promise<Result> {
  return attempt(async () => {
    await api(`/payees/${encodeURIComponent(text(form, 'id'))}/provider`, 'PUT', { provider: text(form, 'provider') });
    return { done: 'Changed. Check the account name, then allow it again.' };
  });
}

export async function decidePayee(form: FormData): Promise<Result> {
  const decision = text(form, 'decision');
  return attempt(async () => {
    await api(`/payee-requests/${encodeURIComponent(text(form, 'id'))}/decision`, 'POST', { decision });
    return { done: decision === 'accept' ? 'Allowed. Agents can pay this account within their limits.' : 'Refused. No agent can pay it.' };
  });
}

export async function allowPayee(form: FormData): Promise<Result> {
  return attempt(async () => {
    const allowlisted = text(form, 'allowlisted') === 'true';
    await api(`/payees/${encodeURIComponent(text(form, 'id'))}`, 'PATCH', { allowlisted });
    return {};
  });
}
