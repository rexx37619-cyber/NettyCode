import { randomUUID } from 'node:crypto'
import type { AppEvent, ApprovalChoice, ApprovalRequest, ApprovalResponse } from '@shared/types'

interface PendingApproval {
  streamId: string
  resolve: (result: { choice: ApprovalChoice; selectedHunks?: number[] }) => void
  emit: (event: AppEvent) => void
}

const pending = new Map<string, PendingApproval>()
const sessionGrants = new Set<string>()

export function hasSessionGrant(key: string): boolean {
  return sessionGrants.has(key)
}

export function addSessionGrant(key: string): void {
  sessionGrants.add(key)
}

export function clearSessionGrants(): void {
  sessionGrants.clear()
}

export function requestApproval(
  streamId: string,
  payload: Omit<ApprovalRequest, 'approvalId' | 'streamId'>,
  signal: AbortSignal,
  emit: (event: AppEvent) => void
): Promise<{ choice: ApprovalChoice; selectedHunks?: number[] }> {
  const approvalId = randomUUID()
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve({ choice: 'deny' })
      return
    }
    const onAbort = (): void => {
      pending.delete(approvalId)
      emit({ type: 'agent:approval-resolved', streamId, approvalId, choice: 'deny' })
      resolve({ choice: 'deny' })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    pending.set(approvalId, {
      streamId,
      emit,
      resolve: (result) => {
        signal.removeEventListener('abort', onAbort)
        resolve(result)
      }
    })
    emit({
      type: 'agent:approval-request',
      streamId,
      approval: { ...payload, approvalId, streamId }
    })
  })
}

export function resolveApproval(response: ApprovalResponse): void {
  const entry = pending.get(response.approvalId)
  if (!entry) return
  pending.delete(response.approvalId)
  entry.emit({
    type: 'agent:approval-resolved',
    streamId: entry.streamId,
    approvalId: response.approvalId,
    choice: response.choice
  })
  entry.resolve({ choice: response.choice, selectedHunks: response.selectedHunks })
}

export function denyAllForStream(streamId: string): void {
  for (const [approvalId, entry] of pending) {
    if (entry.streamId !== streamId) continue
    pending.delete(approvalId)
    entry.resolve({ choice: 'deny' })
  }
}