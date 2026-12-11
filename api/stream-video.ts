import { handleWorkerStreamVideoFetch } from "../nodeVideoTransport.ts";

export async function GET(request: Request): Promise<Response> {
  return handleWorkerStreamVideoFetch(request);
}

export async function HEAD(request: Request): Promise<Response> {
  return handleWorkerStreamVideoFetch(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleWorkerStreamVideoFetch(request);
}
