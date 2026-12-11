import crypto from "node:crypto";

export interface TvSessionUpsertInput {
  ownerUserId: string;
  roomId: string;
  roomCode: string;
  roomName: string;
  mediaState: any;
  messages: any[];
  pollVotesByMsg: Record<string, any[]>;
  hasMessagesArray: boolean;
}

export interface TvSessionSyncInput {
  pairCode: string;
  callerUserId: string;
  roomName?: string;
  hasMediaState: boolean;
  mediaState?: any;
  hasMessages: boolean;
  messages?: any[];
  hasPollVotes: boolean;
  pollVotesByMsg?: Record<string, any[]>;
}

export interface TvSessionUpsertResult {
  pairCode: string;
  tvConnected: number;
}

export interface TvSessionSyncResult {
  status: number;
  ok?: boolean;
  tvConnected?: number;
  error?: string;
}

export interface TvSessionDeleteResult {
  status: number;
  ok?: boolean;
  error?: string;
}

export interface TvCastStore {
  upsertSession(input: TvSessionUpsertInput): Promise<TvSessionUpsertResult>;
  syncSession(input: TvSessionSyncInput): Promise<TvSessionSyncResult>;
  deleteSession(pairCode: string, callerUserId: string, hasAccessToken: boolean): Promise<TvSessionDeleteResult>;
  getRoomViewerCounts(): Promise<Record<string, number>>;
  closeSessionsForRoom(roomId: string, reason: string): Promise<void>;
  openStreamForNode?(pairCode: string, req: any, res: any): void;
}

type LocalTvClientWriter = {
  write: (chunk: string) => void;
  end: () => void;
};

type LocalTvSession = {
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
  tvClients: Set<LocalTvClientWriter>;
};

const TV_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateRandomTvPairCode(exists?: (code: string) => boolean): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += TV_CODE_CHARS[bytes[i] % TV_CODE_CHARS.length];
    }
    if (!exists || !exists(code)) return code;
  }
  return `TV${crypto.randomBytes(3).toString("hex").toUpperCase()}`.slice(0, 6);
}

/**
 * In-memory TV Cast store used ONLY during local Node.js development (`npm run dev` via server.ts).
 * Production on Cloudflare Workers uses Durable Objects (`TvCastSession` + `TvCastRegistry`).
 */
