import { mount } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { PreviewTerminal } from "./preview/Terminal";
import { filesFixture, searchFixture } from "./search";

mount(() => <WorkspaceApp files={filesFixture} search={searchFixture} previewSurface={PreviewTerminal} />);
