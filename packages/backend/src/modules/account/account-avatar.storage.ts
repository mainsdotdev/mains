import { randomBytes } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { ACCOUNT_AVATAR_MAX_BYTES, accountAvatarFileName } from "@mains/contracts/account-avatar";
import { getBackendRuntime } from "../../runtime/backend-runtime";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_SIGNATURE = Buffer.from("ffd8ff", "hex");
const invalidImage = "Choose a PNG or JPEG image up to 8 MB.";

function avatarDirectory() {
  return path.join(getBackendRuntime().getPath("userData"), "profile", "avatars");
}

export function resolveAccountAvatarPath(reference: string): string | undefined {
  const fileName = accountAvatarFileName(reference);
  return fileName ? path.join(avatarDirectory(), fileName) : undefined;
}

export async function discardAccountAvatar(reference: string) {
  const filePath = resolveAccountAvatarPath(reference);
  if (filePath) await unlink(filePath).catch(() => undefined);
}

export async function storeAccountAvatar(encoded: unknown) {
  if (typeof encoded !== "string" || encoded.length > Math.ceil(ACCOUNT_AVATAR_MAX_BYTES / 3) * 4) {
    throw new Error(invalidImage);
  }
  const bytes = Buffer.from(encoded, "base64");
  const isPng = bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
  const isJpeg = bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE);
  if (bytes.length > ACCOUNT_AVATAR_MAX_BYTES || (!isPng && !isJpeg) || bytes.toString("base64") !== encoded) {
    throw new Error(invalidImage);
  }
  const image = await getBackendRuntime().imagePreview?.resize(bytes, 256, true);
  if (!image?.bytes.length) throw new Error("Couldn’t open that image. Choose another PNG or JPEG.");

  const directory = avatarDirectory();
  const extension = image.mime === "image/png" ? "png" : "jpg";
  const name = `${randomBytes(16).toString("hex")}.${extension}`;
  const filePath = path.join(directory, name);
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const discard = () => unlink(filePath).catch(() => undefined);
  const file = await open(filePath, "wx", 0o600);
  try {
    try {
      await file.writeFile(image.bytes);
    } finally {
      await file.close();
    }
  } catch (error) {
    await discard();
    throw error;
  }
  return { reference: `mains-avatar:${name}`, discard };
}
