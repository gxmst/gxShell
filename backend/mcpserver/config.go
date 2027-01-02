package mcpserver

import (
	"encoding/json"
	"fmt"
	"io"
)

// WriteClientConfig emits the same client snippet for the CLI and desktop UI.
// HTTP snippets reference the client's environment without reading it.
func WriteClientConfig(out io.Writer, client, transport, executable, endpoint string) error {
	if client == "claude" {
		entry := map[string]any{"timeout": 1860000}
		if transport == "http" {
			entry["type"] = "http"
			entry["url"] = endpoint
			entry["headers"] = map[string]string{"Authorization": "Bearer ${GXSHELL_MCP_TOKEN}"}
		} else {
			entry["type"] = "stdio"
			entry["command"] = executable
			entry["args"] = []string{"mcp"}
		}
		encoder := json.NewEncoder(out)
		encoder.SetIndent("", "  ")
		return encoder.Encode(map[string]any{"mcpServers": map[string]any{"gxshell": entry}})
	}
	_, err := fmt.Fprintln(out, "[mcp_servers.gxshell]")
	if err != nil {
		return err
	}
	if transport == "http" {
		url, marshalErr := json.Marshal(endpoint)
		if marshalErr != nil {
			return marshalErr
		}
		_, err = fmt.Fprintf(out, "url = %s\nbearer_token_env_var = \"GXSHELL_MCP_TOKEN\"\n", url)
	} else {
		// JSON string quoting is also valid TOML basic-string quoting, including
		// escaped backslashes in a Windows executable path.
		path, marshalErr := json.Marshal(executable)
		if marshalErr != nil {
			return marshalErr
		}
		_, err = fmt.Fprintf(out, "command = %s\nargs = [\"mcp\"]\n", path)
	}
	if err == nil {
		_, err = fmt.Fprintln(out, "tool_timeout_sec = 1860")
	}
	return err
}
