import { AppError } from './errors.js';

const MAX_INT4 = 2_147_483_647;

export function parseId(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INT4) throw new AppError(400, 'invalid_id');
  return n;
}

export function parseHoldBody(body: unknown): { userId: string; quantity: number } {
  const b = (body ?? {}) as Record<string, unknown>;
  const { userId, quantity } = b;
  if (typeof userId !== 'string' || userId.trim() === '' || userId.length > 64) {
    throw new AppError(400, 'invalid_user_id');
  }
  if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > 10) {
    throw new AppError(400, 'invalid_quantity');
  }
  return { userId: userId.trim(), quantity: quantity as number };
}

export function parseIdempotencyKey(header: string | undefined): string {
  if (!header || header.trim() === '' || header.length > 128) {
    throw new AppError(400, 'idempotency_key_required');
  }
  return header.trim();
}
