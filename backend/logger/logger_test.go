package logger

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRedactKeyValueAndPassword(t *testing.T) {
	cases := map[string]string{
		`password=hunter2`:                                   `password=<redacted>`,
		`password: hunter2`:                                  `password: <redacted>`,
		`"password":"hunter2"`:                               `"password":"<redacted>"`,
		`passphrase=secret`:                                  `passphrase=<redacted>`,
		`api_key=abc123`:                                     `api_key=<redacted>`,
		`token: bearer xyz`:                                  `token: bearer <redacted>`,
		`KEY='sk-live secret'`:                               `KEY=<redacted>`,
		`AUTH_TOKEN=abc123`:                                  `AUTH_TOKEN=<redacted>`,
		`Authorization: Bearer abc123`:                       `Authorization: Bearer <redacted>`,
		`password="two words" debug=true`:                    `password="<redacted>" debug=true`,
		`mysql -p'quoted phrase' db`:                         `mysql -p'<redacted>' db`,
		`密码：数字123，结束`:                                        `密码：<redacted>，结束`,
		`db=redis://:` + strings.Repeat("x", 12) + `@host/1`: `db=redis://:<redacted>@host/1`,
		`token= --address=localhost:22`:                      `token= --address=localhost:22`,
	}
	for in, want := range cases {
		got := redact(in)
		if got != want {
			t.Errorf("redact(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRedactKnownSecrets(t *testing.T) {
	got := RedactKnownSecrets("response contains opaque-value and token=other", []string{"opaque-value"})
	if strings.Contains(got, "opaque-value") || strings.Contains(got, "other") {
		t.Fatalf("known secret was not redacted: %q", got)
	}
}

func TestRedactKnownSecretsKeepsLabelsAndExistingReferences(t *testing.T) {
	got := RedactKnownSecrets("password=pass check=passed secret://pass url=two+words", []string{"pass", "two words"})
	if got != "password=<redacted> check=passed secret://pass url=<redacted>" {
		t.Fatal(got)
	}
}

func TestRedactNestedJSONToolArguments(t *testing.T) {
	input := `{"command":"run --password \"sample phrase\" --port 2200","env":{"API_KEY":"` + strings.Repeat("sample", 2) + `"}}`
	got := RedactKnownSecrets(input, nil)
	if !json.Valid([]byte(got)) || strings.Contains(got, "sample") || !strings.Contains(got, "--port 2200") {
		t.Fatalf("command arguments were not safely redacted: %s", got)
	}
}

func TestRedactLeavesNonSensitiveText(t *testing.T) {
	for _, in := range []string{
		`uptime`,
		`ls -la /var/log`,
		`docker ps -a`,
		`echo hello world`,
	} {
		if got := redact(in); got != in {
			t.Errorf("redact(%q) = %q, want unchanged", in, got)
		}
	}
}

func TestRedactMysqlInlinePassword(t *testing.T) {
	cases := map[string]string{
		`mysql -phunter2 -u root`:        `mysql -p<redacted> -u root`,
		`mysqldump -psecret dbname`:      `mysqldump -p<redacted> dbname`,
		`mariadb -pp@ss db`:              `mariadb -p<redacted> db`,
		`mysql -u root -phunter2 -e "x"`: `mysql -u root -p<redacted> -e "x"`,
	}
	for in, want := range cases {
		got := redact(in)
		if got != want {
			t.Errorf("redact(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRedactDoesNotManglePortFlag(t *testing.T) {
	// -p followed by a port number for non-database CLIs must not be touched.
	for _, in := range []string{
		`ssh -p 2222 host`,
		`curl http://host:8080`,
		`mysql -P3306 host`,
		`mysql db; ssh -p2222 host`,
		`key=ordinary-value token_count=2048 PRIVATE_KEY_PATH=/tmp/key`,
	} {
		if got := redact(in); got != in {
			t.Errorf("redact(%q) = %q, want unchanged", in, got)
		}
	}
}

func TestCommandAuditFieldsSummarizesByDefault(t *testing.T) {
	t.Setenv(fullCommandLogEnv, "")
	command := "echo password=hunter2\n" + strings.Repeat("x", commandPreviewLimit+20)

	fields := CommandAuditFields(command)
	if _, ok := fields["command"]; ok {
		t.Fatal("full command was logged without debug opt-in")
	}
	if fields["commandHash"] == "" {
		t.Fatal("missing command hash")
	}
	if fields["commandLength"].(int) != len(strings.TrimSpace(command)) {
		t.Fatalf("commandLength = %v, want %d", fields["commandLength"], len(strings.TrimSpace(command)))
	}
	preview := fields["commandPreview"].(string)
	if strings.Contains(preview, "hunter2") {
		t.Fatalf("preview was not redacted: %q", preview)
	}
	if !strings.Contains(preview, "password=<redacted>") {
		t.Fatalf("preview missing redacted secret: %q", preview)
	}
	if len(preview) > commandPreviewLimit {
		t.Fatalf("preview length = %d, want <= %d", len(preview), commandPreviewLimit)
	}
	if fields["commandTruncated"] != true {
		t.Fatalf("commandTruncated = %v, want true", fields["commandTruncated"])
	}
}

func TestCommandAuditFieldsCanIncludeFullCommandForDebugging(t *testing.T) {
	t.Setenv(fullCommandLogEnv, "1")
	command := "uptime"

	fields := CommandAuditFields(command)
	if fields["command"] != command {
		t.Fatalf("command = %v, want %q", fields["command"], command)
	}
	fields = CommandAuditFields("echo --password 'debug sample' --verbose")
	if got := fields["command"]; got != "echo --password '<redacted>' --verbose" {
		t.Errorf("debug log included a credential: %v", got)
	}
}

func TestLogFilesProtectStructuredFieldsAndHistory(t *testing.T) {
	l := New(t.TempDir())
	l.InfoFields("request", LogFields{"clientSecret": "sample-one", "proxy-authorization": "Bearer " + strings.Repeat("sample", 2), "token_count": 1024})
	l.LogCommand("session", "host", "cli --password 'sample three' --port 22")
	l.Close()
	for path, preserved := range map[string]string{l.path: `"token_count":1024`, l.historyPath: "--port 22"} {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), "sample") || !strings.Contains(string(data), preserved) {
			t.Fatalf("log entry leaked a credential or removed metadata: %s", data)
		}
	}
}

func TestLogNestedValuesPreserveTypesAndRedactCredentials(t *testing.T) {
	type request struct {
		Auth     string              `json:"proxy-authorization"`
		Revision uint64              `json:"revision"`
		Enabled  bool                `json:"enabled"`
		Headers  map[string][]string `json:"headers"`
	}
	const revision uint64 = 9007199254740993
	const marker = "test-only-shared-fixture"
	body := &request{
		Auth: "Bearer " + marker, Revision: revision, Enabled: true,
		Headers: map[string][]string{"X-Api-Key": {marker}, "X-Trace": {"ok"}},
	}
	command := "echo --password '" + marker + "' --port 2200"
	fields := CommandAuditFields(command)
	fields["details"] = []any{
		map[string]any{"body": body, "clientSecret": map[string]string{"current": marker}},
		json.RawMessage(`{"password":"` + marker + `","sequence":9007199254740993,"nil":null}`),
		[]string{command, "ok"},
	}
	l := New(t.TempDir())
	l.ErrorFields("request failed", fields)
	l.Close()
	data, err := os.ReadFile(l.path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), marker) {
		t.Fatal("nested credential reached app.log")
	}
	var result struct {
		Details        []json.RawMessage `json:"details"`
		CommandHash    string            `json:"commandHash"`
		CommandLength  int               `json:"commandLength"`
		CommandPreview string            `json:"commandPreview"`
	}
	if err := json.Unmarshal(data, &result); err != nil || len(result.Details) != 3 {
		t.Fatalf("malformed log entry: %s (%v)", data, err)
	}
	if result.CommandHash != fmt.Sprintf("%x", sha256.Sum256([]byte(command))) || result.CommandLength != len(command) || result.CommandPreview != "echo --password '<redacted>' --port 2200" {
		t.Fatalf("command metadata changed: %s", data)
	}
	var first struct {
		Body struct {
			Auth     string `json:"proxy-authorization"`
			Revision uint64
			Enabled  bool
			Headers  map[string]any
		}
		ClientSecret string
	}
	if err := json.Unmarshal(result.Details[0], &first); err != nil || first.Body.Revision != revision || !first.Body.Enabled || first.Body.Auth != "<redacted>" || first.ClientSecret != "<redacted>" || first.Body.Headers["X-Api-Key"] != "<redacted>" {
		t.Fatalf("nested structure was damaged: %s (%v)", result.Details[0], err)
	}
	if !strings.Contains(string(result.Details[0]), `"X-Trace":["ok"]`) || !strings.Contains(string(result.Details[1]), `"nil":null`) || !strings.Contains(string(result.Details[1]), `"sequence":9007199254740993`) || !strings.Contains(string(result.Details[2]), "--port 2200") {
		t.Fatalf("non-sensitive nested fields were damaged: %s", data)
	}
	if body.Headers["X-Api-Key"][0] != marker || body.Auth != "Bearer "+marker {
		t.Fatal("logging mutated the caller's value")
	}
}

func TestLogHistoryMasksCredentialsInMetadata(t *testing.T) {
	l := New(t.TempDir())
	l.LogCommand("session", "db password="+strings.Repeat("sample", 3), "ssh -p2222 host")
	l.Close()
	data, err := os.ReadFile(l.historyPath)
	if err != nil || strings.Contains(string(data), "sample") || !strings.Contains(string(data), "[session@db password=<redacted>] ssh -p2222 host") {
		t.Fatalf("unsafe command history: %s (%v)", data, err)
	}
}

func TestLogKeepsOrdinaryKeyAndAuthValues(t *testing.T) {
	l := New(t.TempDir())
	fields := LogFields{
		"key": "theme", "auth": "publickey",
		"profile":  map[string]string{"key": "language", "auth": "privateKey"},
		"provider": map[string]string{"key": strings.Repeat("A1_", 8), "auth": "Bearer " + strings.Repeat("fixture", 2)},
	}
	l.InfoFields("update", fields)
	l.Close()
	data, err := os.ReadFile(l.path)
	if err != nil {
		t.Fatal(err)
	}
	var item struct {
		Key      string
		Auth     string
		Profile  map[string]string
		Provider map[string]string
	}
	if err := json.Unmarshal(data, &item); err != nil {
		t.Fatal(err)
	}
	if item.Key != "theme" || item.Auth != "publickey" || item.Profile["key"] != "language" || item.Profile["auth"] != "privateKey" {
		t.Fatal("ordinary preference or authentication method was masked")
	}
	if item.Provider["key"] != "<redacted>" || item.Provider["auth"] != "<redacted>" {
		t.Fatal("a credential-like key or bearer token was recorded")
	}
}

func TestLoggerRotatesLogs(t *testing.T) {
	dir := t.TempDir()
	l := New(dir)
	defer l.Close()
	if err := os.MkdirAll(filepath.Dir(l.path), 0755); err != nil {
		t.Fatalf("create log dir: %v", err)
	}
	if err := os.WriteFile(l.path, []byte(strings.Repeat("a", maxLogSize-2)), 0600); err != nil {
		t.Fatalf("seed log: %v", err)
	}

	l.Info("hello")

	if _, err := os.Stat(l.path + ".1"); err != nil {
		t.Fatalf("rotated log missing: %v", err)
	}
	data, err := os.ReadFile(l.path)
	if err != nil {
		t.Fatalf("read new log: %v", err)
	}
	if !strings.Contains(string(data), "hello") {
		t.Fatalf("new log = %q, want the fresh entry", string(data))
	}
	if int64(len(data)) >= int64(maxLogSize) {
		t.Fatal("log was not rotated")
	}
}

// The tail read must return whole recent lines even when the file is larger
// than the read cap, dropping the leading partial line.
func TestReadLatestReadsBoundedTail(t *testing.T) {
	dir := t.TempDir()
	l := New(dir)
	if err := os.MkdirAll(filepath.Dir(l.path), 0755); err != nil {
		t.Fatalf("create log dir: %v", err)
	}
	var sb strings.Builder
	sb.WriteString(strings.Repeat("x", readLatestTailCap))
	sb.WriteString("\n")
	sb.WriteString(`{"timestamp":"2026-01-02T03:04:05Z","level":"ERROR","message":"tail entry"}` + "\n")
	if err := os.WriteFile(l.path, []byte(sb.String()), 0600); err != nil {
		t.Fatalf("seed log: %v", err)
	}

	entries := l.ReadLatest(10)
	if len(entries) == 0 {
		t.Fatal("no entries returned")
	}
	last := entries[len(entries)-1]
	if last.Message != "tail entry" || last.Level != "error" {
		t.Fatalf("last entry = %+v, want the tail entry", last)
	}
	for _, entry := range entries {
		if strings.Contains(entry.Message, "xxxx") {
			t.Fatalf("partial oversized line leaked into entries: %q", entry.Message[:40])
		}
	}
}
