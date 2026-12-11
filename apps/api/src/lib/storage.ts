import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { config } from "../config";

const root = resolve(config.STORAGE_DIR);

/** Resolve a storage key to a path, refusing anything that escapes the storage root. */
function pathFor(key: string): string {
  const full = resolve(root, key);
  if (!full.startsWith(root + sep)) throw new Error("Invalid storage key");
  return full;
}

/** Keys are built only from server-generated UUIDs: <userId>/<documentId>/<versionId>.<ext> */
export const versionKey = (userId: string, documentId: string, versionId: string, ext: string) =>
  join(userId, documentId, `${versionId}.${ext}`);

export async function putFile(key: string, data: Buffer) {
  const full = pathFor(key);
  await mkdir(resolve(full, ".."), { recursive: true });
  await writeFile(full, data, { mode: 0o600 });
}

export const getFile = (key: string) => readFile(pathFor(key));

export async function deleteFile(key: string) {
  await rm(pathFor(key), { force: true });
}

/** Remove everything stored for one document (all versions). */
export async function deleteDocumentFiles(userId: string, documentId: string) {
  await rm(pathFor(join(userId, documentId)), { recursive: true, force: true });
}