export function createLocalMemoryTvCastStore(): TvCastStore {
  const tvSessions = new Map<string, LocalTvSession>();

  const broadcast = (session: LocalTvSession, eventName: string, data: unknown) => {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of Array.from(session.tvClients)) {
      try {
        client.write(payload);
      } catch {
        session.tvClients.delete(client);
      }
    }
  };

  return {
    async upsertSession(input) {
      const now = Date.now();
      let existing: LocalTvSession | null = null;
      for (const s of tvSessions.values()) {
        if (s.ownerUserId === input.ownerUserId && s.roomId === input.roomId) {
          existing = s;
          break;
        }
      }

      if (existing) {
        existing.roomName = input.roomName;
        if (input.mediaState) existing.mediaState = input.mediaState;
        if (input.hasMessagesArray) existing.messages = input.messages;
        existing.pollVotesByMsg = input.pollVotesByMsg;
        existing.updatedAt = now;
        broadcast(existing, "sync", {
          roomCode: existing.roomCode,
          roomName: existing.roomName,
          mediaState: existing.mediaState,
          messages: existing.messages,
          pollVotesByMsg: existing.pollVotesByMsg
        });
        return { pairCode: existing.pairCode, tvConnected: existing.tvClients.size };
      }

      if (tvSessions.size >= 300) {
        const oldestKey = tvSessions.keys().next().value;
        if (oldestKey) tvSessions.delete(oldestKey);
      }

      const pairCode = generateRandomTvPairCode((code) => tvSessions.has(code));
      const session: LocalTvSession = {
        pairCode,
        ownerUserId: input.ownerUserId,
        roomId: input.roomId,
        roomCode: input.roomCode,
        roomName: input.roomName,
        mediaState: input.mediaState,
        messages: input.messages,
        pollVotesByMsg: input.pollVotesByMsg,
        createdAt: now,
        updatedAt: now,
        tvClients: new Set()
      };
      tvSessions.set(pairCode, session);
      return { pairCode, tvConnected: 0 };
    },

    async syncSession(input) {
      const session = tvSessions.get(input.pairCode);
      if (!session) {
        return { status: 404, error: "Sessão da TV expirada ou encerrada." };
      }
      if (session.ownerUserId !== input.callerUserId) {
        return { status: 403, error: "Sem permissão para atualizar esta sessão de TV." };
      }
      if (input.roomName) session.roomName = input.roomName;
      if (input.hasMediaState) session.mediaState = input.mediaState;
      if (input.hasMessages && Array.isArray(input.messages)) session.messages = input.messages;
      if (input.hasPollVotes && input.pollVotesByMsg) session.pollVotesByMsg = input.pollVotesByMsg;
      session.updatedAt = Date.now();

      broadcast(session, "sync", {
        roomCode: session.roomCode,
        roomName: session.roomName,
        mediaState: session.mediaState,
        messages: session.messages,
        pollVotesByMsg: session.pollVotesByMsg
      });
      return { status: 200, ok: true, tvConnected: session.tvClients.size };
    },

    async deleteSession(pairCode, callerUserId, hasAccessToken) {
      const session = tvSessions.get(pairCode);
      if (!session) return { status: 200, ok: true };
      if (!hasAccessToken) return { status: 401, error: "Não autenticado." };
      if (session.ownerUserId !== callerUserId) return { status: 403, error: "Sem permissão." };

      broadcast(session, "closed", { reason: "Transmissão encerrada pelo celular." });
      for (const c of Array.from(session.tvClients)) {
        try {
          c.end();
        } catch {}
      }
      tvSessions.delete(pairCode);
      return { status: 200, ok: true };
    },

    async getRoomViewerCounts() {
      const counts: Record<string, number> = {};
      const now = Date.now();
      const maxIdleMs = 4 * 60 * 60 * 1000;
      for (const [code, s] of tvSessions.entries()) {
        if (now - s.updatedAt > maxIdleMs && s.tvClients.size === 0) {
          tvSessions.delete(code);
          continue;
        }
        if (s.roomId) {
          counts[s.roomId] = (counts[s.roomId] || 0) + s.tvClients.size;
        }
      }
      return counts;
    },

    async closeSessionsForRoom(roomId, reason) {
      for (const [code, s] of tvSessions.entries()) {
        if (s.roomId === roomId) {
          broadcast(s, "closed", { reason });
          for (const c of Array.from(s.tvClients)) {
            try {
              c.end();
            } catch {}
          }
          tvSessions.delete(code);
        }
      }
    },

    openStreamForNode(pairCode, _req, res) {
      const session = tvSessions.get(pairCode);
      if (!session) {
        res.status(404).json({ error: "Código da TV não encontrado ou sessão expirada." });
        return;
      }

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const writer: LocalTvClientWriter = {
        write: (chunk: string) => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(chunk);
          }
        },
        end: () => {
          try {
            if (!res.writableEnded && !res.destroyed) res.end();
          } catch {}
        }
      };

      session.tvClients.add(writer);
      session.updatedAt = Date.now();

      writer.write(
        `event: init\ndata: ${JSON.stringify({
          pairCode: session.pairCode,
          roomCode: session.roomCode,
          roomName: session.roomName,
          mediaState: session.mediaState,
          messages: session.messages,
          pollVotesByMsg: session.pollVotesByMsg
        })}\n\n`
      );

      const pingId = setInterval(() => {
        try {
          if (!res.writableEnded && !res.destroyed) {
            res.write(": ping\n\n");
          }
        } catch {}
      }, 20000);

      res.on("close", () => {
        clearInterval(pingId);
        session.tvClients.delete(writer);
      });
    }
  };
}
