// Preview images of YouTube videos for the slider. This server fetches the image once and keeps it as a file of the draft, so
// visitors get it from this site: nobody's browser contacts YouTube before they press play.
import { logger } from "../lib/logger.js";

const HOST = "https://i.ytimg.com";
const MAX = 3 * 1024 * 1024;
const RETRY_MS = 10 * 60_000;
const failed = new Map(); // id -> time of the last failure, so a missing image doesn't slow down every save

/** File name of the preview image, from the checked address of a video. */
export const coverName = (video) => (video ? `youtube-${video.slice(-11)}.jpg` : "");

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: "error" });
  if (!res.ok || !/^image\/jpeg\b/.test(res.headers.get("content-type") || "") || Number(res.headers.get("content-length")) > MAX) return null;
  const data = Buffer.from(await res.arrayBuffer());
  return data.length <= MAX && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ? data : null;
}

/** The preview image of a video, or null. */
export async function fetchCover(video) {
  const id = video.slice(-11);
  if (Date.now() - (failed.get(id) || 0) < RETRY_MS) return null;
  for (const size of ["maxresdefault", "hqdefault"]) { // not every video has the large one
    try {
      const data = await download(`${HOST}/vi/${id}/${size}.jpg`);
      if (data) return data;
    } catch (err) {
      logger.warn({ err: err.message }, "[PAGES] no preview image from YouTube");
    }
  }
  if (failed.size > 500) failed.clear();
  failed.set(id, Date.now());
  return null;
}
