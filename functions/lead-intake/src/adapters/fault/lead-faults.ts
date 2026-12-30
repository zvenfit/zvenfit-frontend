import { QueueReadUnavailableError } from '../../notification/queue-read-unavailable';

import type { ClaimedLead, LeadStore } from '../../types';

// Fault-injection storage of the isolated stand (#124). Nothing is stored and no
// YDB is contacted: each store fails at one fixed point, so the unchanged handler
// and retry worker write the production record of that branch.
function faultError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

const emptyStore: LeadStore = {
  async saveLead() {
    return { created: true, telegramStatus: 'sent' };
  },
  async claimForTelegram() {
    return null;
  },
  async markTelegramDelivered() {},
  async markTelegramFailed() {},
  async listTelegramCandidates() {
    return [];
  },
  async getTelegramQueueHealth() {
    return { pendingCount: 0, oldestPendingAgeSeconds: 0 };
  },
};

// Empty queue: a normal pass, the negative control of the stand.
export function createEmptyLeadStore(): LeadStore {
  return emptyStore;
}

// The lead cannot be saved → HTTP 503 and lead_storage_error.
export function createUnavailableLeadStore(): LeadStore {
  return {
    ...emptyStore,
    async saveLead() {
      throw faultError('stand_storage_fault');
    },
  };
}

// The queue cannot be read → a deferred pass and retry_worker_deferred.
export function createUnreadableQueueStore(): LeadStore {
  return {
    ...emptyStore,
    async listTelegramCandidates() {
      throw new QueueReadUnavailableError(faultError('stand_queue_fault'));
    },
  };
}

// One queued lead already on its last delivery attempt.
export function createLastAttemptStore(lead: ClaimedLead): LeadStore {
  return {
    ...emptyStore,
    async listTelegramCandidates() {
      return [lead.leadId];
    },
    async claimForTelegram() {
      return lead;
    },
  };
}

// Telegram rejects the message; no request leaves the function.
export async function rejectNotification(): Promise<void> {
  throw faultError('stand_telegram_fault');
}
