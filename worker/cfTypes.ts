import type { R2BindingLike } from "../media/r2RestStore.ts";

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface ScheduledEventLike {
  cron: string;
  scheduledTime: number;
}

export interface DurableObjectIdLike {
  toString(): string;
}

export interface DurableObjectStubLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): DurableObjectIdLike;
  get(id: DurableObjectIdLike): DurableObjectStubLike;
}

export interface DurableObjectStateLike {
  id: DurableObjectIdLike;
  waitUntil(promise: Promise<unknown>): void;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    put<T = unknown>(key: string, value: T): Promise<void>;
    delete(key: string): Promise<boolean>;
  };
}

export interface WorkerEnv {
  MEDIA_CACHE_BUCKET: R2BindingLike;
  COALESCER_DO: DurableObjectNamespaceLike;
  RATE_LIMITER_DO?: DurableObjectNamespaceLike;
  MEDIA_SIGNING_SECRET: string;
  MEDIA_ALLOWED_ORIGINS?: string;
  MEDIA_CDN_BASE_URL?: string;
  MEDIA_CACHE_MAX_BYTES?: string;
  MEDIA_BLOCK_SIZE_BYTES?: string;
  ORIGIN_SHIELD_URL?: string;
  ORIGIN_SHIELD_KEY?: string;
}
