export type PreviewKind = "image" | "video" | "audio" | "markdown" | "html" | "mermaid" | "text";

/** Maps a file path's extension to the preview renderer kind used by `FilePreview`. */
export function previewKind(path: string): PreviewKind {
  const name = path.toLowerCase();
  const extension = name.slice(name.lastIndexOf(".") + 1);
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "ico", "svg"].includes(extension)) return "image";
  if (["mp4", "m4v", "mov", "webm", "mkv", "avi"].includes(extension)) return "video";
  if (["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac", "aif", "aiff", "caf"].includes(extension)) return "audio";
  if (["md", "markdown", "mdown", "mkd", "mkdn"].includes(extension)) return "markdown";
  if (["html", "htm"].includes(extension)) return "html";
  if (["mmd", "mermaid"].includes(extension)) return "mermaid";
  return "text";
}
