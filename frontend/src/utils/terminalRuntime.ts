// A document-only workbench needs neither the terminal renderer nor RE2.
// Keep these imports together so the first terminal loads them in parallel.
import "@xterm/xterm/css/xterm.css";
export { Terminal } from "@xterm/xterm";
export { SerializeAddon } from "@xterm/addon-serialize";
export { FitAddon } from "@xterm/addon-fit";
export { SearchAddon } from "@xterm/addon-search";
export { Unicode11Addon } from "@xterm/addon-unicode11";
export { WebglAddon } from "@xterm/addon-webgl";
export { findHighlightMatches } from "./highlight";
