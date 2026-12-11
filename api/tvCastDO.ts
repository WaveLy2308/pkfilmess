import { DurableObject } from "cloudflare:workers";
import type {
  TvCastStore,
  TvSessionDeleteResult,
  TvSessionSyncInput,
  TvSessionSyncResult,
  TvSessionUpsertInput,
  TvSessionUpsertResult
} from "../tvCastStore.js";

export interface TvCastEnv {
  TV_SESSIONS: DurableObjectNamespace;
  TV_REGISTRY: DurableObjectNamespace;
}

interface RegistryRecord {
  pairCode: string;
  ownerUserId: string;
  roomId: string;
  tvConnected: number;
  updatedAt: number;
}

interface PersistedTvSession {
  pairCode: string;
  ownerUserId: string;
  roomId: string;
  roomCode: string;
  roomName: string;
  mediaState: any;
  messages: any[];
  pollVotesByMsg: Record<string, any[]>;
  createdAt: number;
  updatedAt: number;
}

const TV_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_IDLE_TTL_MS = 4 * 60 * 60 * 1000;
const encoder = new TextEncoder();

function randomPairCode(existingCodes: Set<string>): string {
  const buf = new Uint8Array(6);
  for (let attempt = 0; attempt < 25; attempt++) {
    crypto.getRandomValues(buf);
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += TV_CODE_CHARS[buf[i] % TV_CODE_CHARS.length];
    }
    if (!existingCodes.has(code)) return code;
  }
  crypto.getRandomValues(buf);
  return `TV${Array.from(buf.slice(0, 2), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

export class TvCastRegistry extends DurableObject<TvCastEnv> {
  private byPairCode: Record<string, RegistryRecord> | null = null;
  private byOwnerRoom: Record<string, string> | null = null;

  private async ensureLoaded(): Promise<{
    byPairCode: Record<string, RegistryRecord>;
    byOwnerRoom: Record<string, string>;
  }> {
    if (!this.byPairCode || !this.byOwnerRoom) {
      this.byPairCode = (await this.ctx.storage.get<Record<string, RegistryRecord>>("byPairCode")) || {};
      this.byOwnerRoom = (await this.ctx.storage.get<Record<string, string>>("byOwnerRoom")) || {};
    }
    return { byPairCode: this.byPairCode, byOwnerRoom: this.byOwnerRoom };
  }

  private async persist(): Promise<void> {
    if (!this.byPairCode || !this.byOwnerRoom) return;
    await this.ctx.storage.put({
      byPairCode: this.byPairCode,
      byOwnerRoom: this.byOwnerRoom
    });
  }

  private pruneExpired(
    byPairCode: Record<string, RegistryRecord>,
    byOwnerRoom: Record<string, string>
  ): boolean {
    const now = Date.now();
    let changed = false;
    for (const [code, rec] of Object.entries(byPairCode)) {
      if (rec.tvConnected === 0 && now - rec.updatedAt > SESSION_IDLE_TTL_MS) {
        delete byPairCode[code];
        const ownerKey = `${rec.ownerUserId}:${rec.roomId}`;
        if (byOwnerRoom[ownerKey] === code) {
          delete byOwnerRoom[ownerKey];
        }
        changed = true;
      }
    }
    return changed;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { byPairCode, byOwnerRoom } = await this.ensureLoaded();
    let dirty = this.pruneExpired(byPairCode, byOwnerRoom);

    if (request.method === "POST" && url.pathname === "/allocate-or-get") {
      const body = (await request.json()) as { ownerUserId: string; roomId: string };
      const ownerKey = `${body.ownerUserId}:${body.roomId}`;
      const existingCode = byOwnerRoom[ownerKey];
      if (existingCode && byPairCode[existingCode]) {
        byPairCode[existingCode].updatedAt = Date.now();
        await this.persist();
        return Response.json({ pairCode: existingCode, isNew: false });
      }

      // Enforce reasonable cap (evict oldest idle entry if > 1000)
      const allEntries = Object.values(byPairCode);
      if (allEntries.length >= 1000) {
        allEntries.sort((a, b) => a.updatedAt - b.updatedAt);
        const oldest = allEntries.find((e) => e.tvConnected === 0) || allEntries[0];
        if (oldest) {
          delete byPairCode[oldest.pairCode];
          delete byOwnerRoom[`${oldest.ownerUserId}:${oldest.roomId}`];
        }
      }

      const pairCode = randomPairCode(new Set(Object.keys(byPairCode)));
      byPairCode[pairCode] = {
        pairCode,
        ownerUserId: body.ownerUserId,
        roomId: body.roomId,
        tvConnected: 0,
        updatedAt: Date.now()
      };
      byOwnerRoom[ownerKey] = pairCode;
      await this.persist();
      return Response.json({ pairCode, isNew: true });
    }

    if (request.method === "POST" && url.pathname === "/update-stats") {
      const body = (await request.json()) as Partial<RegistryRecord> & { pairCode: string };
      const code = String(body.pairCode || "").toUpperCase();
      if (code) {
        const prev = byPairCode[code];
        const ownerUserId = body.ownerUserId || prev?.ownerUserId || "";
        const roomId = body.roomId || prev?.roomId || "";
        byPairCode[code] = {
          pairCode: code,
          ownerUserId,
          roomId,
          tvConnected: Math.max(0, Number(body.tvConnected ?? prev?.tvConnected ?? 0)),
          updatedAt: Number(body.updatedAt || Date.now())
        };
        if (ownerUserId && roomId) {
          byOwnerRoom[`${ownerUserId}:${roomId}`] = code;
        }
        await this.persist();
      }
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/remove") {
      const body = (await request.json()) as { pairCode: string };
      const code = String(body.pairCode || "").toUpperCase();
      const prev = byPairCode[code];
      if (prev) {
        delete byPairCode[code];
        const ownerKey = `${prev.ownerUserId}:${prev.roomId}`;
        if (byOwnerRoom[ownerKey] === code) {
          delete byOwnerRoom[ownerKey];
        }
        await this.persist();
      } else if (dirty) {
        await this.persist();
      }
      return Response.json({ ok: true });
    }

    if (request.method === "GET" && url.pathname === "/room-viewers") {
      if (dirty) await this.persist();
      const counts: Record<string, number> = {};
      for (const rec of Object.values(byPairCode)) {
        if (rec.roomId && rec.tvConnected > 0) {
          counts[rec.roomId] = (counts[rec.roomId] || 0) + rec.tvConnected;
        }
      }
      return Response.json({ counts });
    }

    if (request.method === "GET" && url.pathname === "/room-codes") {
      if (dirty) await this.persist();
      const roomId = url.searchParams.get("roomId") || "";
      const codes = Object.values(byPairCode)
        .filter((r) => r.roomId === roomId)
        .map((r) => r.pairCode);
      return Response.json({ codes });
    }

    if (dirty) await this.persist();
    return new Response("Not Found", { status: 404 });
  }
}

interface SseClient {
  id: string;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  pingTimer: ReturnType<typeof setInterval>;
  closed: boolean;
}

export class TvCastSession extends DurableObject<TvCastEnv> {
  private clients = new Map<string, SseClient>();

  private async updateRegistryStats(session: PersistedTvSession | null, deleted = false): Promise<void> {
    try {
      const regStub = this.env.TV_REGISTRY.get(this.env.TV_REGISTRY.idFromName("global"));
      if (deleted || !session) {
        if (session?.pairCode) {
          await regStub.fetch("https://tv-registry/remove", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pairCode: session.pairCode })
          });
        }
        return;
      }
      await regStub.fetch("https://tv-registry/update-stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pairCode: session.pairCode,
          ownerUserId: session.ownerUserId,
          roomId: session.roomId,
          tvConnected: this.clients.size,
          updatedAt: session.updatedAt
        })
      });
    } catch {
      // non-fatal stats update failure
    }
  }

  private removeClient(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;
    client.closed = true;
    clearInterval(client.pingTimer);
    this.clients.delete(clientId);
    try {
      client.writer.close().catch(() => {});
    } catch {}
  }

  private async writeToClient(client: SseClient, text: string): Promise<void> {
    if (client.closed) return;
    try {
      await client.writer.write(encoder.encode(text));
    } catch {
      this.removeClient(client.id);
    }
  }

  private async broadcastEvent(eventName: string, data: unknown): Promise<void> {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    const list = Array.from(this.clients.values());
    await Promise.allSettled(list.map((c) => this.writeToClient(c, payload)));
  }

  private async closeAllClients(): Promise<void> {
    const list = Array.from(this.clients.values());
    for (const c of list) {
      c.closed = true;
      clearInterval(c.pingTimer);
      this.clients.delete(c.id);
      try {
        await c.writer.close();
      } catch {}
    }
  }

  async alarm(): Promise<void> {
    const session = await this.ctx.storage.get<PersistedTvSession>("session");
    if (!session) return;
    if (this.clients.size === 0 && Date.now() - session.updatedAt >= SESSION_IDLE_TTL_MS - 60_000) {
      await this.ctx.storage.delete("session");
      await this.updateRegistryStats(session, true);
      return;
    }
    await this.ctx.storage.setAlarm(Date.now() + SESSION_IDLE_TTL_MS);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/upsert") {
      const body = (await request.json()) as TvSessionUpsertInput & { pairCode: string };
      const existing = await this.ctx.storage.get<PersistedTvSession>("session");
      const now = Date.now();

      if (existing) {
        existing.roomName = body.roomName;
        if (body.mediaState) existing.mediaState = body.mediaState;
        if (body.hasMessagesArray) existing.messages = body.messages;
        existing.pollVotesByMsg = body.pollVotesByMsg;
        existing.updatedAt = now;
        await this.ctx.storage.put("session", existing);
        await this.ctx.storage.setAlarm(now + SESSION_IDLE_TTL_MS);

        await this.broadcastEvent("sync", {
          roomCode: existing.roomCode,
          roomName: existing.roomName,
          mediaState: existing.mediaState,
          messages: existing.messages,
          pollVotesByMsg: existing.pollVotesByMsg
        });
        await this.updateRegistryStats(existing);
        return Response.json({ pairCode: existing.pairCode, tvConnected: this.clients.size });
      }

      const session: PersistedTvSession = {
        pairCode: body.pairCode,
        ownerUserId: body.ownerUserId,
        roomId: body.roomId,
        roomCode: body.roomCode,
        roomName: body.roomName,
        mediaState: body.mediaState,
        messages: body.messages,
        pollVotesByMsg: body.pollVotesByMsg,
        createdAt: now,
        updatedAt: now
      };
      await this.ctx.storage.put("session", session);
      await this.ctx.storage.setAlarm(now + SESSION_IDLE_TTL_MS);
      await this.updateRegistryStats(session);
      return Response.json({ pairCode: session.pairCode, tvConnected: this.clients.size });
    }

    if (request.method === "POST" && url.pathname === "/sync") {
      const body = (await request.json()) as TvSessionSyncInput;
      const session = await this.ctx.storage.get<PersistedTvSession>("session");
      if (!session) {
        return Response.json({ status: 404, error: "Sessão da TV expirada ou encerrada." }, { status: 404 });
      }
      if (session.ownerUserId !== body.callerUserId) {
        return Response.json(
          { status: 403, error: "Sem permissão para atualizar esta sessão de TV." },
          { status: 403 }
        );
      }

      if (body.roomName) session.roomName = body.roomName;
      if (body.hasMediaState) session.mediaState = body.mediaState;
      if (body.hasMessages && Array.isArray(body.messages)) session.messages = body.messages;
      if (body.hasPollVotes && body.pollVotesByMsg) session.pollVotesByMsg = body.pollVotesByMsg;
      session.updatedAt = Date.now();

      await this.ctx.storage.put("session", session);
      await this.ctx.storage.setAlarm(session.updatedAt + SESSION_IDLE_TTL_MS);

      await this.broadcastEvent("sync", {
        roomCode: session.roomCode,
        roomName: session.roomName,
        mediaState: session.mediaState,
        messages: session.messages,
        pollVotesByMsg: session.pollVotesByMsg
      });
      await this.updateRegistryStats(session);

      return Response.json({ status: 200, ok: true, tvConnected: this.clients.size });
    }

    if (request.method === "POST" && url.pathname === "/close") {
      const body = (await request.json()) as {
        callerUserId?: string;
        hasAccessToken?: boolean;
        forceAdmin?: boolean;
        reason?: string;
      };
      const session = await this.ctx.storage.get<PersistedTvSession>("session");
      if (!session) {
        return Response.json({ status: 200, ok: true });
      }
      if (!body.forceAdmin) {
        if (!body.hasAccessToken) {
          return Response.json({ status: 401, error: "Não autenticado." }, { status: 401 });
        }
        if (session.ownerUserId !== body.callerUserId) {
          return Response.json({ status: 403, error: "Sem permissão." }, { status: 403 });
        }
      }

      await this.broadcastEvent("closed", {
        reason: body.reason || "Transmissão encerrada pelo celular."
      });
      await this.closeAllClients();
      await this.ctx.storage.delete("session");
      try {
        await this.ctx.storage.deleteAlarm();
      } catch {}
      await this.updateRegistryStats(session, true);
      return Response.json({ status: 200, ok: true });
    }

    if (request.method === "GET" && url.pathname === "/stream") {
      const session = await this.ctx.storage.get<PersistedTvSession>("session");
      if (!session) {
        return Response.json(
          { error: "Código da TV não encontrado ou sessão expirada." },
          {
            status: 404,
            headers: { "Cache-Control": "no-store" }
          }
        );
      }

      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const clientId = crypto.randomUUID();

      const client: SseClient = {
        id: clientId,
        writer,
        closed: false,
        pingTimer: setInterval(() => {
          void this.writeToClient(client, ": ping\n\n");
        }, 20_000)
      };

      this.clients.set(clientId, client);
      session.updatedAt = Date.now();
      await this.ctx.storage.put("session", session);
      await this.ctx.storage.setAlarm(session.updatedAt + SESSION_IDLE_TTL_MS);

      const initPayload = {
        pairCode: session.pairCode,
        roomCode: session.roomCode,
        roomName: session.roomName,
        mediaState: session.mediaState,
        messages: session.messages,
        pollVotesByMsg: session.pollVotesByMsg
      };

      this.ctx.waitUntil(
        (async () => {
          await this.writeToClient(client, `event: init\ndata: ${JSON.stringify(initPayload)}\n\n`);
          await this.updateRegistryStats(session);
        })()
      );

      request.signal.addEventListener(
        "abort",
        () => {
          this.removeClient(clientId);
          this.ctx.waitUntil(this.updateRegistryStats(session));
        },
        { once: true }
      );

      return new Response(readable, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no"
        }
      });
    }

    return new Response("Not Found", { status: 404 });
  }
}

export function createDurableObjectTvCastStore(getEnvBindings: () => TvCastEnv | null): TvCastStore {
  const getBindingsOrThrow = (): TvCastEnv => {
    const b = getEnvBindings();
    if (!b?.TV_REGISTRY || !b?.TV_SESSIONS) {
      throw new Error("Durable Objects TV_REGISTRY / TV_SESSIONS não configurados.");
    }
    return b;
  };

  return {
    async upsertSession(input: TvSessionUpsertInput): Promise<TvSessionUpsertResult> {
      const b = getBindingsOrThrow();
      const regStub = b.TV_REGISTRY.get(b.TV_REGISTRY.idFromName("global"));
      const allocRes = await regStub.fetch("https://tv-registry/allocate-or-get", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerUserId: input.ownerUserId, roomId: input.roomId })
      });
      const allocData = (await allocRes.json()) as { pairCode: string };
      const pairCode = String(allocData.pairCode || "").toUpperCase();

      const sessionStub = b.TV_SESSIONS.get(b.TV_SESSIONS.idFromName(pairCode));
      const upsertRes = await sessionStub.fetch("https://tv-session/upsert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, pairCode })
      });
      return (await upsertRes.json()) as TvSessionUpsertResult;
    },

    async syncSession(input: TvSessionSyncInput): Promise<TvSessionSyncResult> {
      const b = getBindingsOrThrow();
      const pairCode = String(input.pairCode || "").trim().toUpperCase();
      if (!pairCode) {
        return { status: 404, error: "Sessão da TV expirada ou encerrada." };
      }
      const sessionStub = b.TV_SESSIONS.get(b.TV_SESSIONS.idFromName(pairCode));
      const syncRes = await sessionStub.fetch("https://tv-session/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, pairCode })
      });
      return (await syncRes.json()) as TvSessionSyncResult;
    },

    async deleteSession(
      pairCodeRaw: string,
      callerUserId: string,
      hasAccessToken: boolean
    ): Promise<TvSessionDeleteResult> {
      const b = getBindingsOrThrow();
      const pairCode = String(pairCodeRaw || "").trim().toUpperCase();
      if (!pairCode) return { status: 200, ok: true };
      const sessionStub = b.TV_SESSIONS.get(b.TV_SESSIONS.idFromName(pairCode));
      const closeRes = await sessionStub.fetch("https://tv-session/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callerUserId,
          hasAccessToken,
          forceAdmin: false,
          reason: "Transmissão encerrada pelo celular."
        })
      });
      return (await closeRes.json()) as TvSessionDeleteResult;
    },

    async getRoomViewerCounts(): Promise<Record<string, number>> {
      const b = getBindingsOrThrow();
      const regStub = b.TV_REGISTRY.get(b.TV_REGISTRY.idFromName("global"));
      const res = await regStub.fetch("https://tv-registry/room-viewers");
      const data = (await res.json()) as { counts?: Record<string, number> };
      return data?.counts || {};
    },

    async closeSessionsForRoom(roomId: string, reason: string): Promise<void> {
      const b = getBindingsOrThrow();
      const regStub = b.TV_REGISTRY.get(b.TV_REGISTRY.idFromName("global"));
      const res = await regStub.fetch(
        `https://tv-registry/room-codes?roomId=${encodeURIComponent(roomId)}`
      );
      const data = (await res.json()) as { codes?: string[] };
      const codes = Array.isArray(data?.codes) ? data.codes : [];
      await Promise.allSettled(
        codes.map(async (pairCode) => {
          const sessionStub = b.TV_SESSIONS.get(b.TV_SESSIONS.idFromName(pairCode));
          await sessionStub.fetch("https://tv-session/close", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ forceAdmin: true, reason })
          });
        })
      );
    }
  };
}
