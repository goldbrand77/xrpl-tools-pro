// The body of an answer from another server, with a limit that counts while it arrives: an endless answer can't fill the memory.
export async function readText(res, maxBytes, tooLarge = "the answer is too large") {
  const chunks = [];
  let size = 0;
  for await (const c of res.body || []) {
    size += c.length;
    if (size > maxBytes) throw new Error(tooLarge); // leaving the loop also ends the download
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}
