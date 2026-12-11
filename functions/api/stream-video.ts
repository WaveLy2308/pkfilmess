import { handleStreamVideoFetch } from "../../streamVideoProxy";

export const onRequest: PagesFunction = async (context) => {
  return handleStreamVideoFetch(context.request);
};
