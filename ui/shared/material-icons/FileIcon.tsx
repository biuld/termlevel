import { colorScheme, Image } from "nsh";
import { materialIconUrl, resolveEntryIcon, type IconColorScheme } from "./resolve";

/**
 * Renders a bundled Material Icon Theme SVG for a file or folder path,
 * automatically reacting to the active Light / Dark color scheme.
 */
export function MaterialFileIcon(props: {
  path: string;
  folder?: boolean;
  expanded?: boolean;
  size?: number;
  opacity?: number;
  testID?: string;
}) {
  const size = () => props.size ?? 15;
  const scheme = (): IconColorScheme => colorScheme() === "light" ? "light" : "dark";
  const iconName = () => resolveEntryIcon(props.path, {
    folder: props.folder,
    expanded: props.expanded,
    scheme: scheme(),
  });
  return <Image
    testID={props.testID}
    src={materialIconUrl(iconName())}
    fadeDuration={0}
    accessibilityLabel={`material-icon:${iconName()}`}
    style={{ width: size(), height: size(), objectFit: "contain", flexShrink: 0, pointerEvents: "none", opacity: props.opacity }}
  />;
}
