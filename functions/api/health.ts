export const onRequestGet: PagesFunction = async () => {
  return Response.json({
    status: "ok",
    runtime: "cloudflare-pages",
    timestamp: new Date().toISOString()
  });
};
