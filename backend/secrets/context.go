package secrets

// Context protection runs before a result or request crosses an AI boundary.
// Audit logs share the inline recognizers but only discard values. Credential
// capture is reserved for callers that explicitly provide vault storage.
import (
	"encoding/base64"
	"encoding/json"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

var contextPrivateKey = regexp.MustCompile(`(?s)-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----.*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)`)
var contextPHP = regexp.MustCompile(`(?i)define\s*\(\s*['"]([a-z_][a-z0-9_]*)['"]\s*,\s*(['"])([^'"\r\n]+)['"]`)
var contextURL = regexp.MustCompile(`(?i)[a-z][a-z0-9+.-]*://[^\s/:@?#]*:([^\s/@?#]+)@`)
var contextToken = regexp.MustCompile(`\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b`)
var contextReference = regexp.MustCompile(`secret://[A-Za-z0-9_.-]+|<redacted>`)
var contextTokenOrReference = regexp.MustCompile(contextReference.String() + "|" + contextToken.String())

// Match just the label first. An empty assignment (PASSWORD= HOST=...) or a
// non-sensitive wrapper (message="...") must not consume the next field.
const contextChineseLabel = `密码|密碼|口令|密钥|密鑰|秘钥|私钥|私鑰|金鑰|令牌|授权码|授權碼`

var contextChineseField = regexp.MustCompile(`(?:` + contextChineseLabel + `)$`)
var contextField = regexp.MustCompile(`(?i)["']?([a-z_][a-z0-9_.-]*|api[ \t]+key|` + contextChineseLabel + `)["']?[ \t]*(:=|[:=：是为為])[ \t]*|--([a-z][a-z0-9_-]*)[ \t]+`)

// MySQL's -p takes an attached password. Its -P and ssh's -p are both ports.
var contextDatabasePassword = regexp.MustCompile(`\b(?i:mysql|mysqldump|mariadb)\b[^\n;|&]*?[ \t]-p`)
var contextFieldLiteral = regexp.MustCompile(`^(?:"(?:\\.|[^"\\])*(?:"|\\?$)|'[^']*(?:'|$)|“[^”]*(?:”|$)|「[^」]*(?:」|$)|[^\s\x00,"';}\]，。；、”」]+)`)
var contextNextField = regexp.MustCompile(`^(?:--[A-Za-z]|[A-Za-z_][A-Za-z0-9_.-]*=[^=]|[A-Z_][A-Z0-9_]*_[A-Z0-9_]+=$)`)
var contextAuthScheme = regexp.MustCompile(`(?i)^(?:Bearer|Basic|Token|ApiKey)(?:[ \t]+|$)`)
var contextVariable = regexp.MustCompile(`(?i)^(?:\$[a-z_][a-z0-9_]*|(?:process\.)?(?:env|config|cfg|settings|os\.environ)\.[a-z_][a-z0-9_.]*|(?:get|read|load|fetch|resolve|generate)_?[a-z0-9_]*(?:token|password|key|secret|passphrase)[a-z0-9_]*)$`)
var contextFunction = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]*\(`)
var contextVersion = regexp.MustCompile(`^(?:[~^<>=!]*v?)\d+\.\d+(?:[-+._][A-Za-z0-9]+)*$`)
var contextTimestamp = regexp.MustCompile(`^\d{4}-\d{1,2}-\d{1,2}[Tt]\d{1,2}(?::\d{1,2}){0,2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:?\d{2})?$`)
var contextPath = regexp.MustCompile(`^(?:~/|\.{1,2}/|/(?:Users|home|tmp|private|var|etc|run|opt|usr|mnt|root|srv|data|workspace|app)/|[A-Za-z]:[\\/]|\\\\)`)
var contextLineReference = regexp.MustCompile(`^[Ll]\d+(?:[-:]?[Ll]?\d+)*[.,;:]?$`)
var contextMath = regexp.MustCompile(`^[+-]?(?:(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d{1,4})?(?:[*/^][A-Za-z0-9.+-]+)+|(?:\d{1,4}|\d*\.\d+)[eE][+-]?\d{1,4})$`)
var contextFieldSeparators = strings.NewReplacer("_", "", "-", "", ".", "", " ", "", "\t", "")

// ProtectContext returns references only after capture succeeds. A failed or
// bounded-out capture masks the value instead; storage errors never expose it.
// known maps plaintext values to references and collects newly masked/captured
// values for the rest of a result batch. The caller owns it exclusively.
func ProtectContext(text string, known map[string]string, capture func(label, value string) (string, error)) string {
	if known == nil {
		known = make(map[string]string)
	}
	count := 0
	save := func(label, value string) string {
		// An incomplete value can be masked across results but must never be
		// offered as a usable credential. The scanner leaves its label empty.
		incompleteKey := strings.Contains(value, "-----BEGIN ") && strings.Contains(value, "PRIVATE KEY-----") && !strings.Contains(value, "-----END ")
		if label == "" || incompleteKey {
			if _, ok := known[value]; !ok && value != "" {
				known[value] = "<redacted>"
			}
			return "<redacted>"
		}
		if !contextSecretValue(value) {
			return value
		}
		if ref, ok := known[value]; ok {
			return ref
		}
		ref := "<redacted>"
		if count < 100 && len(value) <= 65536 && capture != nil {
			count++
			if saved, err := capture(label, value); err == nil && strings.HasPrefix(saved, "secret://") {
				ref = saved
			}
		}
		known[value] = ref
		return ref
	}
	if strings.Contains(text, ":") && (strings.Contains(text, "Secret") || strings.Contains(text, `\`)) {
		// Quoted YAML keys/values can use escapes instead of a literal Secret.
		text = protectKubernetesContext(text, save)
	}
	if structured, ok := protectJSONContext(text, known, save); ok {
		return structured
	}
	// Read complete values first. Replacing an embedded, shorter known value
	// before parsing could turn the rest of the credential into plain text.
	text = protectContextText(text, save)
	return replaceContextKnown(text, known)
}

func protectContextText(text string, save func(string, string) string) string {
	text = contextPrivateKey.ReplaceAllStringFunc(text, func(value string) string {
		return save("private-key", value)
	})
	text = replaceContextMatches(text, contextURL, func(s string, m []int) (int, int, string) {
		value := s[m[2]:m[3]]
		if decoded, err := url.PathUnescape(value); err == nil {
			value = decoded
		}
		return m[2], m[3], save("password", value)
	})
	text = replaceContextMatches(text, contextDatabasePassword, func(s string, m []int) (int, int, string) {
		return protectInlineValue(s, m[1], "password", "", false, save)
	})
	text = replaceContextMatches(text, contextField, func(s string, m []int) (int, int, string) {
		label, separator := "", ""
		if m[6] >= 0 {
			label = s[m[6]:m[7]]
		} else {
			label, separator = s[m[2]:m[3]], s[m[4]:m[5]]
		}
		if !contextSecretField(label) {
			return 0, 0, ""
		}
		start := m[1]
		if (s[start-1] == ' ' || s[start-1] == '\t') && contextNextField.MatchString(s[start:]) {
			return 0, 0, ""
		}
		query := m[0] > 0 && (s[m[0]-1] == '?' || s[m[0]-1] == '&')
		return protectInlineValue(s, start, label, separator, query, save)
	})
	text = replaceContextMatches(text, contextPHP, func(s string, m []int) (int, int, string) {
		label := s[m[2]:m[3]]
		value := s[m[6]:m[7]]
		if !contextSecretField(label) || !contextFieldValue(label, value) {
			return 0, 0, ""
		}
		return m[6], m[7], save(label, value)
	})
	return contextTokenOrReference.ReplaceAllStringFunc(text, func(value string) string {
		if strings.HasPrefix(value, "secret://") || value == "<redacted>" {
			return value
		}
		return save("api-key", value)
	})
}

func protectInlineValue(s string, start int, label, separator string, query bool, save func(string, string) string) (int, int, string) {
	start += len(authorizationPrefix(label, s[start:]))
	raw := contextFieldLiteral.FindString(s[start:])
	if raw == "" || raw == "=" || raw == "=>" || strings.HasPrefix(raw, "{{") {
		return 0, 0, ""
	}
	end := start + len(raw)
	value := raw
	if quote, size := utf8.DecodeRuneInString(raw); strings.ContainsRune("\"'“「", quote) {
		closing := quote
		switch quote {
		case '“':
			closing = '”'
		case '「':
			closing = '」'
		}
		start += size
		if start == end || !strings.HasSuffix(raw, string(closing)) {
			return start, end, save("", s[start:end])
		}
		end -= utf8.RuneLen(closing)
		value = s[start:end]
		if quote == '"' {
			// A terminal escaped quote belongs to the value, not the closing
			// delimiter. Mask it together with the rest of the truncated field.
			if (len(value)-len(strings.TrimRight(value, `\`)))%2 != 0 {
				return start, end + 1, save("", s[start:end+1])
			}
			if decoded, err := strconv.Unquote(raw); err == nil {
				value = decoded
			}
		}
	} else if query {
		// A query parameter ends at the next parameter or fragment.
		if n := strings.IndexAny(value, "&#"); n >= 0 {
			end, value = start+n, value[:n]
		}
		if decoded, err := url.QueryUnescape(value); err == nil {
			value = decoded
		}
	} else if separator == "是" || separator == "为" || separator == "為" {
		// A natural-language description (密码是什么, token 是 expired) or
		// a key size is weaker evidence than an explicit assignment.
		if !strings.ContainsAny(value, "0123456789-_+/!@#$%") || strings.HasPrefix(strings.TrimLeft(s[end:], " \t"), "位") {
			return 0, 0, ""
		}
	}
	prefix := authorizationPrefix(label, value)
	value = value[len(prefix):]
	if !contextFieldValue(label, value) {
		return 0, 0, ""
	}
	return start, end, prefix + save(label, value)
}

func authorizationPrefix(label, value string) string {
	switch contextFieldName(label) {
	case "authorization", "proxyauthorization", "auth", "token":
		return contextAuthScheme.FindString(value)
	}
	return ""
}

// IsSensitiveLogField masks whole credential fields, including containers.
// Preference keys and auth method names also occur in settings diagnostics.
func IsSensitiveLogField(label string, value any) bool {
	if !contextSecretField(label) {
		return false
	}
	if text, ok := value.(string); ok {
		switch contextFieldName(label) {
		case "key", "auth":
			return contextFieldValue(label, text)
		}
	}
	return true
}

func contextSecretField(label string) bool {
	if label == "PWD" || label == "OLDPWD" {
		return false
	}
	key := contextFieldName(label)
	if key == "key" || key == "auth" || key == "pass" || key == "credential" || contextChineseField.MatchString(label) {
		return true
	}
	for _, suffix := range []string{"password", "passwd", "pwd", "passphrase", "apikey", "apitoken", "accesskey", "accesstoken", "refreshtoken", "authtoken", "privatekey", "secretkey", "clientsecret", "authorization", "secret", "token"} {
		if strings.HasSuffix(key, suffix) {
			return true
		}
	}
	return strings.HasSuffix(strings.ToLower(label), "_pass") || strings.HasSuffix(label, "Pass")
}

func contextFieldName(label string) string {
	return strings.ToLower(contextFieldSeparators.Replace(strings.TrimSpace(label)))
}

func contextFieldValue(label, value string) bool {
	value = strings.TrimSpace(value)
	if !contextSecretValue(value) {
		return false
	}
	key := contextFieldName(label)
	// A bearer token is opaque. An uppercase letter or a word like "token"
	// inside it does not identify a variable or a function.
	if key == "authorization" || key == "proxyauthorization" {
		return !strings.HasPrefix(value, "$")
	}
	if contextVariable.MatchString(value) || contextFunction.MatchString(value) || contextPath.MatchString(value) {
		return false
	}
	switch key {
	case "key":
		return contextCredentialLike(value)
	case "auth":
		switch contextFieldName(value) {
		case "anonymous", "basic", "bearer", "kerberos", "password", "publickey", "privatekey", "keyboardinteractive", "agent", "oauth", "oauth2":
			return false
		}
		return len(value) >= 8 || contextCredentialLike(value)
	}
	// Numeric passwords are common. Only apply these exclusions to token
	// labels, which also occur in package manifests, source and token counts.
	if strings.HasSuffix(key, "token") {
		if contextVersion.MatchString(value) || contextTimestamp.MatchString(value) || contextLineReference.MatchString(value) || contextMath.MatchString(value) {
			return false
		}
		if strings.Contains(value, "[") && strings.Contains(value, "]") && strings.ContainsAny(value, "{\\") {
			return false
		}
	}
	return true
}

var contextHex = regexp.MustCompile(`^[a-fA-F0-9]{32,}$`)

func contextCredentialLike(value string) bool {
	if contextToken.MatchString(value) || contextHex.MatchString(value) || strings.HasPrefix(value, "eyJ") && strings.Count(value, ".") >= 2 || strings.HasPrefix(value, "-----BEGIN ") {
		return true
	}
	if len(value) < 20 || strings.ContainsAny(value, "\t\r\n \\") {
		return false
	}
	var lower, upper, digit, punctuation bool
	for _, c := range value {
		switch {
		case c >= 'a' && c <= 'z':
			lower = true
		case c >= 'A' && c <= 'Z':
			upper = true
		case c >= '0' && c <= '9':
			digit = true
		case strings.ContainsRune("_-+=/.", c):
			punctuation = true
		}
	}
	return digit && (lower && upper || punctuation && (lower || upper))
}

func contextSecretValue(value string) bool {
	if strings.HasPrefix(value, "{{") && strings.HasSuffix(value, "}}") {
		return false
	}
	if value == "" || value == "|" || value == ">" || value == "{" || value == "[" || strings.HasPrefix(value, "//") || strings.HasPrefix(value, "secret://") || strings.Contains(value, "<redacted>") || strings.Contains(value, "****") || strings.HasPrefix(value, "${") {
		return false
	}
	switch strings.ToLower(value) {
	case "null", "none", "true", "false", "undefined":
		return false
	}
	return true
}

func replaceContextMatches(text string, re *regexp.Regexp, replacement func(string, []int) (int, int, string)) string {
	var out strings.Builder
	last := 0
	for _, match := range re.FindAllStringSubmatchIndex(text, -1) {
		if match[0] < last {
			continue
		}
		start, end, ref := replacement(text, match)
		if end <= start || start < last {
			continue
		}
		out.WriteString(text[last:start])
		out.WriteString(ref)
		last = end
	}
	if last == 0 {
		return text
	}
	out.WriteString(text[last:])
	return out.String()
}

var contextSimpleWord = regexp.MustCompile(`^[A-Za-z0-9_]+$`)
var contextWordOrReference = regexp.MustCompile(contextReference.String() + `|[0-9]+(?:\.[0-9]+)+|[A-Za-z0-9_]+`)

func replaceContextKnown(text string, values map[string]string) string {
	if len(values) == 0 || text == "" {
		return text
	}
	type entry struct{ value, ref string }
	entries := make([]entry, 0, len(values)*3)
	short := make(map[string]string)
	for value, ref := range values {
		if value == "" {
			continue
		}
		// Short words and PINs are still masked in isolation and in explicitly
		// labeled fields. Matching them inside other words ruins diagnostics
		// (a saved "pass" would also change "password" and "passed").
		if len(value) < 8 && contextSimpleWord.MatchString(value) {
			short[value] = ref
			continue
		}
		entries = append(entries, entry{value, ref})
		encoded, _ := json.Marshal(value)
		if escaped := string(encoded[1 : len(encoded)-1]); escaped != value {
			entries = append(entries, entry{escaped, ref})
		}
		if escaped := url.QueryEscape(value); escaped != value {
			entries = append(entries, entry{escaped, ref})
		}
		if len(value) >= 8 {
			entries = append(entries, entry{base64.StdEncoding.EncodeToString([]byte(value)), ref})
		}
	}
	if len(entries) > 0 {
		sort.Slice(entries, func(i, j int) bool { return len(entries[i].value) > len(entries[j].value) })
		args := make([]string, 0, len(entries)*2)
		for _, e := range entries {
			args = append(args, e.value, e.ref)
		}
		replacer := strings.NewReplacer(args...)
		var out strings.Builder
		last := 0
		for _, m := range contextReference.FindAllStringIndex(text, -1) {
			out.WriteString(replacer.Replace(text[last:m[0]]))
			out.WriteString(text[m[0]:m[1]])
			last = m[1]
		}
		out.WriteString(replacer.Replace(text[last:]))
		text = out.String()
	}
	if len(short) > 0 {
		text = contextWordOrReference.ReplaceAllStringFunc(text, func(word string) string {
			if ref, ok := short[word]; ok {
				return ref
			}
			return word
		})
	}
	return text
}

// ReplaceContextValues masks known values and common wire encodings without
// capturing unrelated fields. Transport API keys use this before context capture.
func ReplaceContextValues(text string, values map[string]string) string {
	return replaceContextKnown(text, values)
}

// Decode structured values before scanning them. Otherwise a non-sensitive
// outer field such as message/command could hide a quoted PASSWORD assignment,
// and escaped multiline keys would be saved with literal backslashes.
func protectJSONContext(text string, values map[string]string, save func(string, string) string) (string, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || (trimmed[0] != '{' && trimmed[0] != '[') || !json.Valid([]byte(trimmed)) {
		return "", false
	}
	decoder := json.NewDecoder(strings.NewReader(trimmed))
	decoder.UseNumber()
	var object any
	if decoder.Decode(&object) != nil {
		return "", false
	}
	changed := false
	fields := 0
	var walk func(any, string, int) any
	walk = func(value any, label string, depth int) any {
		if depth > 256 {
			changed = true
			return "<redacted>"
		}
		switch value := value.(type) {
		case map[string]any:
			fields += len(value)
			// kubectl returns SecretList/List envelopes as well as individual
			// Secrets. Inspect every object before scanning its ordinary fields.
			if value["kind"] == "Secret" {
				changed = true
				for _, section := range []string{"data", "stringData"} {
					if data, ok := value[section].(map[string]any); ok {
						for key, child := range data {
							if raw, ok := child.(string); ok {
								if section == "data" {
									data[key] = protectKubernetesValue(key, raw, save)
								} else {
									data[key] = save(key, raw)
								}
							} else {
								data[key] = "<redacted>"
							}
						}
					}
				}
			}
			result := make(map[string]any, len(value))
			for key, child := range value {
				protected := walk(child, key, depth+1)
				if ref, ok := values[key]; ok {
					changed = true
					key = ref
				}
				result[key] = protected
			}
			return result
		case []any:
			for i := range value {
				value[i] = walk(value[i], label, depth+1)
			}
			return value
		case string:
			var protected string
			prefix := authorizationPrefix(label, value)
			raw := value[len(prefix):]
			if contextSecretField(label) && contextFieldValue(label, raw) {
				protected = prefix + save(label, raw)
			} else {
				protected = ProtectContext(value, values, func(label, raw string) (string, error) { return save(label, raw), nil })
			}
			changed = changed || protected != value
			return protected
		case json.Number:
			if contextSecretField(label) && contextFieldValue(label, value.String()) {
				changed = true
				return save(label, value.String())
			}
		}
		return value
	}
	// A later leaf can reveal a credential appearing in an earlier log string.
	knownCount := len(values)
	object = walk(object, "", 0)
	if len(values) > knownCount {
		object = walk(object, "", 0)
	}
	// Only reuse the original layout when every key was visited. A decoder
	// collapses duplicate keys, so an earlier value could otherwise resurface.
	if !changed && fields == jsonFieldCount(trimmed) {
		return text, true
	}
	encoded, err := json.Marshal(object)
	return string(encoded), err == nil
}

// The input has already passed json.Valid. Count colons outside strings.
func jsonFieldCount(text string) int {
	fields := 0
	quoted := false
	for i := 0; i < len(text); i++ {
		switch text[i] {
		case '\\':
			i++
		case '"':
			quoted = !quoted
		case ':':
			if !quoted {
				fields++
			}
		}
	}
	return fields
}

// Kubernetes Secret data is base64 transport, not a credential's actual value.
// Store the decoded text so the returned reference can be used directly.
func protectKubernetesValue(label, encoded string, save func(string, string) string) string {
	if strings.HasPrefix(encoded, "secret://") || encoded == "<redacted>" {
		return encoded
	}
	value, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || !utf8.Valid(value) || strings.ContainsRune(string(value), '\x00') {
		return "<redacted>"
	}
	return save(label, string(value))
}
