import { Transfers } from "termlevel/native";
import { errorMessage, pathBasename } from "../shared/format";

type TransferNotify = (level: "info" | "error", title: string, body: string) => void;

/** Prompts for local files and uploads them to `targetDir` under `root` on `hostId`. */
export async function promptAndUploadFiles(input: {
  hostId: string;
  root: string;
  targetDir: string;
  notify: TransferNotify;
}) {
  try {
    const picked = await Transfers.pickUploadFiles(null);
    if (!picked || picked.length === 0) return;
    Transfers.uploadToWorkspace(input.hostId, input.root, input.targetDir, picked);
  } catch (error) {
    input.notify("error", "Upload failed", errorMessage(error, "Could not start file upload."));
  }
}

/** Prompts for a local folder and uploads it into `targetDir` under `root` on `hostId`. */
export async function promptAndUploadFolder(input: {
  hostId: string;
  root: string;
  targetDir: string;
  notify: TransferNotify;
}) {
  try {
    const picked = await Transfers.pickUploadFolder(null);
    if (!picked) return;
    Transfers.uploadToWorkspace(input.hostId, input.root, input.targetDir, [picked]);
  } catch (error) {
    input.notify("error", "Upload failed", errorMessage(error, "Could not start folder upload."));
  }
}

/** Starts an upload for local Finder file URIs dropped onto a remote Files directory. */
export function uploadDroppedFiles(input: {
  hostId: string;
  root: string;
  targetDir: string;
  uris: string[];
  notify: TransferNotify;
}) {
  if (input.uris.length === 0) return;
  try {
    Transfers.uploadToWorkspace(input.hostId, input.root, input.targetDir, input.uris);
  } catch (error) {
    input.notify("error", "Upload failed", errorMessage(error, "Could not upload dropped files."));
  }
}

/** Prompts for a local save location and downloads a remote file or folder. */
export async function promptAndDownload(input: {
  hostId: string;
  root: string;
  remotePath: string;
  isDir: boolean;
  notify: TransferNotify;
}) {
  try {
    const suggested = pathBasename(input.remotePath, "download");
    const dest = input.isDir
      ? await Transfers.pickDownloadFolder()
      : await Transfers.pickDownloadFile(suggested);
    if (!dest) return;
    Transfers.download(input.hostId, input.root, input.remotePath, dest, input.isDir);
  } catch (error) {
    input.notify("error", "Download failed", errorMessage(error, "Could not start download."));
  }
}
