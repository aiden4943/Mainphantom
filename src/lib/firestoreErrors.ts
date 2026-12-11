import { auth } from './firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function friendlyErrorMessage(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw || '');
  const lower = msg.toLowerCase();
  if (lower.includes('missing or insufficient permissions') || lower.includes('permission-denied')) {
    return 'You do not have permission for this action right now. Please refresh or sign in again.';
  }
  if (lower.includes('signal not found')) {
    return 'This trading signal is no longer active.';
  }
  if (lower.includes('approved community membership required')) {
    return 'Community admin approval is required for full community access.';
  }
  if (lower.includes('quota exceeded')) {
    return 'Service is temporarily busy. Please try again in a moment.';
  }
  if (lower.includes('network') || lower.includes('offline') || lower.includes('failed to fetch')) {
    return 'Connection looks unstable. Showing cached data while reconnecting.';
  }
  return msg || 'Something went wrong. Please try again.';
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  silent = true
): void {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore operation notice:', JSON.stringify(errInfo));
  if (!silent) {
    throw new Error(friendlyErrorMessage(error));
  }
}
