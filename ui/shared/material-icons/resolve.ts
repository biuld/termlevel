import rawData from "./data.json";

export type IconColorScheme = "light" | "dark";

interface MaterialIconData {
  file: string;
  folder: string;
  folderExpanded: string;
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  light: {
    fileNames: Record<string, string>;
    fileExtensions: Record<string, string>;
    folderNames: Record<string, string>;
  };
}

const data = rawData as MaterialIconData;

function toMap(record: Record<string, string>): ReadonlyMap<string, string> {
  return new Map(Object.entries(record));
}

const fileNames = toMap(data.fileNames);
const fileExtensions = toMap(data.fileExtensions);
const folderNames = toMap(data.folderNames);
const lightFileNames = toMap(data.light.fileNames);
const lightFileExtensions = toMap(data.light.fileExtensions);
const lightFolderNames = toMap(data.light.folderNames);

export const MATERIAL_ICON_ASSET_PREFIX = "asset:/@termlevel-native/icons/material/icons/";

/** Extract the final non-empty path segment (handles both `/` and `\`). */
function basename(path: string): string {
  let end = path.length;
  while (end > 0 && (path[end - 1] === "/" || path[end - 1] === "\\")) end--;
  if (end === 0) return "";
  const slash = Math.max(path.lastIndexOf("/", end - 1), path.lastIndexOf("\\", end - 1));
  return path.slice(slash + 1, end);
}

/** Derive the open-folder SVG name from a closed-folder SVG name. */
function expandedFolderIcon(closed: string): string {
  if (closed.endsWith("_light.clone")) return `${closed.slice(0, -"_light.clone".length)}-open_light.clone`;
  if (closed.endsWith("_light")) return `${closed.slice(0, -"_light".length)}-open_light`;
  if (closed.endsWith(".clone")) return `${closed.slice(0, -".clone".length)}-open.clone`;
  return `${closed}-open`;
}

/** Normalize `.name`, `_name`, `-name`, and `__name__` folder variants to their base key. */
function folderBaseName(name: string): string {
  if (name.length > 4 && name.startsWith("__") && name.endsWith("__")) {
    return name.slice(2, -2);
  }
  if (name.length > 1 && (name[0] === "." || name[0] === "_" || name[0] === "-")) {
    return name.slice(1);
  }
  return name;
}

const ICON_CACHE_CAP = 1024;
const fileIconCache = new Map<string, string>();
const folderIconCache = new Map<string, string>();

function cacheSet(cache: Map<string, string>, key: string, value: string): string {
  if (cache.size >= ICON_CACHE_CAP) cache.clear();
  cache.set(key, value);
  return value;
}

/** Resolve the Material Icon Theme SVG basename (without `.svg`) for a file path or name. */
export function resolveFileIcon(path: string, scheme: IconColorScheme = "dark"): string {
  const name = basename(path).toLowerCase();
  if (!name) return data.file;

  const cacheKey = `${scheme === "light" ? "l" : "d"}:${name}`;
  const cached = fileIconCache.get(cacheKey);
  if (cached !== undefined) return cached;

  if (scheme === "light") {
    const lightExact = lightFileNames.get(name);
    if (lightExact) return cacheSet(fileIconCache, cacheKey, lightExact);
  }
  const exact = fileNames.get(name);
  if (exact) return cacheSet(fileIconCache, cacheKey, exact);

  // Check compound and single extensions from longest to shortest (e.g. `d.ts` before `ts`).
  let dot = name.indexOf(".");
  if (dot === 0) dot = name.indexOf(".", 1);
  while (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1);
    if (scheme === "light") {
      const lightExt = lightFileExtensions.get(ext);
      if (lightExt) return cacheSet(fileIconCache, cacheKey, lightExt);
    }
    const matched = fileExtensions.get(ext);
    if (matched) return cacheSet(fileIconCache, cacheKey, matched);
    dot = name.indexOf(".", dot + 1);
  }

  return cacheSet(fileIconCache, cacheKey, data.file);
}

/** Resolve the Material Icon Theme SVG basename (without `.svg`) for a folder path or name. */
export function resolveFolderIcon(
  path: string,
  expanded = false,
  scheme: IconColorScheme = "dark",
): string {
  const name = basename(path).toLowerCase();
  if (!name) return expanded ? data.folderExpanded : data.folder;

  const cacheKey = `${scheme === "light" ? "l" : "d"}:${expanded ? "1" : "0"}:${name}`;
  const cached = folderIconCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const base = folderBaseName(name);
  let closed: string | undefined;
  if (scheme === "light") {
    closed = lightFolderNames.get(name) ?? lightFolderNames.get(base);
  }
  if (!closed) {
    closed = folderNames.get(name) ?? folderNames.get(base);
  }
  if (!closed) return cacheSet(folderIconCache, cacheKey, expanded ? data.folderExpanded : data.folder);
  return cacheSet(folderIconCache, cacheKey, expanded ? expandedFolderIcon(closed) : closed);
}

/** Resolve either a file or folder icon name. */
export function resolveEntryIcon(
  path: string,
  options: { folder?: boolean; expanded?: boolean; scheme?: IconColorScheme } = {},
): string {
  const scheme = options.scheme ?? "dark";
  return options.folder
    ? resolveFolderIcon(path, !!options.expanded, scheme)
    : resolveFileIcon(path, scheme);
}

/** Build the bundled NSH `asset:/` URL for a Material SVG icon name. */
export function materialIconUrl(iconName: string): string {
  return `${MATERIAL_ICON_ASSET_PREFIX}${iconName}.svg`;
}
