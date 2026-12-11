import type { IncomingMessage, ServerResponse } from "http";
import { createApiApp } from "../serverApp.js";

const app = createApiApp();

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const anyReq = req as any;
  if (anyReq && anyReq.body !== undefined && anyReq._body !== true) {
    anyReq._body = true;
  }
  return app(anyReq, res as any);
}
